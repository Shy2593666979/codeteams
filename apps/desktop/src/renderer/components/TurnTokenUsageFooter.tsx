import React, { useEffect, useId, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { parseStoredTurnTokenUsage, type TurnTokenUsage } from "@codeteams/shared";
import { resolveTurnTokenUsageWithFallback } from "../lib/token-counter";
import { useTr } from "../lib/i18n";

export function formatCompactTokenCount(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return n.toLocaleString();
}

export function formatTurnDuration(ms: number): string {
  const safeMs = Math.max(0, ms);
  if (safeMs < 1000) {
    return `${Math.max(0.1, safeMs / 1000).toFixed(1)}s`;
  }
  const totalSec = safeMs / 1000;
  if (totalSec < 60) {
    return `${totalSec.toFixed(1)}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export interface TurnTokenUsageFooterProps {
  messageId: string;
  metadata?: Record<string, unknown> | null;
  promptText?: string;
  responseText: string;
  fallbackDurationMs?: number;
}

export const TurnTokenUsageFooter: React.FC<TurnTokenUsageFooterProps> = ({
  messageId,
  metadata,
  promptText,
  responseText,
  fallbackDurationMs,
}) => {
  const tr = useTr();
  const storedUsage = parseStoredTurnTokenUsage(metadata?.turnUsage);
  const [fallbackUsage, setFallbackUsage] = useState<TurnTokenUsage | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const usageTooltipId = useId();

  useEffect(() => {
    if (storedUsage) {
      setFallbackUsage(null);
      return;
    }
    let cancelled = false;
    void resolveTurnTokenUsageWithFallback({
      metadata,
      promptText,
      responseText,
    }).then((resolved) => {
      if (!cancelled) setFallbackUsage(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [messageId, storedUsage, metadata, promptText, responseText]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    const text = responseText ?? "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
  };

  const usage = storedUsage ?? fallbackUsage;
  const totalTokens = usage
    ? usage.totalTokens ?? usage.inputTokens + usage.outputTokens
    : 0;
  const hasTokens = Boolean(usage && totalTokens > 0);

  const resolvedDurationMs =
    usage?.durationMs ??
    usage?.elapsedMs ??
    (typeof fallbackDurationMs === "number" &&
    Number.isFinite(fallbackDurationMs) &&
    fallbackDurationMs > 0
      ? fallbackDurationMs
      : undefined);

  const duration = resolvedDurationMs === undefined
    ? null
    : formatTurnDuration(resolvedDurationMs).replace(/(\d)([ms])/g, "$1 $2");
  const hasText = Boolean(responseText?.trim());
  if (!hasText && !hasTokens && !resolvedDurationMs) {
    return null;
  }

  return (
    <div
      className="ct-turn-footer"
      data-usage-source={usage?.source}
    >
      {hasText && (
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={copied ? tr("已复制", "Copied") : tr("复制", "Copy")}
          title={copied ? tr("已复制", "Copied") : tr("复制回复", "Copy reply")}
          className="ct-turn-footer-btn"
        >
          {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
        </button>
      )}

      {hasTokens && usage && (
        <div className="ct-turn-footer-token" tabIndex={0} aria-describedby={usageTooltipId}>
          <span className="ct-turn-footer-item">
            {formatCompactTokenCount(totalTokens)} Tokens
          </span>

          <div id={usageTooltipId} role="tooltip" className="ct-turn-footer-popover">
            <span>
              {tr("输入", "Input")} {usage.inputTokens.toLocaleString()} / {tr("输出", "Output")}{" "}
              {usage.outputTokens.toLocaleString()}
            </span>
            {usage.cachedReadTokens !== undefined && usage.cachedReadTokens > 0 && (
              <span className="ct-turn-footer-popover-sub">
                {" · "}{tr("缓存", "Cached")} {usage.cachedReadTokens.toLocaleString()}
              </span>
            )}
            {usage.thoughtTokens !== undefined && usage.thoughtTokens > 0 && (
              <span className="ct-turn-footer-popover-sub">
                {" · "}{tr("推理", "Reasoning")} {usage.thoughtTokens.toLocaleString()}
              </span>
            )}
          </div>
        </div>
      )}

      {duration !== null && (
        <span className="ct-turn-footer-item ct-turn-footer-duration" aria-label={tr(`耗时 ${duration}`, `Duration ${duration}`)}>
          {duration}
        </span>
      )}
    </div>
  );
};
