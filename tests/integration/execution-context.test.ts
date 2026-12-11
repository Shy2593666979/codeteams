import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CodeTeamsStorage } from "@codeteams/storage";
import { CodeTeamsRuntime } from "@codeteams/engine";
import { ExecutionContextStore, planExecutionContext } from "../../packages/engine/src/execution-context";
import { PlanProposalSchema, TeamSnapshotSchema } from "@codeteams/shared";

function register(runtime: CodeTeamsRuntime, id: string, stateFile: string, supportsLoad = true) {
  runtime.registerCustomAgent({ id, name: id, vendor: "Fixture", officialUrl: "https://example.com", command: process.execPath,
    args: ["run", resolve("tests/fixtures/mock-acp-server.ts")], automationPolicy: "allowed" });
  const values = { MOCK_STATE_FILE: stateFile, MOCK_SUPPORTS_LOAD: supportsLoad ? "1" : "0", MOCK_DELAY_MS: "0" };
  for (const [key, value] of Object.entries(values)) runtime.setAgentSecret(id, key, value);
  runtime.configureAgent({ id, envRefs: Object.fromEntries(Object.keys(values).map(key => [key, `secret:${id}:${key}`])) });
}

describe("persisted execution context with real ACP mock transport", () => {
  test("single -> team -> single shares background while roles use isolated, traceable execution sessions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-context-team-"));
    const storage = new CodeTeamsStorage(dir);
    const runtime = new CodeTeamsRuntime(storage);
    try {
      register(runtime, "context-a", join(dir, "a.json"));
      const project = runtime.openProject(mkdtempSync(join(tmpdir(), "ct-team-repo-")));
      const conversation = runtime.createConversation({ projectId: project.id, mode: "single", agentId: "context-a" });
      await runtime.sendMessage({ conversationId: conversation.id, content: "约束：保留用户已有文件" });
      const primaryId = runtime.getConversationDetail(conversation.id).contextDelivery!.packet.executionSessionId;
      const team = TeamSnapshotSchema.parse({ id: "team", name: "Same agent, separate roles", members: [
        { id: "research", name: "Research", agentRef: "context-a", role: "researcher" },
        { id: "review", name: "Review", agentRef: "context-a", role: "reviewer" },
      ], policy: {} });
      const plan = PlanProposalSchema.parse({ objective: "Analyze and review", planVersion: 1, tasks: [
        { id: "analyze", title: "Analyze", objective: "Analyze only", role: "researcher", memberId: "research", permission: "readonly", binding: "required" },
        { id: "review", title: "Review", objective: "Review independently", role: "reviewer", memberId: "review", permission: "readonly", binding: "required", dependsOn: ["analyze"] },
      ] });
      const run = await runtime.team.start({ projectId: project.id, conversationId: conversation.id, input: "Analyze and review", teamMode: true, teamOverride: team, explicitPlan: plan });
      await expect(runtime.sendMessage({ conversationId: conversation.id, content: "Concurrent write" })).rejects.toThrow();
      const done = await runtime.team.waitForRun(run.id);
      expect(done.state).toBe("succeeded");
      expect(done.workingStateVersion).toBe(1);
      const attempts = done.attempts.filter(a => a.contextPacketRef);
      expect(attempts).toHaveLength(2);
      expect(new Set(attempts.map(a => a.sessionRef)).size).toBe(2);
      for (const attempt of attempts) {
        const packet = JSON.parse((storage.sqlite.query("SELECT payload_json FROM context_packets WHERE id=?").get(attempt.contextPacketRef!) as any).payload_json);
        expect(packet.deliveryKind).toBe("task");
        expect(packet.workingStateVersion).toBe(1);
        expect(packet.sections.find((s: any) => s.kind === "working_state").content).toContain("保留用户已有文件");
        expect(packet.executionSessionId).toBe(attempt.sessionRef);
        expect(packet.executionSessionId).not.toBe(primaryId);
      }
      const delivery = runtime.listMessages(conversation.id).find(m => m.kind === "final_summary" && m.metadata?.teamDelivery);
      expect(delivery).toBeDefined();
      await runtime.sendMessage({ conversationId: conversation.id, content: "Explain the team delivery." });
      const after = runtime.getConversationDetail(conversation.id).contextDelivery!.packet;
      expect(after.executionSessionId).toBe(primaryId);
      expect(after.sourceRefs).toContain(`message:${delivery!.id}`);
    } finally { await runtime.shutdown(); }
  });
  test("shared constraints survive history pressure, agent switching, correction and restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-shared-state-"));
    const storage = new CodeTeamsStorage(dir);
    let runtime = new CodeTeamsRuntime(storage);
    try {
      register(runtime, "context-a", join(dir, "a.json"));
      register(runtime, "context-b", join(dir, "b.json"));
      const project = runtime.openProject(mkdtempSync(join(tmpdir(), "ct-state-project-")));
      const conv = runtime.createConversation({ projectId: project.id, mode: "single", agentId: "context-a" });
      await runtime.sendMessage({ conversationId: conv.id, content: "约束：不要改 docs" });
      const nextSeq = runtime.listMessages(conv.id).at(-1)!.seq + 1;
      for (let i = 0; i < 30; i++) storage.sqlite.query("INSERT INTO messages(id,conversation_id,role,seq,kind,content,created_at) VALUES(?,?,'assistant',?,'text',?,?)")
        .run(`pressure-${i}`, conv.id, nextSeq + i, "history ".repeat(2000), new Date().toISOString());
      await runtime.sendMessage({ conversationId: conv.id, agentId: "context-b", content: "Continue." });
      const packet = runtime.getConversationDetail(conv.id).contextDelivery!.packet;
      expect(packet.workingStateVersion).toBe(1);
      expect(packet.sections.find(s => s.kind === "working_state")!.content).toContain("不要改 docs");
      expect(packet.omittedRefs.length).toBeGreaterThan(0);
      await runtime.sendMessage({ conversationId: conv.id, content: "修改约束：不要改 docs => 只允许修改 docs/guide.md" });
      await runtime.shutdown();
      runtime = new CodeTeamsRuntime(new CodeTeamsStorage(dir));
      expect(runtime.getWorkingState(conv.id).version).toBe(2);
      expect(runtime.getWorkingState(conv.id, 1).items[0]!.content).toBe("不要改 docs");
      await runtime.sendMessage({ conversationId: conv.id, content: "Continue after restart." });
      expect(runtime.getConversationDetail(conv.id).contextDelivery!.packet.sections.find(s => s.kind === "working_state")!.content).toContain("只允许修改 docs/guide.md");
    } finally { await runtime.shutdown(); }
  });
  test("A -> B -> A uses packet receipts, includes team summaries, and resumes natively after restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-context-"));
    const repo = mkdtempSync(join(tmpdir(), "ct-context-repo-"));
    const storage = new CodeTeamsStorage(dir);
    let runtime = new CodeTeamsRuntime(storage);
    try {
      register(runtime, "context-a", join(dir, "a.json"));
      register(runtime, "context-b", join(dir, "b.json"));
      const project = runtime.openProject(repo);
      const conv = runtime.createConversation({ projectId: project.id, mode: "single", agentId: "context-a" });
      const first = await runtime.sendMessage({ conversationId: conv.id, content: "Keep existing user files." });
      const initial = runtime.getConversationDetail(conv.id).contextDelivery!;
      expect(initial.status).toBe("completed");
      expect(initial.packet.recoveryMode).toBe("new");
      // A real team delivery kind must enter the same production selector.
      storage.sqlite.query("INSERT INTO messages(id,conversation_id,role,seq,kind,content,created_at) VALUES(?,?,'assistant',3,'final_summary','Team delivery is ready.',?)")
        .run("team-summary", conv.id, new Date().toISOString());
      await runtime.sendMessage({ conversationId: conv.id, agentId: "context-b", content: "Review the delivery." });
      expect(runtime.getConversationDetail(conv.id).contextDelivery!.packet.sourceRefs).toContain("message:team-summary");
      await runtime.sendMessage({ conversationId: conv.id, agentId: "context-a", content: "Continue after review." });
      const back = runtime.getConversationDetail(conv.id).contextDelivery!;
      expect(back.packet.sourceRefs).not.toContain(`message:${first.userMessage.id}`);
      expect(back.packet.sourceRefs).toContain("message:team-summary");
      expect(back.packet.executionSessionId).toBe(initial.packet.executionSessionId);
      await runtime.shutdown();
      runtime = new CodeTeamsRuntime(new CodeTeamsStorage(dir));
      await runtime.prepareConversationSession(conv.id);
      await runtime.sendMessage({ conversationId: conv.id, content: "Continue after restart." });
      const restored = runtime.getConversationDetail(conv.id).contextDelivery!;
      expect(restored.packet.recoveryMode).toBe("native_restored");
      expect(restored.packet.executionSessionId).toBe(back.packet.executionSessionId);
      expect(restored.packet.sections.some(s => s.kind === "history")).toBe(false);
    } finally { await runtime.shutdown(); }
  });

  test.each([false, true])("rebuilds when native recovery is unsupported or fails (supportsLoad=%s)", async (supportsLoad) => {
    const dir = mkdtempSync(join(tmpdir(), "ct-context-rebuild-"));
    let runtime = new CodeTeamsRuntime(new CodeTeamsStorage(dir));
    try {
      register(runtime, "context-agent", join(dir, "state.json"), supportsLoad);
      const p = runtime.openProject(mkdtempSync(join(tmpdir(), "ct-context-project-")));
      const c = runtime.createConversation({ projectId: p.id, mode: "single", agentId: "context-agent" });
      await runtime.sendMessage({ conversationId: c.id, content: "Never overwrite my uncommitted files." });
      const old = runtime.getConversationDetail(c.id).contextDelivery!.packet;
      await runtime.shutdown();
      if (supportsLoad) writeFileSync(join(dir, "state.json"), "[]");
      runtime = new CodeTeamsRuntime(new CodeTeamsStorage(dir));
      await runtime.prepareConversationSession(c.id);
      await runtime.sendMessage({ conversationId: c.id, content: "What is next?" });
      const rebuilt = runtime.getConversationDetail(c.id).contextDelivery!.packet;
      expect(rebuilt.recoveryMode).toBe("rebuilt");
      expect(rebuilt.generation).toBeGreaterThan(old.generation);
      expect(rebuilt.executionSessionId).not.toBe(old.executionSessionId);
      expect(rebuilt.sections.find(s => s.kind === "history")?.content).toContain("Never overwrite");
    } finally { await runtime.shutdown(); }
  });

  test("crash reconciliation preserves uncertain inputs and never replays them on startup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-context-uncertain-"));
    const storage = new CodeTeamsStorage(dir);
    let runtime = new CodeTeamsRuntime(storage);
    try {
      const state = join(dir, "state.json");
      register(runtime, "context-agent", state);
      const p = runtime.openProject(mkdtempSync(join(tmpdir(), "ct-context-project-")));
      const c = runtime.createConversation({ projectId: p.id, mode: "single", agentId: "context-agent" });
      const response = await runtime.sendMessage({ conversationId: c.id, content: "Inspect only." });
      const session = runtime.getConversationDetail(c.id).contextDelivery!.packet;
      const store = new ExecutionContextStore(storage);
      const planned = planExecutionContext({ conversationId: c.id, sessionId: session.executionSessionId, agentId: "context-agent", generation: session.generation,
        recoveryMode: "continued", requestId: response.userMessage.id, request: "Unconfirmed side effect", messages: [], covered: new Set(), workspace: "" });
      store.prepare(planned.packet, response.userMessage.id, "context-agent");
      store.transition(planned.packet.id, "sent");
      const before = readFileSync(state, "utf8");
      await runtime.shutdown();
      runtime = new CodeTeamsRuntime(new CodeTeamsStorage(dir));
      expect(runtime.getConversationDetail(c.id).contextDelivery!.status).toBe("uncertain");
      expect(readFileSync(state, "utf8")).toBe(before);
      await runtime.sendMessage({ conversationId: c.id, content: "Inspect current files before doing anything." });
      const next = runtime.getConversationDetail(c.id).contextDelivery!.packet;
      expect(next.executionSessionId).not.toBe(session.executionSessionId);
      expect(next.recoveryMode).toBe("rebuilt");
    } finally { await runtime.shutdown(); }
  });
});
