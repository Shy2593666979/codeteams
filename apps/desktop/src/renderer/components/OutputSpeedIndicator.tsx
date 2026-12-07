import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { parseStoredTurnTokenUsage, type TurnTokenUsage } from "@codeteams/shared";
import { outputSpeedByConversationAtom } from "../store/atoms";
import { calculateOutputSpeed, getOutputWindow } from "../lib/output-speed";
import { countOutputWindow, resolveTurnTokenUsageWithFallback, type TokenCount } from "../lib/token-counter";
import { useTr } from "../lib/i18n";

interface TurnInput {
  messageId: string;
  metadata?: Record<string, unknown> | null;
  promptText: string;
  responseText: string;
}

interface SpeedReading {
  speed: number;
  source: TokenCount["source"] | TurnTokenUsage["source"];
}

interface LiveReading extends SpeedReading {
  streamKey: string;
  generationAt: number;
}

interface TurnReading {
  previousMessageId?: string;
  lastLive: SpeedReading | null;
}

const FINISHED_DISPLAY_MS = 3_000;

export function OutputSpeedIndicator({
  conversationId,
  running,
  latestTurn,
}: {
  conversationId: string;
  running: boolean;
  latestTurn?: TurnInput | null;
}) {
  const tr = useTr();
  const sample = useAtomValue(outputSpeedByConversationAtom)[conversationId];
  const sampleRef = useRef(sample);
  sampleRef.current = sample;
  const latestMessageIdRef = useRef(latestTurn?.messageId);
  latestMessageIdRef.current = latestTurn?.messageId;
  const activeTurn = useRef<TurnReading | null>(null);
  const [live, setLive] = useState<LiveReading | null>(null);
  const [finished, setFinished] = useState<TurnReading | null>(null);
  const [estimated, setEstimated] = useState<{ messageId: string; usage: TurnTokenUsage } | null>(null);
  const hasSample = Boolean(sample);

  useEffect(() => {
    if (running) {
      activeTurn.current = { previousMessageId: latestMessageIdRef.current, lastLive: null };
      setFinished(null);
      setEstimated(null);
      return;
    }
    if (activeTurn.current) {
      setFinished(activeTurn.current);
      activeTurn.current = null;
    }
  }, [running]);

  useEffect(() => {
    if (!finished || running) return;
    const timer = window.setTimeout(() => setFinished(null), FINISHED_DISPLAY_MS);
    return () => window.clearTimeout(timer);
  }, [finished, running]);

  useEffect(() => {
    if (!running || !hasSample) {
      setLive(null);
      return;
    }
    let cancelled = false;
    let counting = false;
    const refresh = async () => {
      if (counting) return;
      const current = sampleRef.current;
      const windowSample = getOutputWindow(current, performance.now());
      if (!current || !windowSample) {
        setLive(null);
        return;
      }

      counting = true;
      try {
        const count = await countOutputWindow(windowSample);
        const latest = sampleRef.current;
        if (cancelled || !latest || latest.paused ||
          latest.streamKey !== current.streamKey || latest.generationAt !== current.generationAt) return;
        const reading = {
          streamKey: current.streamKey,
          generationAt: current.generationAt,
          speed: calculateOutputSpeed(windowSample, count.tokens, count.prefixTokens),
          source: count.source,
        };
        setLive(reading);
        if (reading.speed > 0 && activeTurn.current) activeTurn.current.lastLive = reading;
      } finally {
        counting = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 350);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [hasSample, running]);

  // Use only a reply that arrived during this run. A stop or failure may have no new reply.
  const finishedReply = !running && finished && latestTurn?.messageId !== finished.previousMessageId
    ? latestTurn
    : null;
  const messageId = finishedReply?.messageId;
  const metadata = finishedReply?.metadata;
  const promptText = finishedReply?.promptText;
  const responseText = finishedReply?.responseText;
  const storedUsage = useMemo(() => parseStoredTurnTokenUsage(metadata?.turnUsage), [metadata]);

  useEffect(() => {
    if (storedUsage || !messageId || !responseText) return;
    let cancelled = false;
    void resolveTurnTokenUsageWithFallback({ metadata, promptText, responseText }).then(usage => {
      if (!cancelled && usage) setEstimated({ messageId, usage });
    });
    return () => { cancelled = true; };
  }, [storedUsage, messageId, metadata, promptText, responseText]);

  if (!running && !finished) return null;

  const liveReading = sample && live &&
    live.streamKey === sample.streamKey && live.generationAt === sample.generationAt &&
    getOutputWindow(sample, performance.now()) ? live : null;
  const finalUsage = storedUsage ?? (estimated?.messageId === messageId ? estimated?.usage : null);
  const finalSpeed = finalUsage?.outputTokensPerSec;
  const reportedReading = finalUsage && typeof finalSpeed === "number" && Number.isFinite(finalSpeed) && finalSpeed > 0
    ? { speed: finalSpeed, source: finalUsage.source }
    : null;
  const reading = running ? liveReading : reportedReading ?? finished?.lastLive;
  const label = `${(reading?.speed ?? 0).toFixed(1)} Tokens/s`;

  return (
    <span
      className="ct-output-speed inline-flex items-center gap-1.5 text-[13px] text-[#52525b] tabular-nums whitespace-nowrap select-none"
      aria-label={tr(`输出速度：${label}`, `Output speed: ${label}`)}
      data-phase={running ? liveReading ? "streaming" : "waiting" : "finished"}
      data-source={reading?.source}
      title={running ? reading ? tr("实时输出速度", "Live output speed") : tr("等待文本输出", "Waiting for text output") : tr("本轮输出速度", "Turn output speed")}
    >
      {running && <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse shrink-0" />}
      {label}
    </span>
  );
}
