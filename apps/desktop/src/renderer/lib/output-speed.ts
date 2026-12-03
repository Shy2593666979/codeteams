import type { CoreEvent } from "@codeteams/shared";

export const OUTPUT_WINDOW_MS = 5_000;
export const OUTPUT_IDLE_MS = 1_500;
const MAX_WINDOW_CHARS = 32_768;
export interface OutputSpeedSample {
  streamKey: string;
  lastChunkAt: number;
  generationAt: number;
  points: Array<{ at: number; text: string }>;
  paused: boolean;
}
export interface OutputWindow { text: string; prefix: string; elapsedMs: number }

/** Receipt time is monotonic and local; provider clocks and UI smoothing are ignored. */
export function updateOutputSpeed(previous: OutputSpeedSample | undefined, event: CoreEvent, receivedAt = performance.now()): OutputSpeedSample | undefined {
  const payload = event.payload as { text?: unknown; role?: string; state?: string; status?: string } | undefined;
  if (event.type === "message.completed" && payload?.role === "user") return undefined;
  if (!Number.isFinite(receivedAt)) return previous;
  const streamKey = event.nodeRunId ?? event.sessionId ?? "chat";
  if (["chat.state", "run.state", "node.state"].includes(event.type) && ["completed", "failed", "cancelled", "interrupted", "paused"].includes(payload?.state ?? "")) {
    return event.type === "node.state" && previous?.streamKey !== streamKey ? previous : undefined;
  }
  if (event.type === "message.completed" && payload?.role === "assistant" && previous?.streamKey === streamKey) return undefined;
  if (previous && ((previous.streamKey === streamKey && (event.type === "thought.delta" || event.type.startsWith("tool."))) || (event.type === "chat.state" && payload?.state === "waiting_permission"))) {
    // No tool, permission wait or visible reasoning time enters a text-speed window.
    return previous.paused ? previous : { ...previous, points: [], paused: true };
  }
  if (event.type !== "message.delta" || typeof payload?.text !== "string" || !payload.text.length) return previous;
  const restart = !previous || previous.paused || previous.streamKey !== streamKey || receivedAt - previous.lastChunkAt > OUTPUT_IDLE_MS;
  let points = restart ? [] : previous.points.slice();
  points.push({ at: receivedAt, text: payload.text.slice(-MAX_WINDOW_CHARS) });
  // Preserve one baseline before the sliding window so its initial batch is not counted.
  while (points.length > 2 && points[1]!.at <= receivedAt - OUTPUT_WINDOW_MS) points.shift();
  let chars = points.reduce((sum, point) => sum + point.text.length, 0);
  while (points.length > 1 && chars > MAX_WINDOW_CHARS) chars -= points.shift()!.text.length;
  return { streamKey, lastChunkAt: receivedAt, generationAt: restart ? receivedAt : previous.generationAt, points, paused: false };
}

export function getOutputWindow(sample: OutputSpeedSample | undefined, now: number): OutputWindow | null {
  if (!sample || sample.paused || sample.points.length < 2 || now - sample.lastChunkAt > OUTPUT_IDLE_MS) return null;
  const points = sample.points;
  let baseline = 0;
  while (baseline + 1 < points.length && points[baseline + 1]!.at <= now - OUTPUT_WINDOW_MS) baseline++;
  const selected = points.slice(baseline);
  const elapsedMs = now - selected[0]!.at;
  if (selected.length < 2 || elapsedMs < 250) return null;
  return { text: selected.map(point => point.text).join(""), prefix: selected[0]!.text, elapsedMs };
}

export function calculateOutputSpeed(window: OutputWindow, tokens: number, prefixTokens: number): number {
  return Math.max(0, tokens - prefixTokens) / (window.elapsedMs / 1000);
}

/** Fallback only if the bundled tokenizer worker is unavailable. Never a billing count. */
export function estimateOutputTokens(text: string): number {
  let count = 0;
  for (const character of text) count += /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(character) ? 1.5 : character.codePointAt(0)! <= 127 ? .25 : 1;
  return count;
}
