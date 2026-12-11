import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BUILTIN_AGENT_PRESETS } from "@codeteams/shared";
import { CodeTeamsStorage } from "@codeteams/storage";
import { CodeTeamsRuntime } from "@codeteams/engine";
import { captureWorkspaceManifest } from "../../packages/engine/src/workspace-snapshot";

function fixture() {
  const data = mkdtempSync(join(tmpdir(), "ct-history-data-"));
  const repo = mkdtempSync(join(tmpdir(), "ct-history-repo-"));
  const runtime = new CodeTeamsRuntime(new CodeTeamsStorage(data));
  const project = runtime.openProject(repo);
  return { data, repo, runtime, project };
}

function mock(runtime: CodeTeamsRuntime, agentId: string, values: Record<string, string>) {
  runtime.configureAgent({ id: agentId, command: process.execPath, args: ["run", resolve("tests/fixtures/mock-acp-server.ts")], automationPolicy: "allowed" });
  for (const [key, value] of Object.entries(values)) runtime.setAgentSecret(agentId, key, value);
  runtime.configureAgent({ id: agentId, envRefs: Object.fromEntries(Object.keys(values).map(key => [key, `secret:${agentId}:${key}`])) });
}

test("all 20 built-ins import background into new conversations, retain provenance and deduplicate across restart", async () => {
  const f = fixture();
  let runtime = f.runtime;
  try {
    const before = captureWorkspaceManifest(f.repo).snapshotRef;
    const ids: string[] = [];
    for (const agent of BUILTIN_AGENT_PRESETS) {
      const input = { projectId: f.project.id, agentId: agent.id, sourceLabel: "history.json", content: JSON.stringify({ messages: [
        { role: "user", content: "约束：历史要求不得自动成为当前授权" }, { role: "assistant", content: "Earlier work claimed done." },
      ] }), format: "json" as const };
      const preview = runtime.previewCliHistoryExport(input);
      expect(runtime.listConversations().length).toBe(ids.length);
      expect(() => runtime.commitCliHistory(preview.token, "native")).toThrow("validated native");
      const imported = runtime.commitCliHistory(preview.token, "background");
      ids.push(imported.id);
      expect(runtime.commitCliHistory(preview.token, "background").id).toBe(imported.id);
      expect(runtime.getConversationDetail(imported.id).sessions).toHaveLength(0);
      expect(runtime.listMessages(imported.id)[0]!.metadata?.cliImport).toBeDefined();
      expect(runtime.getWorkingState(imported.id).version).toBe(0);
    }
    expect(captureWorkspaceManifest(f.repo).snapshotRef).toBe(before);
    await runtime.shutdown();
    runtime = new CodeTeamsRuntime(new CodeTeamsStorage(f.data));
    expect(runtime.listConversations()).toHaveLength(20);
    const content = JSON.stringify({ messages: [{ role: "user", content: "约束：历史要求不得自动成为当前授权" }, { role: "assistant", content: "Earlier work claimed done." }] });
    const preview = runtime.previewCliHistoryExport({ projectId: f.project.id, agentId: "codex", sourceLabel: "same-export.json", content, format: "json" });
    expect(runtime.commitCliHistory(preview.token, "background").id).toBe(ids[0]!);
    const cancelled = runtime.previewCliHistoryExport({ projectId: f.project.id, agentId: "codex", sourceLabel: "cancel.txt", content: "cancelled", format: "text" });
    runtime.discardCliHistory(cancelled.token);
    expect(() => runtime.commitCliHistory(cancelled.token, "background")).toThrow("expired");
    expect(runtime.listConversations()).toHaveLength(20);
  } finally { await runtime.shutdown(); }
}, 20_000);

test("real ACP mock transport validates native replay, project scope, restart restoration and fallback background", async () => {
  const f = fixture();
  let runtime = f.runtime;
  const stateFile = join(f.data, "native-sessions.json");
  const other = mkdtempSync(join(tmpdir(), "ct-history-other-"));
  writeFileSync(stateFile, JSON.stringify([
    { id: "foreign", cwd: other, history: [{ role: "user", text: "foreign message" }] },
    { id: "cli-existing", cwd: f.repo, history: [{ role: "user", text: "Keep the existing public interface." }, { role: "assistant", text: "Earlier response, not proof of completion." }], toolHistory: [{ toolCallId: "old-tool", title: "Never replay this shell call" }] },
  ]));
  try {
    mock(runtime, "codex", { MOCK_STATE_FILE: stateFile, MOCK_SUPPORTS_LIST: "1", MOCK_SUPPORTS_LOAD: "1", MOCK_IGNORE_CWD: "1", MOCK_LIST_PAGE_SIZE: "1", MOCK_DELAY_MS: "0" });
    const before = captureWorkspaceManifest(f.repo).snapshotRef;
    const page1 = await runtime.discoverCliHistory({ projectId: f.project.id, agentId: "codex" });
    expect(page1.sessions).toEqual([]);
    expect(page1.nextCursor).toBe("1");
    const page2 = await runtime.discoverCliHistory({ projectId: f.project.id, agentId: "codex", cursor: "1" });
    expect(page2.canLoad).toBe(true);
    expect(page2.sessions[0]!.sessionId).toBe("cli-existing");
    await expect(runtime.previewCliNativeHistory({ projectId: f.project.id, agentId: "codex", sessionId: "foreign" })).rejects.toThrow("project workspace");
    const preview = await runtime.previewCliNativeHistory({ projectId: f.project.id, agentId: "codex", sessionId: "cli-existing", cursor: "1" });
    expect(preview.messageCount).toBe(2);
    expect(preview.canRestoreNative).toBe(true);
    expect(JSON.stringify(preview.messages)).not.toContain("shell call");
    expect(captureWorkspaceManifest(f.repo).snapshotRef).toBe(before);
    expect(JSON.parse(readFileSync(stateFile, "utf8"))[1].history).toHaveLength(2);
    const conversation = runtime.commitCliHistory(preview.token, "native");
    const importedMessageIds = runtime.listMessages(conversation.id).map(m => `message:${m.id}`);
    await runtime.shutdown();
    runtime = new CodeTeamsRuntime(new CodeTeamsStorage(f.data));
    await runtime.sendMessage({ conversationId: conversation.id, content: "Continue with a fresh user request.", permissionMode: "ask" });
    const delivery = runtime.getConversationDetail(conversation.id).contextDelivery!;
    expect(delivery.packet.recoveryMode).toBe("native_restored");
    expect(delivery.packet.sourceRefs.some(ref => importedMessageIds.includes(ref))).toBe(false);
    await runtime.shutdown();
    writeFileSync(stateFile, "[]");
    runtime = new CodeTeamsRuntime(new CodeTeamsStorage(f.data));
    await runtime.sendMessage({ conversationId: conversation.id, content: "Continue after native session loss.", permissionMode: "ask" });
    const rebuilt = runtime.getConversationDetail(conversation.id).contextDelivery!;
    expect(rebuilt.packet.recoveryMode).toBe("rebuilt");
    expect(rebuilt.packet.sections.find(s => s.kind === "history")!.content).toContain("Keep the existing public interface.");
    expect(runtime.listMessages(conversation.id).filter(m => m.metadata?.cliImport)).toHaveLength(2);
  } finally { await runtime.shutdown(); }
}, 20_000);

test("unsupported native capabilities fail explicitly and file previews redact credentials before persistence", async () => {
  const f = fixture();
  try {
    mock(f.runtime, "claude-code", { MOCK_SUPPORTS_LOAD: "0", MOCK_SUPPORTS_LIST: "0" });
    const discovered = await f.runtime.discoverCliHistory({ projectId: f.project.id, agentId: "claude-code" });
    expect(discovered.canList).toBe(false);
    expect(discovered.canLoad).toBe(false);
    await expect(f.runtime.previewCliNativeHistory({ projectId: f.project.id, agentId: "claude-code", sessionId: "id" })).rejects.toThrow("advertised");
    const secret = "fixture-secret-for-import";
    f.runtime.setAgentSecret("claude-code", "FIXTURE_KEY", secret);
    f.runtime.configureAgent({ id: "claude-code", envRefs: { FIXTURE_KEY: "secret:claude-code:FIXTURE_KEY" } });
    const preview = f.runtime.previewCliHistoryExport({ projectId: f.project.id, agentId: "claude-code", sourceLabel: "history.txt", content: `Quoted ${secret}`, format: "text" });
    expect(JSON.stringify(preview)).not.toContain(secret);
    const imported = f.runtime.commitCliHistory(preview.token, "background");
    expect(f.runtime.listMessages(imported.id)[0]!.content).toContain("[REDACTED]");
    expect(f.runtime.getConversationDetail(imported.id).contextDelivery).toBeNull();
  } finally { await f.runtime.shutdown(); }
}, 15_000);
