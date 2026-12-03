import { expect, test } from "bun:test";
import { Tiktoken } from "js-tiktoken/lite";
import o200kBase from "js-tiktoken/ranks/o200k_base";
import type { CoreEvent } from "@codeteams/shared";
import { calculateOutputSpeed, getOutputWindow, updateOutputSpeed } from "../../apps/desktop/src/renderer/lib/output-speed";

const event = (type: string, payload: unknown, nodeRunId?: string): CoreEvent => ({
  eventId: "event", seq: 1, projectId: "project", conversationId: "chat", sessionId: "session",
  timestamp: "2026-01-01T00:00:00.000Z", type, payload, ...(nodeRunId ? { nodeRunId } : {}),
});
const encoder = new Tiktoken(o200kBase);
const count = (text: string) => encoder.encode(text, [], []).length;

test("continuous text is tokenized as a whole rather than per chunk", () => {
  let sample = updateOutputSpeed(undefined, event("message.delta", { text: "hel" }), 1000);
  sample = updateOutputSpeed(sample, event("message.delta", { text: "lo world 中文" }), 2000);
  const window = getOutputWindow(sample, 2000)!;
  expect(window.text).toBe("hello world 中文");
  expect(calculateOutputSpeed(window, count(window.text), count(window.prefix))).toBe(count("hello world 中文") - count("hel"));
  expect(getOutputWindow(undefined, 2000)).toBeNull();
});

test("tools, thoughts and idle gaps reset the generation clock", () => {
  let sample = updateOutputSpeed(undefined, event("message.delta", { text: "first" }), 1000);
  sample = updateOutputSpeed(sample, event("message.delta", { text: " text" }), 1500);
  sample = updateOutputSpeed(sample, event("tool.started", {}), 1600);
  expect(getOutputWindow(sample, 1600)).toBeNull();
  sample = updateOutputSpeed(sample, event("message.delta", { text: "after tool" }), 12000);
  expect(sample?.points).toHaveLength(1);
  sample = updateOutputSpeed(sample, event("message.delta", { text: " result" }), 13000);
  expect(getOutputWindow(sample, 13000)?.elapsedMs).toBe(1000);
  expect(getOutputWindow(sample, 15000)).toBeNull();
  sample = updateOutputSpeed(sample, event("message.delta", { text: "new burst" }), 16000);
  expect(sample?.points).toHaveLength(1);
  sample = updateOutputSpeed(sample, event("thought.delta", { text: "reasoning" }), 16100);
  expect(sample?.paused).toBe(true);
});

test("completion, cancellation and new turns discard samples immediately", () => {
  const sample = updateOutputSpeed(undefined, event("message.delta", { text: "output" }), 1000);
  expect(updateOutputSpeed(sample, event("message.completed", { role: "assistant" }), 2000)).toBeUndefined();
  for (const state of ["completed", "cancelled", "failed", "interrupted", "paused"]) {
    expect(updateOutputSpeed(sample, event("chat.state", { state }), 2000)).toBeUndefined();
  }
  expect(updateOutputSpeed(sample, event("message.completed", { role: "user" }), 2000)).toBeUndefined();
});

test("team steps do not mix, and older steps cannot finish the current step", () => {
  let sample = updateOutputSpeed(undefined, event("message.delta", { text: "old" }, "a"), 1000);
  sample = updateOutputSpeed(sample, event("message.delta", { text: "new" }, "b"), 2000);
  expect(sample?.points).toHaveLength(1);
  expect(updateOutputSpeed(sample, event("node.state", { state: "completed" }, "a"), 2100)).toBe(sample);
});

test("window storage remains bounded and provider wall clocks are ignored", () => {
  let sample = updateOutputSpeed(undefined, event("message.delta", { text: "a" }), 1000);
  for (let i = 1; i < 100; i++) sample = updateOutputSpeed(sample, event("message.delta", { text: "x".repeat(1000) }), 1000 + i * 100);
  expect(sample!.points.reduce((sum, point) => sum + point.text.length, 0)).toBeLessThanOrEqual(32768);
  expect(sample!.points[0]!.at).toBeGreaterThan(1000);
  expect(updateOutputSpeed(sample, event("message.delta", { text: "invalid receipt" }), NaN)).toBe(sample);
});
