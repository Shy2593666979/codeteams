import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useAtom } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  ChevronDown,
  FolderPlus,
  Send,
} from "lucide-react";
import {
  BUILTIN_AGENT_PRESETS,
  type AgentWithStatus,
  type ChatAttachment,
  type Conversation,
  type ConversationSessionState,
  type ExecutionPreview,
  type Project,
  type RouteDecision,
  type TeamRunSnapshot,
  type WorkflowRecord,
} from "@codeteams/shared";
import { getBridge, rpc } from "../lib/bridge";
import {
  readCachedAgentSessionState,
  writeCachedAgentSessionState,
} from "../lib/startup-cache";
import {
  ComposerAutocompletePopover,
  MentionHighlightBackdrop,
  WorkspaceRefChipList,
  extractMatchedMentions,
  useComposerAutocomplete,
  useMentionBackdropHover,
  workspaceEntryToAttachment,
} from "../components/ComposerAutocomplete";
import {
  acpPermissionModeAtom,
  pendingChatTurnsAtom,
  selectedAgentIdAtom,
  selectedModeAtom,
  selectedProjectIdAtom,
  selectedWorkflowIdAtom,
} from "../store/atoms";
import { AgentLogo } from "../components/AgentLogo";
import { BrandLogo } from "../components/BrandLogo";
import { TeamPreviewCard } from "../components/TeamPreviewCard";
import {
  duoFolder,
  duoShieldCheck,
  duoZap,
  KubaiIcon,
  layeredBlocks,
  layeredBug,
  layeredCode,
  layeredSearch,
} from "../components/kubai";

const PRESET_ORDER = new Map(
  BUILTIN_AGENT_PRESETS.map((p, idx) => [p.id, idx])
);

function isAgentReady(agent: AgentWithStatus): boolean {
  return (
    (agent.status.installState === "installed" || Boolean(agent.custom)) &&
    agent.verification === "verified" &&
    !agent.status.lastError &&
    agent.status.authState !== "auth_required"
  );
}

export const HomePage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const projectPickerRef = useRef<HTMLDivElement>(null);
  const targetPickerRef = useRef<HTMLDivElement>(null);

  const [selectedProjectId, setSelectedProjectId] = useAtom(selectedProjectIdAtom);
  const [mode, setMode] = useAtom(selectedModeAtom);
  const [selectedAgentId, setSelectedAgentId] = useAtom(selectedAgentIdAtom);
  const [selectedWorkflowId, setSelectedWorkflowId] = useAtom(selectedWorkflowIdAtom);
  const [permissionMode, setPermissionMode] = useAtom(acpPermissionModeAtom);
  const [, setPendingChatTurns] = useAtom(pendingChatTurnsAtom);

  const [prompt, setPrompt] = useState("");
  const [workspaceRefs, setWorkspaceRefs] = useState<ChatAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pendingPreview, setPendingPreview] = useState<ExecutionPreview | null>(
    null
  );
  const [textareaScrollTop, setTextareaScrollTop] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState<"project" | "target" | null>(null);

  const { data: projects = [] } = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: () => rpc("projects.list", { includeArchived: false }),
  });

  const { data: agents = [] } = useQuery<AgentWithStatus[]>({
    queryKey: ["agents"],
    queryFn: () => rpc("agents.list"),
  });

  const { data: workflows = [] } = useQuery<WorkflowRecord[]>({
    queryKey: ["workflows", selectedProjectId],
    queryFn: () =>
      rpc(
        "workflows.list",
        selectedProjectId ? { projectId: selectedProjectId } : {}
      ),
  });

  useEffect(() => {
    if (!selectedProjectId && projects.length > 0) {
      setSelectedProjectId(projects[0]!.id);
    }
  }, [projects, selectedProjectId, setSelectedProjectId]);

  useEffect(() => {
    if (mode === "workflow" && !selectedWorkflowId && workflows.length > 0) {
      setSelectedWorkflowId(workflows[0]!.id);
    }
  }, [mode, selectedWorkflowId, workflows, setSelectedWorkflowId]);

  // Auto-close open popovers whenever the user clicks anywhere outside or presses Escape
  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      const activeContainer =
        pickerOpen === "project"
          ? projectPickerRef.current
          : targetPickerRef.current;
      if (target && activeContainer?.contains(target)) {
        return;
      }
      setPickerOpen(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPickerOpen(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pickerOpen]);

  const readyAgents = useMemo(
    () =>
      agents.filter(isAgentReady).sort((a, b) => {
        const oa = PRESET_ORDER.get(a.id) ?? 999;
        const ob = PRESET_ORDER.get(b.id) ?? 999;
        if (oa !== ob) return oa - ob;
        return a.name.localeCompare(b.name);
      }),
    [agents]
  );

  useEffect(() => {
    if (
      readyAgents.length > 0 &&
      !readyAgents.some((a) => a.id === selectedAgentId)
    ) {
      setSelectedAgentId(readyAgents[0]!.id);
    }
  }, [readyAgents, selectedAgentId, setSelectedAgentId]);

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const activeAgent =
    readyAgents.find((a) => a.id === selectedAgentId) ?? readyAgents[0] ?? null;

  // Clear workspace file references when switching to another project directory
  useEffect(() => {
    setWorkspaceRefs([]);
  }, [activeProject?.id]);

  // Load (or auto-discover once) ACP slash commands for the active Agent
  const {
    data: activeAgentDefaults = null,
    isFetching: loadingAgentDefaults,
    refetch: refetchAgentDefaults,
  } = useQuery<ConversationSessionState | null>({
    queryKey: ["agent-session-defaults", activeAgent?.id],
    queryFn: () =>
      activeAgent
        ? rpc("agents.getSessionDefaults", {
            agentId: activeAgent.id,
            autoFetch: true,
            ...(activeProject?.canonicalPath
              ? { cwd: activeProject.canonicalPath }
              : {}),
          })
        : Promise.resolve(null),
    enabled: mode === "single" && Boolean(activeAgent?.id),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!activeAgent?.id || !activeAgentDefaults) return;
    if (
      activeAgentDefaults.configOptions.length > 0 ||
      activeAgentDefaults.modes ||
      (activeAgentDefaults.availableCommands &&
        activeAgentDefaults.availableCommands.length > 0)
    ) {
      writeCachedAgentSessionState(activeAgent.id, {
        configOptions: activeAgentDefaults.configOptions,
        modes: activeAgentDefaults.modes,
        ...(activeAgentDefaults.availableCommands &&
        activeAgentDefaults.availableCommands.length > 0
          ? { availableCommands: activeAgentDefaults.availableCommands }
          : {}),
      });
    }
  }, [activeAgent?.id, activeAgentDefaults]);

  const homeSlashCommands = useMemo(() => {
    if (mode !== "single" || !activeAgent) return [];
    const fromCore = activeAgentDefaults?.availableCommands;
    if (fromCore && fromCore.length > 0) return fromCore;
    return readCachedAgentSessionState(activeAgent.id)?.availableCommands ?? [];
  }, [mode, activeAgent, activeAgentDefaults?.availableCommands]);

  const homeMatchedMentions = useMemo(
    () =>
      mode === "workflow"
        ? extractMatchedMentions(prompt, readyAgents, workflows)
        : [],
    [mode, prompt, readyAgents, workflows]
  );

  const homeHighlightTokens = useMemo(
    () => new Set(homeMatchedMentions.map((m) => m.rawToken.toLowerCase())),
    [homeMatchedMentions]
  );

  const homeMentionHover = useMentionBackdropHover(homeHighlightTokens.size > 0);

  const homeAutocomplete = useComposerAutocomplete({
    text: prompt,
    setText: setPrompt,
    textareaRef,
    projectId: activeProject?.id ?? null,
    commands: homeSlashCommands,
    loadingCommands: loadingAgentDefaults && homeSlashCommands.length === 0,
    enableSlash: mode === "single" && Boolean(activeAgent),
    enableMention: mode === "workflow" || Boolean(activeProject),
    teamMode: mode === "workflow",
    readyAgents,
    workflows,
    onSelectWorkflow: (wf) => {
      setSelectedWorkflowId(wf.id);
    },
    onTriggerSlashEmpty: () => {
      if (activeAgent?.id) {
        void refetchAgentDefaults();
      }
    },
    onSelectWorkspaceEntry: (entry) => {
      const nextAtt = workspaceEntryToAttachment(entry);
      setWorkspaceRefs((prev) => {
        if (prev.some((a) => a.id === nextAtt.id)) return prev;
        if (prev.length >= 10) return prev;
        return [...prev, nextAtt];
      });
    },
  });

  const handleOpenFolder = async () => {
    setError(null);
    try {
      const dir = await getBridge().selectProjectDirectory();
      if (!dir) return;
      const opened = await rpc<"projects.open", Project>("projects.open", {
        path: dir,
      });
      setSelectedProjectId(opened.id);
      setPickerOpen(null);
      // Update shared projects cache immediately so both HomePage and the left Sidebar reflect it on the same frame
      queryClient.setQueryData<Project[]>(["projects"], (prev = []) => [
        opened,
        ...prev.filter((p) => p.id !== opened.id),
      ]);
      await queryClient.invalidateQueries({
        queryKey: ["projects"],
        refetchType: "all",
      });
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmit = async (confirmedPreview?: ExecutionPreview) => {
    setError(null);
    const trimmed = prompt.trim();
    if (!trimmed && workspaceRefs.length === 0) {
      textareaRef.current?.focus();
      return;
    }
    if (!activeProject) {
      setError(t("home.needProjectWarning"));
      return;
    }

    if (mode === "single" && !activeAgent) {
      setError("当前没有已就绪的 Agent，请先前往 Agents 页面完成安装与登录。");
      return;
    }

    // Team Mode (mode === "workflow"): unified TeamKernel collaboration channel
    // Supports @WorkflowName, @ReadyAgent(s), @team, Fan-out, Chain, Review & Mission!
    // Single Agent mode stays 100% pure single-agent conversation without team routing.
    if (mode === "workflow") {
      if (!trimmed) {
        setError("请描述需要团队协作完成的任务或输入 @ 选择团队工作流 / 智能体。");
        return;
      }
      const mentionedWorkflowId = homeMatchedMentions.find(
        (m) => m.kind === "workflow"
      )?.workflowId;
      try {
        const decision = await rpc<"team.route", RouteDecision>("team.route", {
          projectId: activeProject.id,
          input: trimmed,
          teamMode: true,
          ...(mentionedWorkflowId ? { workflowId: mentionedWorkflowId } : {}),
        });

        if (decision.mode === "blocked") {
          setError(decision.reason);
          return;
        }

        if (decision.mode !== "team_runtime" && !mentionedWorkflowId) {
          setError(
            "请在输入框中输入 @ 选择团队工作流、@team 或已就绪的智能体，或直接描述分工。"
          );
          return;
        }

        const previewToUse = confirmedPreview ?? decision.preview;
        if (!confirmedPreview && previewToUse?.requiresConfirmation) {
          setPendingPreview(previewToUse);
          return;
        }

        setSubmitting(true);
        setPendingPreview(null);
        const conv = await rpc<"conversations.create", Conversation>(
          "conversations.create",
          {
            projectId: activeProject.id,
            title: trimmed.replace(/\s+/g, " ").slice(0, 60),
            mode: "workflow",
            ...(mentionedWorkflowId ? { workflowId: mentionedWorkflowId } : {}),
          }
        );

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const firstMentionedAgentId =
          homeMatchedMentions.find((m) => m.kind === "agent")?.agentId ??
          readyAgents[0]?.id ??
          "codex";

        // Seed conversation & sidebar caches synchronously so ChatRunPage renders the user's message at 0ms
        queryClient.setQueryData(["conversation", conv.id], {
          conversation: conv,
          messages: [
            {
              id: `optimistic-user-${conv.id}-${nowMs}`,
              conversationId: conv.id,
              sessionId: null,
              nodeRunId: null,
              agentId: null,
              role: "user",
              seq: 1,
              kind: "text",
              content: trimmed,
              metadata: null,
              createdAt: nowIso,
            },
          ],
          sessions: [],
          runs: [],
          pendingPermissions: [],
          activeTurn: null,
        });
        queryClient.setQueryData<Conversation[]>(["conversations"], (prev = []) => [
          conv,
          ...prev.filter((c) => c.id !== conv.id),
        ]);
        setPendingChatTurns((prev) => ({
          ...prev,
          [conv.id]: {
            agentId: firstMentionedAgentId,
            startedAt: nowMs,
            optimisticPrompt: trimmed,
          },
        }));
        setPrompt("");
        setWorkspaceRefs([]);
        navigate(`/chat/${conv.id}`);

        // Launch TeamKernel asynchronously so navigation is instant and streaming begins immediately
        void rpc<"team.start", TeamRunSnapshot>("team.start", {
          projectId: activeProject.id,
          conversationId: conv.id,
          input: trimmed,
          teamMode: true,
          ...(mentionedWorkflowId ? { workflowId: mentionedWorkflowId } : {}),
          ...(previewToUse ? { preview: previewToUse } : {}),
          permissionMode,
          idempotencyKey: `team-start-${conv.id}`,
        })
          .then((startedSnap) => {
            queryClient.setQueryData<TeamRunSnapshot[]>(
              ["team-runs", conv.id],
              (prev = []) =>
                prev.some((r) => r.id === startedSnap.id)
                  ? prev.map((r) => (r.id === startedSnap.id ? startedSnap : r))
                  : [startedSnap, ...prev]
            );
          })
          .catch(() => {})
          .finally(() => {
            setPendingChatTurns((prev) => {
              if (!(conv.id in prev)) return prev;
              const copy = { ...prev };
              delete copy[conv.id];
              return copy;
            });
            void queryClient.invalidateQueries({
              queryKey: ["conversation", conv.id],
            });
            void queryClient.invalidateQueries({
              queryKey: ["team-runs", conv.id],
            });
            void queryClient.invalidateQueries({ queryKey: ["conversations"] });
          });
        return;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setSubmitting(false);
        return;
      }
    }

    // Pure Single Agent Mode: always talks directly to the single selected Agent
    setPendingPreview(null);
    setSubmitting(true);
    const refsToSend = [...workspaceRefs];
    const titleSeed =
      trimmed || refsToSend.map((r) => r.name).join(", ");
    try {
      const conv = await rpc<"conversations.create", Conversation>(
        "conversations.create",
        {
          projectId: activeProject.id,
          title: titleSeed.replace(/\s+/g, " ").slice(0, 60),
          mode: "single",
          agentId: activeAgent!.id,
        }
      );

      const nowIso = new Date().toISOString();
      const leadAgentId = activeAgent!.id;

      const initialActiveTurn =
        mode === "single"
          ? { agentId: leadAgentId, state: "running" as const, startedAt: nowIso }
          : null;

      const displayPrompt =
        trimmed || refsToSend.map((a) => `[附件: ${a.name}]`).join(" ");

      // Seed caches synchronously so ChatRunPage opens INSTANTLY with zero loading flash
      queryClient.setQueryData(["conversation", conv.id], {
        conversation: {
          ...conv,
          activeTurn: initialActiveTurn,
        },
        messages: [
          {
            id: `optimistic-user-${conv.id}`,
            conversationId: conv.id,
            sessionId: null,
            role: "user",
            seq: 1,
            kind: "text",
            content: displayPrompt,
            metadata:
              refsToSend.length > 0
                ? {
                    attachments: refsToSend.map((a) => ({
                      id: a.id,
                      name: a.name,
                      mimeType: a.mimeType,
                      size: a.size,
                      kind: a.kind,
                      ...(a.path ? { path: a.path } : {}),
                    })),
                    ...(trimmed ? {} : { attachmentOnly: true }),
                  }
                : null,
            createdAt: nowIso,
          },
        ],
        sessions: [],
        runs: [],
        pendingPermissions: [],
        activeTurn: initialActiveTurn,
      });
      queryClient.setQueryData<Conversation[]>(["conversations"], (prev = []) => [
        { ...conv, activeTurn: initialActiveTurn },
        ...prev.filter((c) => c.id !== conv.id),
      ]);

      setPendingChatTurns((prev) => ({
        ...prev,
        [conv.id]: {
          agentId: leadAgentId,
          startedAt: Date.now(),
          optimisticPrompt: displayPrompt,
        },
      }));

      setWorkspaceRefs([]);
      navigate(`/chat/${conv.id}`);

      const idempotencyKey = `send-${conv.id}-${Date.now()}`;
      void rpc("conversations.send", {
        conversationId: conv.id,
        content: trimmed,
        ...(refsToSend.length > 0 ? { attachments: refsToSend } : {}),
        idempotencyKey,
        mode: "single",
        permissionMode,
        async: true,
        agentId: activeAgent!.id,
      })
        .catch(() => {
          // Clear optimistic turn state if submit itself failed
          queryClient.setQueryData<Record<string, unknown> | undefined>(
            ["conversation", conv.id],
            (prev) => (prev ? { ...prev, activeTurn: null } : prev)
          );
        })
        .finally(() => {
          setPendingChatTurns((prev) => {
            if (!(conv.id in prev)) return prev;
            const copy = { ...prev };
            delete copy[conv.id];
            return copy;
          });
          void queryClient.invalidateQueries({
            queryKey: ["conversation", conv.id],
          });
          void queryClient.invalidateQueries({ queryKey: ["conversations"] });
        });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  const starterCards = [
    {
      title: "实现功能",
      desc: "从需求出发，构建完整功能",
      prompt: "实现一个新功能：",
      icon: layeredCode,
      color: "#3B82F6",
    },
    {
      title: "代码审查",
      desc: "发现潜在问题，提升代码质量",
      prompt: "审查当前仓库代码改动，发现问题并提供改进建议：",
      icon: layeredSearch,
      color: "#10B981",
    },
    {
      title: "修复问题",
      desc: "定位错误根因，快速完成修复",
      prompt: "定位并修复以下问题：",
      icon: layeredBug,
      color: "#F43F5E",
    },
    {
      title: "技术方案",
      desc: "梳理实现思路，制定技术方案",
      prompt: "针对以下需求，提供可执行的技术方案与实现思路：",
      icon: layeredBlocks,
      color: "#8B5CF6",
    },
  ];

  return (
    <div className="ct-home h-full overflow-y-auto bg-[#F8F9FC]">
      <div className="ct-home-content min-h-full w-full max-w-[clamp(860px,82%,1140px)] mx-auto px-8 py-10 flex flex-col items-center justify-center">
        {/* Centered Transparent Brand Logo + Heading */}
        <div className="ct-home-heading flex flex-col items-center text-center">
          <BrandLogo size={52} className="text-[#141518]" />
          <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-[1.2] text-[#141518] mt-3.5">
            {t("home.heading")}
          </h1>
          <p className="text-[14.5px] text-[#64748B] mt-2">
            选择一个本地仓库与 Agent 或团队，描述一次需求即可开始。
          </p>
        </div>

        {/* Ready Agent Medallion + Pill Wing Strip */}
        {readyAgents.length > 0 && (
          <div className="mt-7 flex flex-wrap items-center justify-center gap-x-10 gap-y-3">
            {readyAgents.map((a) => {
              const isSelected =
                mode === "single"
                  ? activeAgent?.id === a.id
                  : prompt.toLowerCase().includes(`@${a.name.toLowerCase()}`) ||
                    prompt.toLowerCase().includes(`@${a.id.toLowerCase()}`);
              return (
                <button
                  key={a.id}
                  type="button"
                  title={
                    mode === "workflow"
                      ? `点击在输入框中插入 @${a.name}`
                      : `切换到 ${a.name}`
                  }
                  onClick={() => {
                    if (mode === "single") {
                      setSelectedAgentId(a.id);
                    } else {
                      const token = `@${a.name} `;
                      setPrompt((prev) =>
                        prev.length === 0 || /\s$/.test(prev)
                          ? `${prev}${token}`
                          : `${prev} ${token}`
                      );
                    }
                    textareaRef.current?.focus();
                  }}
                  className="group relative inline-flex items-center cursor-pointer active:scale-[0.98] transition-transform"
                >
                  <span
                    className={`relative z-[1] w-[42px] h-[42px] rounded-full bg-white inline-flex items-center justify-center shrink-0 transition ${
                      isSelected
                        ? "border border-[#141518]/25 shadow-[0_3px_10px_rgba(15,23,42,0.10)] ring-2 ring-[#141518]/[0.06]"
                        : "border border-slate-900/[0.08] shadow-[0_2px_8px_rgba(15,23,42,0.06)] group-hover:border-slate-900/[0.16] group-hover:shadow-[0_3px_10px_rgba(15,23,42,0.09)]"
                    }`}
                  >
                    <AgentLogo agentId={a.id} name={a.name} size={22} />
                  </span>
                  <span
                    className={`-ml-4 h-[33px] pl-6 pr-4 rounded-r-full inline-flex items-center text-[13.5px] tracking-[-0.01em] transition ${
                      isSelected
                        ? "bg-white border border-l-0 border-[#141518]/18 text-[#141518] font-semibold shadow-[0_2px_8px_rgba(15,23,42,0.05)]"
                        : "bg-[#F2F3F7] border border-l-0 border-slate-900/[0.06] text-[#3F3F46] font-medium group-hover:bg-white group-hover:text-[#141518] group-hover:border-slate-900/[0.12]"
                    }`}
                  >
                    {a.name}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {pendingPreview && (
          <div className="w-full mt-5">
            <TeamPreviewCard
              preview={pendingPreview}
              submitting={submitting}
              onConfirm={() => void handleSubmit(pendingPreview)}
              onCancel={() => setPendingPreview(null)}
            />
          </div>
        )}

        {/* Elevated Hero Composer Card */}
        <div className="ct-composer relative w-full mt-7 rounded-[20px] bg-white border border-[#BFD6FE] shadow-[0_2px_10px_rgba(37,99,235,0.05),0_12px_32px_rgba(15,23,42,0.04)] focus-within:border-[#3B82F6] focus-within:shadow-[0_0_0_3px_rgba(59,130,246,0.12),0_12px_32px_rgba(15,23,42,0.05)] transition">
          <ComposerAutocompletePopover
            open={homeAutocomplete.open}
            trigger={homeAutocomplete.trigger}
            query={homeAutocomplete.query}
            agentName={activeAgent?.name}
            teamMode={mode === "workflow"}
            activeIndex={homeAutocomplete.activeIndex}
            onHoverIndex={homeAutocomplete.setActiveIndex}
            commandItems={homeAutocomplete.commandItems}
            fileItems={homeAutocomplete.fileItems}
            mentionOptions={homeAutocomplete.mentionOptions}
            loadingCommands={homeAutocomplete.loadingCommands}
            loadingFiles={homeAutocomplete.loadingFiles}
            onSelect={homeAutocomplete.selectItem}
          />
          <WorkspaceRefChipList
            refs={workspaceRefs}
            compact
            onRemove={(id) =>
              setWorkspaceRefs((prev) => prev.filter((item) => item.id !== id))
            }
          />
          <div className="relative">
            {homeHighlightTokens.size > 0 && (
              <MentionHighlightBackdrop
                backdropRef={homeMentionHover.backdropRef}
                text={prompt}
                scrollTop={textareaScrollTop}
                highlightTokens={homeHighlightTokens}
                hoveredIndex={homeMentionHover.hoveredMentionIdx}
                className="px-6 pt-4 pb-2 text-[15px] leading-[1.65] text-[#141518]"
              />
            )}
            <textarea
              ref={textareaRef}
              aria-label={t("home.inputPlaceholder")}
              name="task"
              value={prompt}
              onScroll={(e) => {
                setTextareaScrollTop(e.currentTarget.scrollTop);
                homeMentionHover.resetHover();
              }}
              onMouseMove={homeMentionHover.handleTextareaMouseMove}
              onMouseLeave={homeMentionHover.handleTextareaMouseLeave}
              onChange={(e) => {
                const nextVal = e.target.value;
                setPrompt(nextVal);
                homeAutocomplete.syncTriggerFromInput(
                  nextVal,
                  e.target.selectionStart ?? nextVal.length
                );
              }}
              onClick={(e) => {
                homeAutocomplete.syncTriggerFromInput(
                  e.currentTarget.value,
                  e.currentTarget.selectionStart ?? e.currentTarget.value.length
                );
              }}
              onBlur={() => {
                homeAutocomplete.close();
              }}
              onKeyDown={(e) => {
                if (homeAutocomplete.handleKeyDown(e)) {
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              rows={4}
              placeholder={
                mode === "workflow"
                  ? "描述团队协作需求，输入 @ 选择团队工作流、已就绪智能体或项目文件..."
                  : "描述你的需求，输入 / 调用命令或 @ 引用项目文件..."
              }
              className={`relative z-[1] w-full min-h-[116px] resize-none px-6 pt-4 pb-2 text-[15px] leading-[1.65] placeholder:text-[#64748B] focus:outline-none rounded-t-[20px] bg-transparent ${
                homeMentionHover.hoveredMentionIdx !== null ? "cursor-pointer" : ""
              } ${
                homeHighlightTokens.size > 0
                  ? "text-transparent caret-[#141518] selection:bg-[#3B82F6]/20 selection:text-transparent"
                  : "text-[#141518]"
              }`}
            />
          </div>

          {/* Composer Footer Controls */}
          <div className="px-4 pb-4 pt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {/* Project Picker Pill */}
              <div ref={projectPickerRef} className="relative">
                <button
                  type="button"
                  data-kubai-trigger
                  onClick={() =>
                    setPickerOpen(pickerOpen === "project" ? null : "project")
                  }
                  className={`inline-flex items-center gap-1.5 h-[36px] px-3 rounded-[10px] text-[13px] font-medium bg-[#F3F4F8] hover:bg-[#EAECEF] transition ${
                    activeProject ? "text-[#141518]" : "text-[#64748B]"
                  }`}
                >
                  <KubaiIcon
                    icon={duoFolder}
                    size={16.5}
                    trigger="parent"
                    className="ct-sidebar-icon shrink-0"
                  />
                  <span className="max-w-32 truncate">
                    {activeProject ? activeProject.name : t("home.selectProject")}
                  </span>
                  <ChevronDown size={13.5} className="text-[#64748B]" />
                </button>

                {pickerOpen === "project" && (
                  <div className="absolute left-0 bottom-full mb-2 w-[204px] bg-white border border-slate-900/[0.08] rounded-[14px] shadow-xl py-1.5 z-30">
                    <div className="max-h-56 overflow-y-auto">
                      {projects.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          title={`${p.name}\n${p.canonicalPath}`}
                          onClick={() => {
                            setSelectedProjectId(p.id);
                            setPickerOpen(null);
                          }}
                          className={`w-full px-3 py-2 text-left text-[13px] flex flex-col hover:bg-[#F4F4F5] transition ${
                            p.id === selectedProjectId ? "bg-[#F3F4F6]" : ""
                          }`}
                        >
                          <span className="font-semibold text-[#141518] truncate w-full">
                            {p.name}
                          </span>
                          <span className="text-[11.5px] text-[#64748B] truncate w-full">
                            {p.canonicalPath}
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="border-t border-slate-900/[0.06] mt-1 pt-1 px-1.5">
                      <button
                        type="button"
                        onClick={() => void handleOpenFolder()}
                        className="w-full flex items-center gap-2 px-2 py-2 rounded-lg text-[13px] font-medium text-[#3F3F46] hover:bg-[#F4F4F5] hover:text-[#141518] transition"
                      >
                        <FolderPlus size={15} strokeWidth={1.8} className="shrink-0 text-[#595959]" />
                        <span className="truncate">{t("nav.openProject")}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Segmented Mode Toggle */}
              <div className="ct-segmented h-[36px]">
                <button
                  type="button"
                  data-active={mode === "single"}
                  onClick={() => {
                    setMode("single");
                    setPickerOpen(null);
                  }}
                  className="ct-segmented-item px-3 text-[13px]"
                >
                  {t("home.singleMode")}
                </button>
                <button
                  type="button"
                  data-active={mode === "workflow"}
                  onClick={() => {
                    setMode("workflow");
                    setPickerOpen(null);
                  }}
                  className="ct-segmented-item px-3 text-[13px]"
                >
                  {t("home.workflowMode")}
                </button>
              </div>

              {/* Target Picker Pill (Single Agent Mode only; Team Mode picks teams/agents via @) */}
              {mode === "single" && (
                <div ref={targetPickerRef} className="relative">
                  <button
                    type="button"
                    onClick={() =>
                      setPickerOpen(pickerOpen === "target" ? null : "target")
                    }
                    className="inline-flex items-center gap-1.5 h-[36px] px-3 rounded-[10px] text-[13px] font-medium bg-[#F3F4F8] text-[#141518] hover:bg-[#EAECEF] transition"
                  >
                    {activeAgent ? (
                      <>
                        <AgentLogo
                          agentId={activeAgent.id}
                          name={activeAgent.name}
                          size={20}
                        />
                        <span>{activeAgent.name}</span>
                      </>
                    ) : (
                      <span className="text-[#64748B]">暂无就绪 Agent</span>
                    )}
                    <ChevronDown size={14} className="text-[#64748B]" />
                  </button>

                  {pickerOpen === "target" && (
                    <div className="absolute left-0 bottom-full mb-2 w-[256px] bg-white border border-slate-900/[0.08] rounded-[14px] shadow-xl py-1.5 z-30 max-h-72 overflow-y-auto">
                      {readyAgents.length === 0 ? (
                        <div className="px-3.5 py-3 text-center space-y-2">
                          <p className="text-[12.5px] text-[#64748B]">
                            暂无已就绪的 Agent
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setPickerOpen(null);
                              navigate("/agents");
                            }}
                            className="w-full py-1.5 px-2.5 rounded-lg text-[12.5px] font-medium text-[#2563EB] bg-[#EFF6FF] hover:bg-[#DBEAFE] transition"
                          >
                            前往 Agents 安装或登录 →
                          </button>
                        </div>
                      ) : (
                        readyAgents.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            title={`${a.name} · ${a.vendor}`}
                            onClick={() => {
                              setSelectedAgentId(a.id);
                              setPickerOpen(null);
                            }}
                            className={`w-full px-3 py-2 text-left text-[13px] flex items-center justify-between hover:bg-[#F8FAFC] ${
                              a.id === activeAgent?.id ? "bg-[#E8F0FE]" : ""
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <AgentLogo agentId={a.id} name={a.name} size={19} />
                              <span className="truncate font-semibold text-[#141518]">
                                {a.name}
                              </span>
                              <span className="text-[12px] text-[#64748B] truncate">
                                {a.vendor}
                              </span>
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Permission Mode Toggle (默认审批 vs 最高权限) */}
              <button
                type="button"
                data-kubai-trigger
                onClick={() =>
                  setPermissionMode(
                    permissionMode === "full_access" ? "ask" : "full_access"
                  )
                }
                title={
                  permissionMode === "full_access"
                    ? "已开启最高权限：启动对话后自动开启完全权限并放行文件写入与命令执行"
                    : "默认审批：按所选 Agent 的默认权限策略运行，可在对话内随时切换该 Agent 的专属审批档位"
                }
                className={`inline-flex items-center gap-1.5 h-[36px] px-2.5 rounded-[10px] text-[12.5px] font-medium transition ${
                  permissionMode === "full_access"
                    ? "bg-[#FFF1F2] text-[#E11D48] ring-1 ring-inset ring-[#FECDD3] hover:bg-[#FFE4E6]"
                    : "bg-[#F3F4F8] text-[#475569] hover:bg-[#EAECEF] hover:text-[#141518]"
                }`}
              >
                {permissionMode === "full_access" ? (
                  <KubaiIcon
                    icon={duoZap}
                    size={15.5}
                    trigger="parent"
                    className="text-[#F43F5E]"
                  />
                ) : (
                  <KubaiIcon
                    icon={duoShieldCheck}
                    size={16}
                    trigger="parent"
                    className="text-[#4086FF]"
                  />
                )}
                <span>
                  {permissionMode === "full_access" ? "最高权限" : "默认审批"}
                </span>
              </button>
            </div>

            {/* Right Circular Paper-Plane Send Button */}
            <button
              type="button"
              disabled={submitting}
              aria-label={t("home.send")}
              title={t("home.send")}
              onClick={() => void handleSubmit()}
              className="w-[36px] h-[36px] rounded-full bg-[#141518] text-white hover:bg-[#27272A] active:scale-[0.97] disabled:opacity-35 shadow-[0_1px_3px_rgba(24,24,27,0.18)] inline-flex items-center justify-center shrink-0 transition"
            >
              <Send size={15.5} strokeWidth={2} className="-ml-0.5 mt-0.5" />
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="w-full mt-4 px-4 py-2.5 rounded-[12px] bg-[#FEF2F2] border border-[#FECACA] text-[13.5px] text-[#DC2626]"
          >
            {error}
          </div>
        )}

        {/* 4 Elevated Starter Cards in One Row */}
        <div className="w-full mt-6 grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {starterCards.map((card) => (
            <button
              key={card.title}
              type="button"
              data-kubai-trigger
              onClick={() => {
                setPrompt(card.prompt);
                textareaRef.current?.focus();
              }}
              className="ct-card group text-left px-4 py-3.5 rounded-[14px] hover:shadow-[0_4px_18px_rgba(15,23,42,0.07)] hover:-translate-y-[1px] transition flex flex-col gap-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-7 h-7 flex items-center justify-center shrink-0">
                  <KubaiIcon
                    icon={card.icon}
                    size={26}
                    color={card.color}
                    trigger="parent"
                  />
                </span>
                <div className="text-[14.5px] font-bold text-[#141518] group-hover:text-[#2563EB] transition truncate">
                  {card.title}
                </div>
              </div>
              <p className="text-[12.5px] leading-[1.5] text-[#64748B] line-clamp-2">
                {card.desc}
              </p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
