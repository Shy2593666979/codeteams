import { TurnTokenUsageSchema, type TurnTokenUsage } from "./models";

function toNonNegNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.round(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function computeSpeed(
  outputTokens: number,
  elapsedMs?: number,
  durationMs?: number
): { elapsedMs?: number; durationMs?: number; outputTokensPerSec?: number } {
  const safeDurationMs =
    typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0
      ? Math.max(100, Math.round(durationMs))
      : undefined;
  if (
    typeof elapsedMs !== "number" ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs <= 0
  ) {
    return safeDurationMs !== undefined ? { durationMs: safeDurationMs } : {};
  }
  const safeElapsedMs = Math.max(100, Math.round(elapsedMs));
  if (outputTokens <= 0) {
    return {
      elapsedMs: safeElapsedMs,
      ...(safeDurationMs !== undefined ? { durationMs: safeDurationMs } : {}),
    };
  }
  const speed = Number((outputTokens / (safeElapsedMs / 1000)).toFixed(1));
  return {
    elapsedMs: safeElapsedMs,
    ...(safeDurationMs !== undefined ? { durationMs: safeDurationMs } : {}),
    outputTokensPerSec: Number.isFinite(speed) ? speed : undefined,
  };
}

/**
 * Tier 1 extractor: Standard ACP `session/prompt` response `result.usage`
 * (e.g. Codex `@agentclientprotocol/codex-acp` and Antigravity ACP Server).
 */
export function extractPromptResponseUsage(
  promptUsage: unknown,
  elapsedMs?: number,
  durationMs?: number
): TurnTokenUsage | null {
  const u = asRecord(promptUsage);
  if (!u) return null;

  const rawInput = toNonNegNumber(u.inputTokens);
  const rawOutput = toNonNegNumber(u.outputTokens);
  const cachedRead = toNonNegNumber(u.cachedReadTokens);
  const cachedWrite = toNonNegNumber(u.cachedWriteTokens);
  const thought = toNonNegNumber(u.thoughtTokens);
  const rawTotal = toNonNegNumber(u.totalTokens);

  if (
    rawInput === undefined &&
    rawOutput === undefined &&
    rawTotal === undefined
  ) {
    return null;
  }

  let inputTokens = rawInput;
  const outputTokens =
    rawOutput ??
    (rawTotal !== undefined && rawInput !== undefined
      ? Math.max(0, rawTotal - rawInput)
      : 0);

  // Normalize adapters (like codex-acp v2.12+) that report `inputTokens` as
  // uncached input only, while `inputTokens + cachedReadTokens + cachedWriteTokens + outputTokens === totalTokens`.
  if (
    rawInput !== undefined &&
    rawOutput !== undefined &&
    rawTotal !== undefined &&
    cachedRead !== undefined &&
    cachedRead > 0
  ) {
    const sumWithCache = rawInput + cachedRead + (cachedWrite ?? 0) + rawOutput;
    const sumWithoutCache = rawInput + rawOutput;
    if (
      Math.abs(sumWithCache - rawTotal) <= 2 &&
      Math.abs(sumWithoutCache - rawTotal) > 2
    ) {
      inputTokens = rawInput + cachedRead + (cachedWrite ?? 0);
    }
  }

  const finalInput =
    inputTokens ??
    (rawTotal !== undefined ? Math.max(0, rawTotal - outputTokens) : 0);

  if (finalInput <= 0 && outputTokens <= 0) {
    return null;
  }

  const totalTokens = rawTotal ?? finalInput + outputTokens;

  return {
    inputTokens: finalInput,
    outputTokens,
    ...(cachedRead !== undefined && cachedRead > 0
      ? { cachedReadTokens: cachedRead }
      : {}),
    ...(cachedWrite !== undefined && cachedWrite > 0
      ? { cachedWriteTokens: cachedWrite }
      : {}),
    ...(thought !== undefined && thought > 0 ? { thoughtTokens: thought } : {}),
    totalTokens,
    source: "acp_prompt_usage",
    ...computeSpeed(outputTokens, elapsedMs, durationMs),
  };
}

/**
 * Tier 2 extractor: ACP `session/update` (`usage_update`) extended `_meta.usage`
 * (e.g. WorkBuddy `@tencent-ai/codebuddy-code` sending OpenAI-style token stats).
 */
export function extractUsageUpdateMetaUsage(
  usageUpdateMeta: unknown,
  elapsedMs?: number,
  durationMs?: number
): TurnTokenUsage | null {
  const meta = asRecord(usageUpdateMeta);
  if (!meta) return null;
  const u = asRecord(meta.usage) ?? meta;

  const promptDetails = asRecord(u.prompt_tokens_details);
  const completionDetails = asRecord(u.completion_tokens_details);

  const rawInput =
    toNonNegNumber(u.prompt_tokens) ??
    toNonNegNumber(u.input_tokens) ??
    toNonNegNumber(u.promptTokens) ??
    toNonNegNumber(u.inputTokens);

  const rawOutput =
    toNonNegNumber(u.completion_tokens) ??
    toNonNegNumber(u.output_tokens) ??
    toNonNegNumber(u.completionTokens) ??
    toNonNegNumber(u.outputTokens);

  const rawTotal =
    toNonNegNumber(u.total_tokens) ?? toNonNegNumber(u.totalTokens);

  const cachedRead =
    toNonNegNumber(u.prompt_cache_hit_tokens) ??
    toNonNegNumber(promptDetails?.cached_tokens) ??
    toNonNegNumber(u.cached_read_tokens) ??
    toNonNegNumber(u.cachedReadTokens);

  const cachedWrite =
    toNonNegNumber(u.cache_creation_input_tokens) ??
    toNonNegNumber(u.cached_write_tokens) ??
    toNonNegNumber(u.cachedWriteTokens);

  const thought =
    toNonNegNumber(u.completion_thinking_tokens) ??
    toNonNegNumber(completionDetails?.reasoning_tokens) ??
    toNonNegNumber(u.thought_tokens) ??
    toNonNegNumber(u.thoughtTokens);

  if (
    rawInput === undefined &&
    rawOutput === undefined &&
    rawTotal === undefined
  ) {
    return null;
  }

  const outputTokens =
    rawOutput ??
    (rawTotal !== undefined && rawInput !== undefined
      ? Math.max(0, rawTotal - rawInput)
      : 0);
  const inputTokens =
    rawInput ??
    (rawTotal !== undefined ? Math.max(0, rawTotal - outputTokens) : 0);

  if (inputTokens <= 0 && outputTokens <= 0) {
    return null;
  }

  const totalTokens = rawTotal ?? inputTokens + outputTokens;

  return {
    inputTokens,
    outputTokens,
    ...(cachedRead !== undefined && cachedRead > 0
      ? { cachedReadTokens: cachedRead }
      : {}),
    ...(cachedWrite !== undefined && cachedWrite > 0
      ? { cachedWriteTokens: cachedWrite }
      : {}),
    ...(thought !== undefined && thought > 0 ? { thoughtTokens: thought } : {}),
    totalTokens,
    source: "acp_usage_update_meta",
    ...computeSpeed(outputTokens, elapsedMs, durationMs),
  };
}

/**
 * Unified 3-tier turn token usage resolver (backend handles Tier 1 & Tier 2;
 * Tier 3 `tiktoken` fallback runs in renderer when this returns null).
 *
 * Priority:
 *   1. ACP `session/prompt` response `result.usage` (`acp_prompt_usage`)
 *   2. ACP `session/update` (`usage_update`) `_meta.usage` (`acp_usage_update_meta`)
 *   3. Returns `null` so renderer falls back to local `js-tiktoken` (`tiktoken`)
 */
export function extractTurnTokenUsage(params: {
  promptUsage?: unknown;
  usageUpdateMeta?: unknown;
  elapsedMs?: number;
  durationMs?: number;
}): TurnTokenUsage | null {
  const tier1 = extractPromptResponseUsage(
    params.promptUsage,
    params.elapsedMs,
    params.durationMs
  );
  if (tier1) return tier1;

  const tier2 = extractUsageUpdateMetaUsage(
    params.usageUpdateMeta,
    params.elapsedMs,
    params.durationMs
  );
  if (tier2) return tier2;

  return null;
}

/**
 * Safely parse a persisted `turnUsage` object from `message.metadata`.
 */
export function parseStoredTurnTokenUsage(value: unknown): TurnTokenUsage | null {
  const parsed = TurnTokenUsageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
