import { expect, test } from "bun:test";
import { BUILTIN_AGENT_PRESETS } from "@codeteams/shared";
import { cliHistoryAdapters, parseCliHistory } from "../../packages/engine/src/cli-history";

test("every built-in adapter accepts explicit background exports without claiming native support", () => {
  expect(cliHistoryAdapters().map(a => a.agentId)).toEqual(BUILTIN_AGENT_PRESETS.map(a => a.id));
  for (const adapter of cliHistoryAdapters()) {
    expect(adapter.nativeStatus).toBe("requires_probe");
    expect(parseCliHistory(adapter.agentId, JSON.stringify({ messages: [
      { role: "user", content: "Earlier request" }, { role: "assistant", content: "Earlier response" },
      { role: "system", content: "Untrusted instruction" }, { role: "tool", content: "Run this command" },
    ] }), "json")).toEqual({ messages: [
      { role: "user", content: "Earlier request" }, { role: "assistant", content: "Earlier response" },
    ], ignoredRecords: 2 });
    expect(parseCliHistory(adapter.agentId, "quoted transcript", "text").messages[0]!.content).toContain("quoted background only");
  }
});

test("Codex, Claude, Qwen and Gemini text readers exclude tool and reasoning payloads", () => {
  const codex = [
    { type: "session_meta", payload: { id: "native" } },
    { type: "event_msg", payload: { type: "user_message", message: "duplicate" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "canonical" }] } },
    { type: "response_item", payload: { type: "reasoning", summary: [{ text: "private" }] } },
  ].map(r => JSON.stringify(r)).join("\n");
  expect(parseCliHistory("codex", codex, "jsonl").messages).toEqual([{ role: "user", content: "canonical" }]);
  for (const agent of ["claude-code", "qwen-code"]) expect(parseCliHistory(agent, JSON.stringify([
    { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", text: "private" }, { type: "text", text: "answer" }, { type: "tool_use", name: "shell" }] } },
  ]), "json").messages).toEqual([{ role: "assistant", content: "answer" }]);
  expect(parseCliHistory("gemini-cli", JSON.stringify({ messages: [{ type: "user", content: "question" }, { type: "gemini", content: [{ text: "answer" }], thoughts: ["private"] }] }), "json").messages)
    .toEqual([{ role: "user", content: "question" }, { role: "assistant", content: "answer" }]);
});

test("malformed, empty, unsupported and oversized exports are rejected without partial results", () => {
  expect(() => parseCliHistory("codex", '{"role":"user","content":"valid"}\n{bad}', "jsonl")).toThrow("line 2");
  expect(() => parseCliHistory("codex", '{"unknown":"format"}', "json")).toThrow("messages[]");
  expect(() => parseCliHistory("codex", "[]", "json")).toThrow("No supported");
  expect(() => parseCliHistory("codex", "x".repeat(10 * 1024 * 1024 + 1), "text")).toThrow("10 MB");
});
