import React, { useEffect } from "react";
import { HashRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import type {
  ConversationSessionState,
  CoreEvent,
  TurnPlanEntry,
  TurnSegment,
  TurnToolDiff,
  TurnToolLocation,
} from "@codeteams/shared";
import { getBridge, rpc, subscribeCoreEvents } from "./lib/bridge";
import {
  attachStartupCachePersistence,
  hydrateStartupCache,
  writeCachedAgentSessionState,
} from "./lib/startup-cache";
import i18n, { tr, useTr } from "./lib/i18n";
import { applyThemeMode, isValidThemeMode } from "./lib/theme";
import { applyActivityStyle, isActivityStyle } from "./lib/activity-style";
import { updateOutputSpeed } from "./lib/output-speed";
import {
  activeToastNotificationAtom,
  agentLogosAtom,
  liveEventsAtom,
  liveStreamMapAtom,
  notificationsAtom,
  pendingChatTurnsAtom,
  outputSpeedByConversationAtom,
  type AppNotification,
} from "./store/atoms";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { HomePage } from "./pages/HomePage";
import { ChatRunPage } from "./pages/ChatRunPage";
import { WorkflowsListPage } from "./pages/WorkflowsListPage";
import { WorkflowEditorPage } from "./pages/WorkflowEditorPage";
import { AgentsPage } from "./pages/AgentsPage";
import { ProjectDetailPage } from "./pages/ProjectDetailPage";
import { ToolkitPage } from "./pages/ToolkitPage";
import { QuotaNotifications } from "./components/toolkit/QuotaNotifications";
import { SettingsPage } from "./pages/SettingsPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 3000,
      refetchOnWindowFocus: false,
    },
  },
});

// Synchronously seed cached projects/conversations/agents/workflows before first paint
hydrateStartupCache(queryClient);
attachStartupCachePersistence(queryClient);

const CoreBootstrap: React.FC = () => {
  const qc = useQueryClient();
  const setLogos = useSetAtom(agentLogosAtom);
  const setStreams = useSetAtom(liveStreamMapAtom);
  const setPendingTurns = useSetAtom(pendingChatTurnsAtom);
  const setLiveEvents = useSetAtom(liveEventsAtom);
  const setOutputSpeeds = useSetAtom(outputSpeedByConversationAtom);
  const setNotifications = useSetAtom(notificationsAtom);
  const setActiveToast = useSetAtom(activeToastNotificationAtom);

  useEffect(() => {
    const pushNotification = (item: AppNotification) => {
      setNotifications((prev) => {
        if (prev.some((existing) => existing.id === item.id)) return prev;
        return [item, ...prev];
      });
      setActiveToast(item);
    };

    const isViewingPath = (targetPath: string) =>
      window.location.hash === `#${targetPath}`;

    const getConversationTitle = (convId: string): string => {
      const list = qc.getQueryData<Array<{ id: string; title?: string }>>([
        "conversations",
      ]);
      const match = list?.find((c) => c.id === convId);
      return match?.title?.trim() || tr("当前对话", "Current conversation");
    };

    // Subscribe to real Toolkit execution finishes (seeding existing runs so boot stays quiet)
    const seenToolkitRunIds = new Set<string>();
    let toolkitInitialized = false;
    void getBridge()
      .toolkit.list()
      .then((snap) => {
        for (const run of snap.runs) {
          if (run.status !== "running") seenToolkitRunIds.add(run.id);
        }
        toolkitInitialized = true;
      })
      .catch(() => {
        toolkitInitialized = true;
      });

    const unsubToolkit = getBridge().toolkit.onChanged((snap) => {
      if (!toolkitInitialized) {
        for (const run of snap.runs) {
          if (run.status !== "running") seenToolkitRunIds.add(run.id);
        }
        toolkitInitialized = true;
        return;
      }
      const taskMap = new Map(snap.tasks.map((t) => [t.id, t]));
      for (const run of snap.runs) {
        if (run.status === "running" || seenToolkitRunIds.has(run.id)) continue;
        seenToolkitRunIds.add(run.id);
        const taskName = taskMap.get(run.taskId)?.name || tr("工具箱任务", "Toolkit task");
        const ok = run.status === "success" || run.status === "already";
        const failed = run.status === "failed" || run.status === "interrupted";
        if (!ok && !failed) continue;
        pushNotification({
          id: `toolkit:${run.id}`,
          category: "toolkit",
          tone: ok ? "success" : "error",
          title: ok
            ? tr(`${taskName} 执行成功`, `${taskName} succeeded`)
            : tr(`${taskName} 执行失败`, `${taskName} failed`),
          description:
            run.summary ||
            (ok
              ? tr("任务已完成。", "Task completed.")
              : tr("执行未成功，请检查配置。", "Execution failed. Please check the configuration.")),
          tag: tr("工具箱", "Toolkit"),
          ctaLabel: ok ? tr("看详情 →", "View details →") : tr("去配置 →", "Configure →"),
          targetPath: "/toolkit",
          createdAt: run.finishedAt || run.startedAt || new Date().toISOString(),
          read: false,
        });
      }
    });

    void getBridge()
      .getAgentLogos()
      .then((logos) => setLogos(logos))
      .catch(() => {});

    void rpc<"settings.getAll", Record<string, unknown>>("settings.getAll")
      .then((settings) => {
        if (settings.language === "en" || settings.language === "zh-CN") {
          void i18n.changeLanguage(settings.language);
        }
        if (isValidThemeMode(settings.theme)) {
          applyThemeMode(settings.theme);
        }
        if (isActivityStyle(settings.chatActivityStyle)) applyActivityStyle(settings.chatActivityStyle);
      })
      .catch(() => {});

    // Warm up local agent detection immediately on app launch so /agents renders instantaneously
    void qc.prefetchQuery({
      queryKey: ["agents"],
      queryFn: () => rpc("agents.detect", {}),
    });

    // Quietly pre-warm the top recent conversations after initial paint so clicking any sidebar chat is 0ms instant
    const prefetchTimer = window.setTimeout(() => {
      void rpc<
        "conversations.list",
        Array<{ id: string }>
      >("conversations.list", {})
        .then((convs) => {
          for (const c of (convs ?? []).slice(0, 5)) {
            void qc.prefetchQuery({
              queryKey: ["conversation", c.id],
              queryFn: () => rpc("conversations.get", { conversationId: c.id }),
              staleTime: 15_000,
            });
            void qc.prefetchQuery({
              queryKey: ["events", c.id],
              queryFn: () =>
                rpc("events.snapshotAfterCursor", {
                  afterSeq: 0,
                  conversationId: c.id,
                  limit: 500,
                }),
              staleTime: 15_000,
            });
          }
        })
        .catch(() => {});
    }, 250);

    type QueuedChunk = {
      kind: "text" | "thought";
      agentId: string;
      chars: string[];
    };
    const pendingQueues = new Map<string, QueuedChunk[]>();
    let rafId: number | null = null;

    const finalizeTrailingThought = (segments: TurnSegment[]) => {
      const last = segments.at(-1);
      if (last && last.type === "thought" && last.durationMs == null) {
        segments[segments.length - 1] = {
          ...last,
          durationMs: last.startedAt
            ? Math.max(0, Date.now() - last.startedAt)
            : 0,
        };
      }
    };

    const applyChunkToStream = (
      prev: Record<
        string,
        {
          agentId: string;
          text: string;
          segments: TurnSegment[];
          updatedAt: number;
        }
      >,
      key: string,
      kind: "text" | "thought",
      agentId: string,
      delta: string
    ) => {
      if (!delta) return prev;
      const cur = prev[key];
      const segments: TurnSegment[] = cur ? [...cur.segments] : [];
      if (kind === "thought") {
        const last = segments.at(-1);
        if (last && last.type === "thought") {
          segments[segments.length - 1] = {
            ...last,
            text: last.text + delta,
          };
        } else {
          segments.push({
            type: "thought",
            text: delta,
            startedAt: Date.now(),
          });
        }
        return {
          ...prev,
          [key]: {
            agentId: agentId || cur?.agentId || "agent",
            text: cur?.text ?? "",
            segments,
            updatedAt: Date.now(),
          },
        };
      }

      finalizeTrailingThought(segments);
      const last = segments.at(-1);
      if (last && last.type === "text") {
        segments[segments.length - 1] = {
          type: "text",
          text: last.text + delta,
        };
      } else {
        segments.push({ type: "text", text: delta });
      }
      return {
        ...prev,
        [key]: {
          agentId: agentId || cur?.agentId || "agent",
          text: (cur?.text ?? "") + delta,
          segments,
          updatedAt: Date.now(),
        },
      };
    };

    // Flush all buffered text/thought chars for a key immediately before structural events (tool/plan)
    const flushQueueForKey = (key: string) => {
      const queue = pendingQueues.get(key);
      if (!queue || queue.length === 0) return;
      pendingQueues.delete(key);
      setStreams((prev) => {
        let next = prev;
        for (const item of queue) {
          if (item.chars.length === 0) continue;
          next = applyChunkToStream(
            next,
            key,
            item.kind,
            item.agentId,
            item.chars.join("")
          );
        }
        return next;
      });
    };

    const pumpSmoothStreams = () => {
      rafId = null;
      if (pendingQueues.size === 0) return;

      const drained: Array<{
        key: string;
        kind: "text" | "thought";
        agentId: string;
        delta: string;
      }> = [];

      for (const [key, queue] of pendingQueues.entries()) {
        let totalRemaining = 0;
        for (const item of queue) totalRemaining += item.chars.length;
        if (totalRemaining === 0) {
          pendingQueues.delete(key);
          continue;
        }

        // Smooth adaptive pacing: gentle steady glide on small bursts, fast smooth catch-up on large chunks
        let budget =
          totalRemaining <= 16
            ? 2
            : totalRemaining <= 72
              ? Math.ceil(totalRemaining / 7)
              : Math.ceil(totalRemaining / 5);

        while (budget > 0 && queue.length > 0) {
          const head = queue[0]!;
          if (head.chars.length <= budget) {
            const delta = head.chars.join("");
            budget -= head.chars.length;
            queue.shift();
            if (delta) {
              drained.push({ key, kind: head.kind, agentId: head.agentId, delta });
            }
          } else {
            const slice = head.chars.splice(0, budget);
            budget = 0;
            drained.push({
              key,
              kind: head.kind,
              agentId: head.agentId,
              delta: slice.join(""),
            });
          }
        }

        if (queue.length === 0) {
          pendingQueues.delete(key);
        }
      }

      if (drained.length > 0) {
        setStreams((prev) => {
          let next = prev;
          for (const d of drained) {
            next = applyChunkToStream(next, d.key, d.kind, d.agentId, d.delta);
          }
          return next;
        });
      }

      if (pendingQueues.size > 0) {
        rafId = window.requestAnimationFrame(pumpSmoothStreams);
      }
    };

    const enqueueDelta = (
      key: string,
      kind: "text" | "thought",
      agentId: string,
      text: string
    ) => {
      if (!text) return;
      const chars = Array.from(text);
      let queue = pendingQueues.get(key);
      if (!queue) {
        queue = [];
        pendingQueues.set(key, queue);
      }
      const last = queue.at(-1);
      if (last && last.kind === kind && last.agentId === agentId) {
        last.chars.push(...chars);
      } else {
        queue.push({ kind, agentId, chars });
      }
      if (rafId === null) {
        rafId = window.requestAnimationFrame(pumpSmoothStreams);
      }
    };

    const unsub = subscribeCoreEvents((ev: CoreEvent) => {
      if (ev.conversationId && (["message.delta", "thought.delta", "message.completed", "chat.state", "run.state", "node.state"].includes(ev.type) || ev.type.startsWith("tool."))) {
        const receivedAt = performance.now();
        setOutputSpeeds(previous => {
          const id = ev.conversationId!;
          const sample = updateOutputSpeed(previous[id], ev, receivedAt);
          if (sample === previous[id]) return previous;
          const next = { ...previous };
          if (sample) next[id] = sample;
          else delete next[id];
          // Keep only bounded, recent streaming windows; completion discards the text.
          if (Object.keys(next).length > 100) {
            const oldest = Object.keys(next).filter(key => key !== id).sort((a, b) => next[a]!.lastChunkAt - next[b]!.lastChunkAt)[0];
            if (oldest) delete next[oldest];
          }
          return next;
        });
      }
      if (ev.type === "thought.delta" && ev.conversationId) {
        const p = ev.payload as { agentId?: string; text?: string };
        const key = `${ev.conversationId}:${ev.nodeRunId ?? "chat"}`;
        if (p.text) {
          enqueueDelta(key, "thought", p.agentId ?? "agent", p.text);
        }
        return;
      }

      if (ev.type === "message.delta" && ev.conversationId) {
        const p = ev.payload as { agentId?: string; text?: string };
        const key = `${ev.conversationId}:${ev.nodeRunId ?? "chat"}`;
        if (p.text) {
          enqueueDelta(key, "text", p.agentId ?? "agent", p.text);
        }
        return;
      }

      // Backward-compatible live streaming if Core process was started before message.delta upgrade
      if (ev.type === "agent.message.chunk" && ev.conversationId) {
        const p = ev.payload as {
          agentId?: string;
          teamAttemptId?: string;
          teamTaskId?: string;
          text?: string;
        };
        const streamKey = `${ev.conversationId}:${p.teamTaskId ?? p.teamAttemptId ?? "team"}`;
        if (p.text && !(p.teamTaskId?.startsWith("leader-plan-"))) {
          enqueueDelta(streamKey, "text", p.agentId ?? "agent", p.text);
        }
        return;
      }

      // Only record structured lifecycle/tool/plan events in liveEventsAtom (never spam with raw token deltas)
      setLiveEvents((prev) => [...prev.slice(-199), ev]);

      if (
        (ev.type === "tool.started" ||
          ev.type === "tool.updated" ||
          ev.type === "tool.completed") &&
        ev.conversationId
      ) {
        const p = ev.payload as {
          agentId?: string;
          toolCallId?: string;
          title?: string | null;
          kind?: string | null;
          status?: string | null;
          locations?: TurnToolLocation[];
          rawInputPreview?: string | null;
          rawOutputPreview?: string | null;
          contentPreview?: string | null;
          diffs?: TurnToolDiff[];
        };
        const key = `${ev.conversationId}:${ev.nodeRunId ?? "chat"}`;
        flushQueueForKey(key);
        const toolCallId = p.toolCallId || ev.eventId;
        const fallbackStatus =
          ev.type === "tool.completed"
            ? "completed"
            : ev.type === "tool.started"
              ? "in_progress"
              : "in_progress";

        setStreams((prev) => {
          const cur = prev[key];
          const segments: TurnSegment[] = cur ? [...cur.segments] : [];
          finalizeTrailingThought(segments);
          const idx = segments.findIndex(
            (s) => s.type === "tool" && s.toolCallId === toolCallId
          );
          if (idx !== -1) {
            const existing = segments[idx] as Extract<
              TurnSegment,
              { type: "tool" }
            >;
            segments[idx] = {
              ...existing,
              title: p.title || existing.title,
              kind: p.kind || existing.kind,
              status: p.status || (ev.type === "tool.completed" ? "completed" : existing.status),
              locations:
                p.locations && p.locations.length > 0
                  ? p.locations
                  : existing.locations,
              rawInputPreview: p.rawInputPreview ?? existing.rawInputPreview,
              rawOutputPreview: p.rawOutputPreview ?? existing.rawOutputPreview,
              contentPreview: p.contentPreview ?? existing.contentPreview,
              diffs:
                p.diffs && p.diffs.length > 0 ? p.diffs : existing.diffs,
            };
          } else {
            segments.push({
              type: "tool",
              toolCallId,
              agentId: p.agentId ?? cur?.agentId ?? "agent",
              title: p.title || tr("执行工具操作", "Run tool"),
              kind: p.kind || "other",
              status: p.status || fallbackStatus,
              locations: p.locations ?? [],
              rawInputPreview: p.rawInputPreview ?? null,
              rawOutputPreview: p.rawOutputPreview ?? null,
              contentPreview: p.contentPreview ?? null,
              ...(p.diffs && p.diffs.length > 0 ? { diffs: p.diffs } : {}),
            });
          }
          return {
            ...prev,
            [key]: {
              agentId: p.agentId ?? cur?.agentId ?? "agent",
              text: cur?.text ?? "",
              segments,
              updatedAt: Date.now(),
            },
          };
        });
        return;
      }

      if (ev.type === "plan.updated" && ev.conversationId) {
        const p = ev.payload as {
          agentId?: string;
          entries?: TurnPlanEntry[];
        };
        if (Array.isArray(p?.entries)) {
          const key = `${ev.conversationId}:${ev.nodeRunId ?? "chat"}`;
          flushQueueForKey(key);
          setStreams((prev) => {
            const cur = prev[key];
            const segments: TurnSegment[] = cur ? [...cur.segments] : [];
            finalizeTrailingThought(segments);
            const idx = segments.findIndex((s) => s.type === "plan");
            const nextPlan: TurnSegment = {
              type: "plan",
              agentId: p.agentId ?? cur?.agentId ?? "agent",
              entries: p.entries!,
            };
            if (idx !== -1) {
              segments[idx] = nextPlan;
            } else {
              segments.push(nextPlan);
            }
            return {
              ...prev,
              [key]: {
                agentId: p.agentId ?? cur?.agentId ?? "agent",
                text: cur?.text ?? "",
                segments,
                updatedAt: Date.now(),
              },
            };
          });
        }
        return;
      }

      if (ev.type === "message.completed" && ev.conversationId) {
        const incoming = ev.payload as
          | {
              id?: string;
              role?: string;
              content?: string;
              seq?: number;
            }
          | undefined;
        if (incoming?.id && incoming?.role) {
          qc.setQueryData<
            | {
                messages?: Array<{
                  id: string;
                  role: string;
                  content: string;
                  seq?: number;
                }>;
                [key: string]: unknown;
              }
            | undefined
          >(["conversation", ev.conversationId], (prev) => {
            if (!prev || !Array.isArray(prev.messages)) return prev;
            const list = [...prev.messages];
            const exactIdx = list.findIndex((m) => m.id === incoming.id);
            if (exactIdx !== -1) {
              list[exactIdx] = incoming as (typeof list)[number];
              return { ...prev, messages: list };
            }
            if (incoming.role === "user") {
              // Replace the earliest pending optimistic user message in-place with the persisted one
              const optIdx = list.findIndex(
                (m) => m.role === "user" && m.id.startsWith("optimistic-user-")
              );
              if (optIdx !== -1) {
                list[optIdx] = incoming as (typeof list)[number];
                return { ...prev, messages: list };
              }
            }
            list.push(incoming as (typeof list)[number]);
            return { ...prev, messages: list };
          });
        }
        if (incoming?.role === "assistant" || ev.nodeRunId) {
          const key = `${ev.conversationId}:${ev.nodeRunId ?? "chat"}`;
          pendingQueues.delete(key);
          setStreams((prev) => {
            if (!(key in prev)) return prev;
            const copy = { ...prev };
            delete copy[key];
            return copy;
          });
        }
        void qc.invalidateQueries({
          queryKey: ["conversation", ev.conversationId],
        });
        void qc.invalidateQueries({ queryKey: ["conversations"] });
        return;
      }

      if (ev.type === "permission.resolved" && ev.conversationId) {
        const p = ev.payload as { requestId?: string; decision?: string };
        if (p?.requestId && p.decision === "auto_approved") {
          const key = `${ev.conversationId}:${ev.nodeRunId ?? "chat"}`;
          setStreams((prev) => {
            const cur = prev[key];
            if (!cur) return prev;
            const idx = cur.segments.findIndex(
              (s) => s.type === "tool" && s.toolCallId === p.requestId
            );
            if (idx === -1) return prev;
            const nextSegments = [...cur.segments];
            const existing = nextSegments[idx] as Extract<
              TurnSegment,
              { type: "tool" }
            >;
            nextSegments[idx] = { ...existing, autoApproved: true };
            return {
              ...prev,
              [key]: { ...cur, segments: nextSegments, updatedAt: Date.now() },
            };
          });
        }
      }

      if (ev.type === "conversation.updated" && ev.conversationId) {
        const payload = ev.payload as
          | { title?: string; sessionState?: unknown }
          | undefined;
        const convId = ev.conversationId;
        if (payload?.title) {
          const title = payload.title;
          qc.setQueryData<Record<string, unknown> | undefined>(
            ["conversation", convId],
            (prev) => {
              if (!prev) return prev;
              const prevConv = prev.conversation as
                | Record<string, unknown>
                | undefined;
              return prevConv
                ? { ...prev, conversation: { ...prevConv, title } }
                : prev;
            }
          );
          qc.setQueryData<Array<Record<string, unknown>> | undefined>(
            ["conversations"],
            (prev) =>
              prev?.map((c) => (c.id === convId ? { ...c, title } : c))
          );
          if (ev.projectId) {
            void qc.invalidateQueries({
              queryKey: ["project-conversations", ev.projectId],
            });
          }
        }
        if (payload?.sessionState !== undefined) {
          qc.setQueryData<Record<string, unknown> | undefined>(
            ["conversation", convId],
            (prev) =>
              prev ? { ...prev, sessionState: payload.sessionState } : prev
          );
        }
        return;
      }

      if (ev.type.startsWith("team.") && ev.conversationId) {
        const convId = ev.conversationId;
        const p = (ev.payload ?? {}) as { attemptId?: string; taskId?: string };
        if (
          (ev.type === "team.attempt.ended" && ev.nodeRunId) ||
          ev.type === "team.task.succeeded" ||
          ev.type === "team.task.failed"
        ) {
          const targetId = ev.nodeRunId ?? p.attemptId ?? p.taskId;
          setStreams((prev) => {
            let changed = false;
            const copy = { ...prev };
            if (targetId) {
              const key = `${convId}:${targetId}`;
              if (key in copy) {
                delete copy[key];
                pendingQueues.delete(key);
                changed = true;
              }
            } else if (ev.type === "team.task.succeeded" || ev.type === "team.task.failed") {
              // Legacy Core without attemptId on task completion: refresh conversation transcript and drop finished task stream
              for (const k of Object.keys(copy)) {
                if (k.startsWith(`${convId}:att-`) || k.startsWith(`${convId}:task-`)) {
                  delete copy[k];
                  pendingQueues.delete(k);
                  changed = true;
                }
              }
            }
            return changed ? copy : prev;
          });
          if (ev.type === "team.task.succeeded") {
            void qc.invalidateQueries({ queryKey: ["conversation", convId] });
          }
        } else if (
          ev.type === "team.run.cancelled" ||
          ev.type === "team.run.failed" ||
          ev.type === "team.run.completed"
        ) {
          setStreams((prev) => {
            let changed = false;
            const copy = { ...prev };
            for (const k of Object.keys(copy)) {
              if (k.startsWith(`${convId}:`) && k !== `${convId}:chat`) {
                delete copy[k];
                pendingQueues.delete(k);
                changed = true;
              }
            }
            return changed ? copy : prev;
          });
        }
        void qc.invalidateQueries({ queryKey: ["team-runs", convId] });
        if (ev.type === "team.run.completed" || ev.type === "team.run.failed" || ev.type === "team.run.cancelled") {
          void qc.invalidateQueries({ queryKey: ["conversation", convId] });
          void qc.invalidateQueries({ queryKey: ["conversations"] });
        }
        return;
      }

      if (ev.type === "chat.state" && ev.conversationId) {
        const p = ev.payload as {
          agentId?: string;
          state?: string;
          startedAt?: string;
        };
        const convId = ev.conversationId;
        const isTerminal =
          p?.state === "completed" ||
          p?.state === "failed" ||
          p?.state === "cancelled";

        const nextActiveTurn =
          p?.state === "running" || p?.state === "waiting_permission"
            ? {
                agentId: p.agentId ?? "agent",
                state: p.state,
                startedAt: p.startedAt ?? ev.timestamp,
              }
            : null;

        // Optimistically sync activeTurn in React Query cache for instant, flicker-free UI transitions
        qc.setQueryData<Record<string, unknown> | undefined>(
          ["conversation", convId],
          (prev) => {
            if (!prev) return prev;
            const prevConv = prev.conversation as
              | Record<string, unknown>
              | undefined;
            return {
              ...prev,
              activeTurn: nextActiveTurn,
              ...(prevConv
                ? { conversation: { ...prevConv, activeTurn: nextActiveTurn } }
                : {}),
            };
          }
        );

        setPendingTurns((prev) => {
          if (!(convId in prev)) return prev;
          const copy = { ...prev };
          delete copy[convId];
          return copy;
        });

        if (isTerminal) {
          const chatKey = `${convId}:chat`;
          pendingQueues.delete(chatKey);
          setStreams((prev) => {
            if (!(chatKey in prev)) return prev;
            const copy = { ...prev };
            delete copy[chatKey];
            return copy;
          });

          const targetPath = `/chat/${convId}`;
          if (
            (p?.state === "completed" || p?.state === "failed") &&
            !isViewingPath(targetPath)
          ) {
            const ok = p.state === "completed";
            const convTitle = getConversationTitle(convId);
            pushNotification({
              id: `chat:${ev.seq}:${convId}:${p.state}`,
              category: "agent",
              tone: ok ? "success" : "error",
              title: ok
                ? tr("对话任务已完成", "Conversation completed")
                : tr("对话执行失败", "Conversation failed"),
              description: ok
                ? tr(`「${convTitle}」已生成回复，点击查看结果。`, `"${convTitle}" finished. Click to view the result.`)
                : tr(`「${convTitle}」执行异常中断，请前往查看。`, `"${convTitle}" ended with an error. Click to inspect.`),
              tag: "Agent",
              ctaLabel: tr("打开对话 →", "Open chat →"),
              targetPath,
              createdAt: ev.timestamp || new Date().toISOString(),
              read: false,
            });
          }
        }

        void qc.invalidateQueries({ queryKey: ["conversation", convId] });
        void qc.invalidateQueries({ queryKey: ["conversations"] });
        return;
      }

      if (
        ev.type === "run.state" ||
        ev.type === "node.state" ||
        ev.type === "permission.requested" ||
        ev.type === "permission.resolved" ||
        ev.type === "context.handoff.saved"
      ) {
        if (ev.type === "permission.requested" && ev.conversationId) {
          const p = ev.payload as { toolTitle?: string; title?: string; agentId?: string } | undefined;
          const targetPath = `/chat/${ev.conversationId}`;
          if (!isViewingPath(targetPath)) {
            const convTitle = getConversationTitle(ev.conversationId);
            const detail = p?.toolTitle || p?.title || tr("敏感操作", "Sensitive action");
            pushNotification({
              id: `perm:${ev.seq}:${ev.conversationId}`,
              category: "agent",
              tone: "warn",
              title: tr("Agent 正在等待你的权限审批", "Agent is waiting for your approval"),
              description: tr(`「${convTitle}」请求执行：${detail}`, `"${convTitle}" requested permission: ${detail}`),
              tag: tr("权限审批", "Approval"),
              ctaLabel: tr("去审批 →", "Review →"),
              targetPath,
              createdAt: ev.timestamp || new Date().toISOString(),
              read: false,
            });
          }
        }
        if (ev.type === "run.state" && ev.conversationId) {
          const p = ev.payload as { state?: string } | undefined;
          if (
            p?.state === "completed" ||
            p?.state === "failed" ||
            p?.state === "cancelled" ||
            p?.state === "interrupted" ||
            p?.state === "paused"
          ) {
            const prefix = `${ev.conversationId}:`;
            for (const qk of Array.from(pendingQueues.keys())) {
              if (qk.startsWith(prefix)) pendingQueues.delete(qk);
            }
            setStreams((prev) => {
              const keys = Object.keys(prev).filter((k) => k.startsWith(prefix));
              if (keys.length === 0) return prev;
              const copy = { ...prev };
              for (const k of keys) delete copy[k];
              return copy;
            });

            const targetPath = `/chat/${ev.conversationId}`;
            if (
              (p.state === "completed" || p.state === "failed") &&
              !isViewingPath(targetPath)
            ) {
              const ok = p.state === "completed";
              const convTitle = getConversationTitle(ev.conversationId);
              pushNotification({
                id: `run:${ev.seq}:${ev.conversationId}:${p.state}`,
                category: "agent",
                tone: ok ? "success" : "error",
                title: ok
                  ? tr("团队协作任务已完成", "Team task completed")
                  : tr("团队协作执行失败", "Team task failed"),
                description: ok
                  ? tr(`「${convTitle}」所有阶段已执行完毕。`, `"${convTitle}" completed all stages.`)
                  : tr(`「${convTitle}」有阶段执行失败，请前往查看。`, `"${convTitle}" had a failed stage. Click to inspect.`),
                tag: tr("团队协作", "Team"),
                ctaLabel: tr("看结果 →", "View result →"),
                targetPath,
                createdAt: ev.timestamp || new Date().toISOString(),
                read: false,
              });
            }
          }
        }
        if (ev.runId) {
          void qc.invalidateQueries({ queryKey: ["run", ev.runId] });
        }
        if (ev.conversationId) {
          void qc.invalidateQueries({
            queryKey: ["conversation", ev.conversationId],
          });
        }
        void qc.invalidateQueries({ queryKey: ["conversations"] });
        return;
      }

      if (ev.type === "agent.connection") {
        const p = ev.payload as
          | {
              agentId?: string;
              state?: string;
              sessionState?: ConversationSessionState | null;
            }
          | undefined;
        if (
          p?.state === "session_defaults_updated" &&
          p.agentId &&
          p.sessionState
        ) {
          qc.setQueryData(["agent-session-defaults", p.agentId], p.sessionState);
          writeCachedAgentSessionState(p.agentId, {
            configOptions: p.sessionState.configOptions,
            modes: p.sessionState.modes,
            ...(p.sessionState.availableCommands &&
            p.sessionState.availableCommands.length > 0
              ? { availableCommands: p.sessionState.availableCommands }
              : {}),
          });
          return;
        }
        void qc.invalidateQueries({ queryKey: ["agents"] });
      }
    });

    return () => {
      window.clearTimeout(prefetchTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      pendingQueues.clear();
      unsub();
      unsubToolkit();
    };
  }, [qc, setLogos, setStreams, setPendingTurns, setLiveEvents, setNotifications, setActiveToast, setOutputSpeeds]);

  return null;
};

const ShellLayout: React.FC = () => {
  const tr = useTr();
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    return getBridge().onNavigate((targetPath) => {
      navigate(targetPath);
    });
  }, [navigate]);

  // Chat page renders its own unified single-row header integrated with the window titlebar
  const isChatPage = pathname.startsWith("/chat/");

  return (
    <div className="ct-shell h-screen w-screen flex overflow-hidden bg-white">
      <CoreBootstrap />
      <a className="ct-skip-link" href="#main-content">
        {tr("跳转到主要内容", "Skip to main content")}
      </a>
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        <QuotaNotifications />
        {!isChatPage && <TopBar />}
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 min-w-0 min-h-0 overflow-hidden"
        >
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/chat/:id" element={<ChatRunPage />} />
            <Route path="/workflows" element={<WorkflowsListPage />} />
            <Route path="/workflows/new" element={<WorkflowEditorPage />} />
            <Route path="/workflows/:id" element={<WorkflowEditorPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/toolkit" element={<ToolkitPage />} />
            <Route path="/projects/:id" element={<ProjectDetailPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </main>
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <ShellLayout />
      </HashRouter>
    </QueryClientProvider>
  );
};
