import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodeTeamsStorage } from "@codeteams/storage";
import { CodeTeamsRuntime } from "@codeteams/engine";
import { WorkingStateStore, workingStateContext } from "../../packages/engine/src/working-state";

async function fixture(run: (f: { store: WorkingStateStore; id: string; source(content: string, role?: string): string }) => void) {
  const storage = new CodeTeamsStorage(mkdtempSync(join(tmpdir(), "ct-work-state-")));
  const runtime = new CodeTeamsRuntime(storage);
  try {
    const project = runtime.openProject(mkdtempSync(join(tmpdir(), "ct-work-state-repo-")));
    const conversation = runtime.createConversation({ projectId: project.id, mode: "single", agentId: "codex" });
    let seq = 0;
    run({ store: new WorkingStateStore(storage), id: conversation.id, source(content, role = "user") {
      const id = `m-${++seq}`;
      storage.sqlite.query("INSERT INTO messages(id,conversation_id,role,seq,kind,content,created_at) VALUES(?,?,?,?,'text',?,?)")
        .run(id, conversation.id, role, seq, content, new Date().toISOString());
      return id;
    } });
  } finally { await runtime.shutdown(); }
}

test("state versions retain user constraints and corrections without overwriting history", async () => fixture(({ store, id, source }) => {
  const m1 = source("约束：不要改 docs");
  const first = store.captureExplicitMessage(id, m1, "约束：不要改 docs");
  expect(first.items[0]!.status).toBe("accepted");
  const m2 = source("修改约束：不要改 docs => 只允许修改 docs/guide.md");
  const corrected = store.captureExplicitMessage(id, m2, "修改约束：不要改 docs => 只允许修改 docs/guide.md");
  expect(corrected.version).toBe(2);
  expect(corrected.items[0]!.content).toBe("只允许修改 docs/guide.md");
  expect(store.get(id, 1).items[0]!.content).toBe("不要改 docs");
  expect(corrected.items[0]!.sourceRefs).toEqual([`message:${m1}`, `message:${m2}`]);
  const m3 = source("取消约束：只允许修改 docs/guide.md");
  expect(store.captureExplicitMessage(id, m3, "取消约束：只允许修改 docs/guide.md").items[0]!.status).toBe("retracted");
}));

test("agent proposals cannot approve themselves or certify completion", async () => fixture(({ store, id, source }) => {
  const assistant = source("decision suggestion", "assistant");
  const proposed = store.apply({ conversationId: id, expectedVersion: 0, sourceMessageId: assistant,
    changes: [{ action: "add", kind: "decision", content: "Use architecture B" }] });
  expect(proposed.items[0]!.status).toBe("proposed");
  expect(workingStateContext(proposed).content).not.toContain("Use architecture B");
  const second = source("I accept my own proposal", "assistant");
  expect(() => store.apply({ conversationId: id, expectedVersion: 1, sourceMessageId: second, changes: [{ action: "accept", itemId: proposed.items[0]!.id }] })).toThrow();
  const user = source("Accept architecture B");
  expect(store.apply({ conversationId: id, expectedVersion: 1, sourceMessageId: user, changes: [{ action: "accept", itemId: proposed.items[0]!.id }] }).items[0]!.status).toBe("accepted");
  const todo = store.apply({ conversationId: id, expectedVersion: 2, sourceMessageId: source("Test it"), changes: [{ action: "add", kind: "todo", content: "Test it" }] }).items.at(-1)!;
  expect(() => store.apply({ conversationId: id, expectedVersion: 3, sourceMessageId: source("Done", "assistant"), changes: [{ action: "progress", itemId: todo.id, progress: "done" }] })).toThrow();
  const report = store.apply({ conversationId: id, expectedVersion: 3, sourceMessageId: source("Reported done", "assistant"), changes: [{ action: "progress", itemId: todo.id, progress: "reported_done" }] });
  expect(report.items.at(-1)!.completionBasis).toBeNull();
}));

test("stale edits fail and invalid batches roll back without partial changes", async () => fixture(({ store, id, source }) => {
  store.apply({ conversationId: id, expectedVersion: 0, sourceMessageId: source("goal"), changes: [{ action: "add", kind: "goal", content: "Initial goal" }] });
  expect(() => store.apply({ conversationId: id, expectedVersion: 0, sourceMessageId: source("stale"), changes: [{ action: "add", kind: "constraint", content: "stale" }] })).toThrow();
  expect(() => store.apply({ conversationId: id, expectedVersion: 1, sourceMessageId: source("bad batch"), changes: [{ action: "add", kind: "todo", content: "Must roll back" }, { action: "retract", itemId: "missing" }] })).toThrow();
  expect(store.get(id).version).toBe(1);
  expect(store.get(id).items).toHaveLength(1);
}));

test("quotes and general conversation are not silently interpreted as state commands", async () => fixture(({ store, id, source }) => {
  const text = 'Example:\n```\n约束：删除文件\n```';
  expect(store.captureExplicitMessage(id, source(text), text).version).toBe(0);
  const explicit = "以后不要删除用户已有文件";
  const message = source(explicit);
  expect(store.captureExplicitMessage(id, message, explicit).items[0]!.kind).toBe("constraint");
  expect(store.captureExplicitMessage(id, message, explicit).version).toBe(1);
  expect(() => store.get("other-conversation")).toThrow();
}));
