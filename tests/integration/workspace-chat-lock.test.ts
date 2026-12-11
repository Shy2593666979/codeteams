import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CodeTeamsStorage } from "@codeteams/storage";
import { CodeTeamsRuntime } from "@codeteams/engine";

function fixture(fail = false) {
  const runtime = new CodeTeamsRuntime(new CodeTeamsStorage(mkdtempSync(join(tmpdir(), "ct-chat-lock-data-"))));
  const project = runtime.openProject(mkdtempSync(join(tmpdir(), "ct-chat-lock-repo-")));
  const agentId = "lock-fixture";
  runtime.registerCustomAgent({ id: agentId, name: "Lock fixture", vendor: "Fixture", officialUrl: "https://example.com", command: process.execPath,
    args: ["run", resolve("tests/fixtures/mock-acp-server.ts")], automationPolicy: "allowed" });
  for (const [key, value] of Object.entries({ MOCK_DELAY_MS: "10", MOCK_FAIL_PROMPT: fail ? "1" : "0" })) runtime.setAgentSecret(agentId, key, value);
  const first = runtime.createConversation({ projectId: project.id, mode: "single", agentId, title: "正在执行的对话" });
  const second = runtime.createConversation({ projectId: project.id, mode: "single", agentId, title: "另一个对话" });
  return { runtime, project, first, second, agentId };
}

test("same-project chats execute concurrently with independent native sessions, history and shared state", async () => {
  const f = fixture();
  try {
    const first = f.runtime.sendMessage({ conversationId: f.first.id, content: "constraint: FIRST_PRIVATE_REQUIREMENT" });
    const second = f.runtime.sendMessage({ conversationId: f.second.id, content: "constraint: SECOND_PRIVATE_REQUIREMENT" });
    await expect(f.runtime.sendMessage({ conversationId: f.first.id, content: "Duplicate concurrent turn" })).rejects.toMatchObject({ code: "WORKSPACE_BUSY" });
    expect(() => f.runtime.workspace.acquireLock(f.project.id, "checkout")).toThrow();
    await Promise.all([first, second]);
    const a = f.runtime.getConversationDetail(f.first.id).contextDelivery!.packet;
    const b = f.runtime.getConversationDetail(f.second.id).contextDelivery!.packet;
    expect(a.executionSessionId).not.toBe(b.executionSessionId);
    const aNative = f.runtime.getConversationDetail(f.first.id).sessions[0]!.providerSessionId;
    const bNative = f.runtime.getConversationDetail(f.second.id).sessions[0]!.providerSessionId;
    expect(aNative).not.toBe(bNative);
    expect(JSON.stringify(a)).not.toContain("SECOND_PRIVATE_REQUIREMENT");
    expect(JSON.stringify(b)).not.toContain("FIRST_PRIVATE_REQUIREMENT");
    await Promise.all([
      f.runtime.sendMessage({ conversationId: f.first.id, content: "Continue first conversation." }),
      f.runtime.sendMessage({ conversationId: f.second.id, content: "Continue second conversation." }),
    ]);
    for (const [id, own, other] of [[f.first.id, "FIRST_PRIVATE_REQUIREMENT", "SECOND_PRIVATE_REQUIREMENT"], [f.second.id, "SECOND_PRIVATE_REQUIREMENT", "FIRST_PRIVATE_REQUIREMENT"]]) {
      const packet = f.runtime.getConversationDetail(id!).contextDelivery!.packet;
      expect(packet.sections.find(s => s.kind === "working_state")!.content).toContain(own!);
      expect(JSON.stringify(packet)).not.toContain(other!);
      const localIds = new Set(f.runtime.listMessages(id!).map(m => `message:${m.id}`));
      expect(packet.sourceRefs.filter(ref => ref.startsWith("message:")).every(ref => localIds.has(ref))).toBe(true);
    }
    expect(f.runtime.workspace.getLockOwner(f.project.id)).toBeNull();
  } finally { await f.runtime.shutdown(); }
});

test("team or workspace operations stay exclusive while single chats can share the project", async () => {
  const f = fixture();
  try {
    f.runtime.workspace.acquireLock(f.project.id, "team-integration");
    await expect(f.runtime.sendMessage({ conversationId: f.first.id, content: "Conflicts with team integration." })).rejects.toMatchObject({ code: "WORKSPACE_BUSY" });
    expect(f.runtime.listMessages(f.first.id)).toHaveLength(0);
    f.runtime.workspace.releaseLock(f.project.id, "team-integration");
    await f.runtime.sendMessage({ conversationId: f.first.id, content: "Continue after exclusive operation." });
  } finally { f.runtime.workspace.releaseLock(f.project.id, "team-integration"); await f.runtime.shutdown(); }
});

test("idle ACP processes are reused within one conversation and never borrowed by another", async () => {
  const f = fixture();
  const log = join(f.runtime.storage.paths.userDataDir, "mock-sessions.jsonl");
  f.runtime.setAgentSecret(f.agentId, "MOCK_SESSION_LOG", log);
  f.runtime.registerCustomAgent({ id: "other-agent", name: "Other fixture", vendor: "Fixture", officialUrl: "https://example.com", command: process.execPath,
    args: ["run", resolve("tests/fixtures/mock-acp-server.ts")], automationPolicy: "allowed" });
  const pidFor = (sessionId: string) => (readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) as Array<{sessionId: string; pid: number}>).find(record => record.sessionId === sessionId)!.pid;
  try {
    await f.runtime.sendMessage({ conversationId: f.first.id, content: "First private request." });
    const initial = f.runtime.getConversationDetail(f.first.id).sessions[0]!.providerSessionId!;
    await f.runtime.sendMessage({ conversationId: f.first.id, agentId: "other-agent", content: "Switch agent inside this conversation." });
    await f.runtime.sendMessage({ conversationId: f.second.id, content: "Start an independent conversation." });
    const independent = f.runtime.getConversationDetail(f.second.id).sessions[0]!.providerSessionId!;
    expect(pidFor(initial)).not.toBe(pidFor(independent));
    await f.runtime.sendMessage({ conversationId: f.first.id, agentId: f.agentId, content: "Switch back in the first conversation." });
    const restored = f.runtime.getConversationDetail(f.first.id).sessions.filter(session => session.agentId === f.agentId).at(-1)!.providerSessionId!;
    expect(pidFor(restored)).toBe(pidFor(initial));
    expect(JSON.stringify(f.runtime.getConversationDetail(f.second.id).contextDelivery!.packet)).not.toContain("First private request.");
  } finally { await f.runtime.shutdown(); }
});

test("failed prompts release the project lock so another conversation can continue", async () => {
  const f = fixture(true);
  try {
    await expect(f.runtime.sendMessage({ conversationId: f.first.id, content: "Fail this fixture prompt." })).rejects.toThrow();
    expect(f.runtime.workspace.getLockOwner(f.project.id)).toBeNull();
    f.runtime.setAgentSecret(f.agentId, "MOCK_FAIL_PROMPT", "0");
    await f.runtime.sendMessage({ conversationId: f.second.id, content: "Continue after failure." });
    expect(f.runtime.workspace.getLockOwner(f.project.id)).toBeNull();
  } finally { await f.runtime.shutdown(); }
});

test("restart restores each conversation's own provider session on the same project", async () => {
  const f = fixture();
  let runtime = f.runtime;
  const data = runtime.storage.paths.userDataDir;
  try {
    runtime.setAgentSecret(f.agentId, "MOCK_STATE_FILE", join(data, "native-sessions.json"));
    runtime.setAgentSecret(f.agentId, "MOCK_SUPPORTS_LOAD", "1");
    await runtime.sendMessage({ conversationId: f.first.id, content: "constraint: FIRST_RESTART_PRIVATE" });
    await runtime.sendMessage({ conversationId: f.second.id, content: "constraint: SECOND_RESTART_PRIVATE" });
    const initial = [f.first.id, f.second.id].map(id => runtime.getConversationDetail(id).sessions[0]!);
    expect(initial[0]!.providerSessionId).not.toBe(initial[1]!.providerSessionId);
    await runtime.shutdown();
    runtime = new CodeTeamsRuntime(new CodeTeamsStorage(data));
    await Promise.all([f.first.id, f.second.id].map(conversationId => runtime.sendMessage({ conversationId, content: "Continue after restart." })));
    for (const [index, id] of [f.first.id, f.second.id].entries()) {
      const detail = runtime.getConversationDetail(id);
      expect(detail.contextDelivery!.packet.recoveryMode).toBe("native_restored");
      expect(detail.contextDelivery!.packet.executionSessionId).toBe(initial[index]!.id);
      expect(detail.sessions[0]!.providerSessionId).toBe(initial[index]!.providerSessionId);
      expect(JSON.stringify(detail.contextDelivery!.packet)).not.toContain(index === 0 ? "SECOND_RESTART_PRIVATE" : "FIRST_RESTART_PRIVATE");
      expect(runtime.listMessages(id).filter(m => m.role === "user")).toHaveLength(2);
    }
  } finally { await runtime.shutdown(); }
});

test("cancelling one chat keeps another chat and its workspace lease active", async () => {
  const f = fixture();
  try {
    f.runtime.setAgentSecret(f.agentId, "MOCK_DELAY_MS", "120");
    await f.runtime.sendMessage({ conversationId: f.first.id, content: "Inspect first conversation.", async: true });
    await f.runtime.sendMessage({ conversationId: f.second.id, content: "Inspect second conversation.", async: true });
    const deadline = Date.now() + 3000;
    while ([f.first.id, f.second.id].some(id => f.runtime.getConversationDetail(id).contextDelivery?.status !== "sent")) {
      if (Date.now() > deadline) throw new Error("Fixtures did not reach prompt delivery.");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await f.runtime.cancelConversation(f.first.id);
    expect(f.runtime.workspace.getLockOwner(f.project.id)).toBe(`chat:${f.second.id}`);
    expect(() => f.runtime.workspace.acquireLock(f.project.id, "checkout")).toThrow();
    expect(f.runtime.getConversationDetail(f.second.id).activeTurn?.state).toBe("running");
    await f.runtime.cancelConversation(f.second.id);
    expect(f.runtime.workspace.getLockOwner(f.project.id)).toBeNull();
    f.runtime.setAgentSecret(f.agentId, "MOCK_DELAY_MS", "0");
    await f.runtime.sendMessage({ conversationId: f.second.id, content: "Continue after cancellation." });
    expect(f.runtime.workspace.getLockOwner(f.project.id)).toBeNull();
  } finally { await f.runtime.shutdown(); }
});
