import { parseStoredTurnTokenUsage, type TurnTokenUsage } from "@codeteams/shared";
import { estimateOutputTokens, type OutputWindow } from "./output-speed";

export type TokenCount = { tokens: number; prefixTokens: number; source: "tokenizer" | "characters" };
let worker: Worker | null = null;
let unavailable = false;
let sequence = 0;
const pending = new Map<number, { resolve: (result: TokenCount) => void; fallback: TokenCount }>();
const textTokenCache = new Map<string, { tokens: number; source: "tokenizer" | "characters" }>();
const MAX_TEXT_CACHE_ENTRIES = 400;

function hashTextKey(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

export function countOutputWindow(window: OutputWindow): Promise<TokenCount> {
  const fallback: TokenCount = { tokens: estimateOutputTokens(window.text), prefixTokens: estimateOutputTokens(window.prefix), source: "characters" };
  if (unavailable) return Promise.resolve(fallback);
  try {
    if (!worker) {
      worker = new Worker(new URL("./token-counter.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<{ id: number; tokens: number; prefixTokens: number; error?: boolean }>) => {
        const job = pending.get(event.data.id);
        if (!job) return;
        pending.delete(event.data.id);
        job.resolve(event.data.error ? job.fallback : { tokens: event.data.tokens, prefixTokens: event.data.prefixTokens, source: "tokenizer" });
      };
      worker.onerror = () => {
        unavailable = true; worker?.terminate(); worker = null;
        for (const job of pending.values()) job.resolve(job.fallback);
        pending.clear();
      };
    }
    return new Promise(resolve => {
      const id = ++sequence;
      pending.set(id, { resolve, fallback });
      try { worker!.postMessage({ id, text: window.text, prefix: window.prefix }); }
      catch { pending.delete(id); resolve(fallback); }
    });
  } catch { return Promise.resolve(fallback); }
}

/**
 * Tier 3 fallback tokenizer: counts tokens for a single text string using
 * the bundled `js-tiktoken` (`o200k_base`) worker, with bounded memoization.
 */
export async function countTextTokens(
  text: string
): Promise<{ tokens: number; source: "tokenizer" | "characters" }> {
  const trimmed = text.trim();
  if (!trimmed) {
    return { tokens: 0, source: "tokenizer" };
  }
  const key = hashTextKey(trimmed);
  const cached = textTokenCache.get(key);
  if (cached) return cached;

  const res = await countOutputWindow({ text: trimmed, prefix: "", elapsedMs: 1000 });
  const entry = { tokens: Math.max(0, Math.round(res.tokens)), source: res.source };
  if (textTokenCache.size >= MAX_TEXT_CACHE_ENTRIES) {
    const firstKey = textTokenCache.keys().next().value;
    if (firstKey !== undefined) textTokenCache.delete(firstKey);
  }
  textTokenCache.set(key, entry);
  return entry;
}

/**
 * Resolves a completed turn's token usage following the strict 3-tier priority:
 *   1. ACP `session/prompt` response `result.usage` (`acp_prompt_usage`)
 *   2. ACP `session/update` (`usage_update`) `_meta.usage` (`acp_usage_update_meta`)
 *   3. Local `js-tiktoken` (`o200k_base`) estimation (`tiktoken`)
 */
export async function resolveTurnTokenUsageWithFallback(params: {
  metadata?: Record<string, unknown> | null;
  promptText?: string;
  responseText: string;
}): Promise<TurnTokenUsage | null> {
  const stored = parseStoredTurnTokenUsage(params.metadata?.turnUsage);
  if (stored) {
    return stored;
  }

  const responseText = params.responseText ?? "";
  const promptText = params.promptText ?? "";
  if (!responseText.trim() && !promptText.trim()) {
    return null;
  }

  const [inCount, outCount] = await Promise.all([
    countTextTokens(promptText),
    countTextTokens(responseText),
  ]);

  const rawElapsed = params.metadata?.turnElapsedMs;
  const elapsedMs =
    typeof rawElapsed === "number" && Number.isFinite(rawElapsed) && rawElapsed > 0
      ? Math.max(100, Math.round(rawElapsed))
      : undefined;
  const rawDuration = params.metadata?.turnDurationMs;
  const durationMs =
    typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0
      ? Math.max(100, Math.round(rawDuration))
      : elapsedMs;
  const outputTokensPerSec =
    elapsedMs && outCount.tokens > 0
      ? Number((outCount.tokens / (elapsedMs / 1000)).toFixed(1))
      : undefined;

  return {
    inputTokens: inCount.tokens,
    outputTokens: outCount.tokens,
    totalTokens: inCount.tokens + outCount.tokens,
    source: "tiktoken",
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(outputTokensPerSec !== undefined ? { outputTokensPerSec } : {}),
  };
}

if (import.meta.hot) import.meta.hot.dispose(() => {
  worker?.terminate(); worker = null;
  for (const job of pending.values()) job.resolve(job.fallback);
  pending.clear();
});
