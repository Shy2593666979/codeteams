import { expect, test } from "bun:test";
import { ExecutionContextStore, planExecutionContext } from "../../packages/engine/src/execution-context";
import { ContextEngine } from "../../packages/engine/src/context-engine";
import type { Message, WorkspaceStatus } from "@codeteams/shared";
import { Database } from "bun:sqlite";
import { MIGRATIONS, runMigrations } from "@codeteams/storage";

const message = (id: string, seq: number, content: string, role: Message["role"] = "user"): Message => ({
  id, seq, content, role, conversationId: "c", sessionId: null, kind: "text", createdAt: "", metadata: null,
});
const base = { conversationId: "c", sessionId: "s", generation: 1, agentId: "a", requestId: "now", recoveryMode: "new" as const, workspace: "branch main", covered: new Set<string>() };

test("long current requests survive history budgets intact and omissions are traceable", () => {
  const request = "Do not delete user changes.\n" + "x".repeat(24_000) + "\nFINAL REQUIREMENT";
  const result = planExecutionContext({ ...base, request, historyBudget: 80,
    messages: [message("old", 1, "y".repeat(20_000)), message("now", 2, request)] });
  expect(result.prompt.endsWith(request)).toBe(true);
  expect(result.packet.omittedRefs).toEqual(["message:old"]);
  expect(result.packet.sourceRefs).toEqual(["message:now"]);
  expect(result.packet.budgetIsEstimate).toBe(true);
});

test("historical attachments and tool evidence are explicit background, not silently dropped or promoted to proof", () => {
  const previous = message("previous", 1, "Inspect the screenshot.");
  previous.metadata = { attachments: [{ name: "error.png", mimeType: "image/png" }], segments: [{ type: "tool", title: "run tests", status: "completed" }] };
  const { packet, prompt } = planExecutionContext({ ...base, request: "Continue", messages: [previous],
    attachments: [{ name: "new.png", mimeType: "image/png", kind: "image" }] });
  expect(prompt).toContain("error.png");
  expect(prompt).toContain("binary not resent");
  expect(prompt).toContain("not independent verification");
  expect(packet.attachmentRefs[0]!.contentHash).toHaveLength(64);
});

test("user constraints win over assistant discussion and known secrets are redacted", () => {
  const { prompt, packet } = planExecutionContext({ ...base, request: "Continue", historyBudget: 230, knownSecrets: ["fixture-secret-value"],
    messages: [message("rule", 1, "Never reset the repository. fixture-secret-value"), message("chat", 2, "z".repeat(100), "assistant")] });
  expect(packet.sourceRefs).toContain("message:rule");
  expect(packet.omittedRefs).toContain("message:chat");
  expect(prompt).not.toContain("fixture-secret-value");
});

test("legacy single-chat builders also preserve an oversized current request", () => {
  const engine = new ContextEngine(null as never);
  const workspaceStatus = { canonicalPath: "/repo", changedFiles: [] } as unknown as WorkspaceStatus;
  const objective = "CURRENT".repeat(4000);
  expect(engine.buildReconstructedRecoveryPrompt({ objective, recentMessages: [], workspaceStatus }).endsWith(objective)).toBe(true);
  expect(engine.buildCrossAgentDeltaPrompt({ objective, targetAgentName: "a", deltaMessages: [], workspaceStatus }).endsWith(objective)).toBe(true);
});

test("v2 database upgrades preserve historical messages and leave legacy delivery identity unknown", () => {
  const db = new Database(":memory:");
  try {
    for (const migration of MIGRATIONS.filter(m => m.version < 3)) db.exec(migration.sql);
    db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT)");
    db.exec("INSERT INTO schema_migrations VALUES(1,'base',''),(2,'team','')");
    db.exec("INSERT INTO projects(id,name,canonical_path,created_at,last_opened_at) VALUES('p','p','/repo','','')");
    db.exec("INSERT INTO conversations(id,project_id,title,mode,created_at,updated_at) VALUES('c','p','legacy','single','','')");
    db.exec("INSERT INTO agent_sessions(id,conversation_id,agent_id,provider_session_id,cwd,state,created_at,updated_at) VALUES('s','c','a','native-id','/repo','idle','','')");
    db.exec("INSERT INTO messages(id,conversation_id,session_id,role,seq,kind,content,created_at) VALUES('m','c','s','user',1,'text','preserve this','')");
    expect(runMigrations(db)).toEqual([3, 4, 5, 6, 7]);
    expect(runMigrations(db)).toEqual([]);
    expect(db.query("SELECT content FROM messages").get()).toEqual({ content: "preserve this" });
    expect(db.query("SELECT generation,config_digest,recovery_mode,provider_session_id FROM agent_sessions").get())
      .toEqual({ generation: 0, config_digest: null, recovery_mode: "unknown", provider_session_id: "native-id" });
    expect(db.query("SELECT COUNT(*) AS count FROM context_deliveries").get()).toEqual({ count: 0 });
    const store = new ExecutionContextStore({ sqlite: db });
    const { packet } = planExecutionContext({ ...base, requestId: "m", request: "Inspect only", messages: [] });
    store.prepare(packet, "m", "a");
    const original = db.query("SELECT payload_json FROM context_packets").get();
    store.transition(packet.id, "completed");
    expect(store.latest("c")!.status).toBe("prepared");
    store.transition(packet.id, "sent");
    expect([...store.covered("s")]).toEqual([]);
    store.reconcile();
    expect(store.latest("c")!.status).toBe("uncertain");
    store.transition(packet.id, "completed");
    expect(store.latest("c")!.status).toBe("uncertain");
    expect([...store.covered("s")]).toEqual([]);
    expect(db.query("SELECT payload_json FROM context_packets").get()).toEqual(original);
  } finally { db.close(); }
});
