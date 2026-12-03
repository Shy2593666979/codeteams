import { describe, expect, test } from "bun:test";
import {
  extractTurnTokenUsage,
  parseStoredTurnTokenUsage,
} from "@codeteams/shared";
import { resolveTurnTokenUsageWithFallback } from "../../apps/desktop/src/renderer/lib/token-counter";

describe("3-tier turn token usage extraction", () => {
  test("Tier 1 (Codex): extracts promptResult.usage and normalizes uncached+cached inputTokens", () => {
    const usage = extractTurnTokenUsage({
      promptUsage: {
        totalTokens: 17417,
        inputTokens: 3716,
        cachedReadTokens: 13696,
        cachedWriteTokens: 0,
        outputTokens: 5,
        thoughtTokens: 0,
      },
      elapsedMs: 500,
    });

    expect(usage).not.toBeNull();
    expect(usage!.source).toBe("acp_prompt_usage");
    expect(usage!.inputTokens).toBe(17412); // 3716 uncached + 13696 cachedRead
    expect(usage!.outputTokens).toBe(5);
    expect(usage!.cachedReadTokens).toBe(13696);
    expect(usage!.totalTokens).toBe(17417);
    expect(usage!.outputTokensPerSec).toBe(10);
  });

  test("Tier 1 (Antigravity): extracts promptResult.usage including thoughtTokens without double-counting", () => {
    const usage = extractTurnTokenUsage({
      promptUsage: {
        inputTokens: 9417,
        outputTokens: 29,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        thoughtTokens: 27,
        totalTokens: 9446,
      },
      elapsedMs: 1000,
    });

    expect(usage).not.toBeNull();
    expect(usage!.source).toBe("acp_prompt_usage");
    expect(usage!.inputTokens).toBe(9417);
    expect(usage!.outputTokens).toBe(29);
    expect(usage!.thoughtTokens).toBe(27);
    expect(usage!.totalTokens).toBe(9446);
    expect(usage!.outputTokensPerSec).toBe(29);
  });

  test("Tier 1 takes strict priority over Tier 2 when both are provided", () => {
    const usage = extractTurnTokenUsage({
      promptUsage: {
        inputTokens: 1200,
        outputTokens: 80,
        totalTokens: 1280,
      },
      usageUpdateMeta: {
        usage: {
          prompt_tokens: 9999,
          completion_tokens: 999,
          total_tokens: 10998,
        },
      },
      elapsedMs: 2000,
    });

    expect(usage!.source).toBe("acp_prompt_usage");
    expect(usage!.inputTokens).toBe(1200);
    expect(usage!.outputTokens).toBe(80);
    expect(usage!.outputTokensPerSec).toBe(40);
  });

  test("Tier 2 (WorkBuddy): falls back to usage_update._meta.usage when promptResult.usage is absent", () => {
    const usage = extractTurnTokenUsage({
      promptUsage: undefined,
      usageUpdateMeta: {
        usage: {
          prompt_tokens: 26163,
          completion_tokens: 19,
          total_tokens: 26182,
          prompt_cache_hit_tokens: 64,
          completion_thinking_tokens: 16,
          prompt_tokens_details: { cached_tokens: 64 },
          completion_tokens_details: { reasoning_tokens: 16 },
        },
      },
      elapsedMs: 950,
    });

    expect(usage).not.toBeNull();
    expect(usage!.source).toBe("acp_usage_update_meta");
    expect(usage!.inputTokens).toBe(26163);
    expect(usage!.outputTokens).toBe(19);
    expect(usage!.cachedReadTokens).toBe(64);
    expect(usage!.thoughtTokens).toBe(16);
    expect(usage!.totalTokens).toBe(26182);
    expect(usage!.outputTokensPerSec).toBe(20);
  });

  test("Tier 3 fallback: returns null on backend and resolves via renderer fallback when neither Tier 1 nor Tier 2 exists", async () => {
    const backendUsage = extractTurnTokenUsage({
      promptUsage: undefined,
      usageUpdateMeta: undefined,
      elapsedMs: 1000,
    });
    expect(backendUsage).toBeNull();

    const resolved = await resolveTurnTokenUsageWithFallback({
      metadata: { turnElapsedMs: 1000 },
      promptText: "你好，帮我检查一下代码",
      responseText: "好的，我已经检查完毕，一切正常。",
    });

    expect(resolved).not.toBeNull();
    expect(resolved!.source).toBe("tiktoken");
    expect(resolved!.inputTokens).toBeGreaterThan(0);
    expect(resolved!.outputTokens).toBeGreaterThan(0);
    expect(resolved!.outputTokensPerSec).toBeGreaterThan(0);
  });

  test("parseStoredTurnTokenUsage preserves Tier 1 & Tier 2 metadata directly without falling back", async () => {
    const tier2 = extractTurnTokenUsage({
      usageUpdateMeta: {
        usage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550 },
      },
      elapsedMs: 1000,
    });
    const parsed = parseStoredTurnTokenUsage(tier2);
    expect(parsed).toEqual(tier2);

    const resolved = await resolveTurnTokenUsageWithFallback({
      metadata: { turnUsage: tier2 },
      promptText: "ignored",
      responseText: "ignored",
    });
    expect(resolved?.source).toBe("acp_usage_update_meta");
    expect(resolved?.inputTokens).toBe(500);
    expect(resolved?.outputTokens).toBe(50);
  });
});
