import { VoiceInputButton } from "../components/VoiceInputButton";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useAtom } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  AtSign,
  Blocks,
  Bug,
  ChevronDown,
  FileSearch,
  FolderPlus,
  Send,
  SquareCode,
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
import { useTr } from "../lib/i18n";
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
  const { t, i18n } = useTranslation();
  const tr = useTr();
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

  const insertTeamMention = () => {
    setPickerOpen(null);
    const separator = prompt && !/\s$/.test(prompt) ? " " : "";
    const next = prompt.endsWith("@") ? prompt : `${prompt}${separator}@`;
    setPrompt(next);
    requestAnimationFrame(() => {
      const input = textareaRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(next.length, next.length);
      homeAutocomplete.syncTriggerFromInput(next, next.length);
    });
  };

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
      setError(
        tr(
          "当前没有已就绪的 Agent，请先前往 Agents 页面完成安装与登录。",
          "No ready agent available. Please install and sign in on the Agents page first."
        )
      );
      return;
    }

    // Team Mode (mode === "workflow"): unified TeamKernel collaboration channel
    // Supports @WorkflowName, @ReadyAgent(s), @team, Fan-out, Chain, Review & Mission!
    // Single Agent mode stays 100% pure single-agent conversation without team routing.
    if (mode === "workflow") {
      if (!trimmed) {
        setError(
          tr(
            "请描述需要团队协作完成的任务或输入 @ 选择团队工作流 / 智能体。",
            "Describe the task for the team, or type @ to select a team workflow or agent."
          )
        );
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
            tr(
              "请在输入框中输入 @ 选择团队工作流、@team 或已就绪的智能体，或直接描述分工。",
              "Type @ to select a team workflow, @team, or a ready agent, or describe how to split the work."
            )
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
        trimmed || refsToSend.map((a) => tr(`[附件: ${a.name}]`, `[Attachment: ${a.name}]`)).join(" ");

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
      title: tr("实现功能", "Implement Feature"),
      desc: tr("从需求出发，构建完整功能", "Build a complete feature from requirements"),
      prompt: tr("实现一个新功能：", "Implement a new feature: "),
      Icon: SquareCode,
    },
    {
      title: tr("代码审查", "Code Review"),
      desc: tr("发现潜在问题，提升代码质量", "Spot issues and improve code quality"),
      prompt: tr(
        "审查当前仓库代码改动，发现问题并提供改进建议：",
        "Review recent changes in this repository, identify issues, and suggest improvements: "
      ),
      Icon: FileSearch,
    },
    {
      title: tr("修复问题", "Fix a Bug"),
      desc: tr("定位错误根因，快速完成修复", "Find the root cause and fix it fast"),
      prompt: tr("定位并修复以下问题：", "Investigate and fix the following issue: "),
      Icon: Bug,
    },
    {
      title: tr("技术方案", "Tech Spec"),
      desc: tr("梳理实现思路，制定技术方案", "Design an architecture and implementation plan"),
      prompt: tr(
        "针对以下需求，提供可执行的技术方案与实现思路：",
        "Propose an actionable technical design and implementation plan for: "
      ),
      Icon: Blocks,
    },
  ];

  return (
    <div className="ct-home h-full overflow-y-auto bg-[#F7F7F8]">
      <div className="ct-home-content min-h-full w-full max-w-[964px] mx-auto px-5 sm:px-8 py-10 flex flex-col items-center justify-center">
        <div className="ct-home-heading flex flex-col items-center text-center">
          <BrandLogo size={60} className="text-[#141518]" />
          <h1 className="text-[clamp(30px,3vw,36px)] font-bold tracking-[-0.02em] leading-[1.2] text-[#141518] mt-3">
            {t("home.heading")}
          </h1>
          <p className="text-[clamp(14px,1.2vw,17px)] leading-[1.55] text-[#5A5A62] mt-2">
            {tr(
              "选择一个本地仓库与 Agent 或团队，描述一次需求即可开始。",
              "Choose a local repository and an Agent or Team, describe your task once, and get started."
            )}
          </p>
        </div>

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

        <div className="ct-composer relative w-full mt-7 rounded-[14px] bg-white border border-[#DEDEE2] shadow-[0_2px_8px_#18181B0A] focus-within:border-[#808087] focus-within:shadow-[0_0_0_1px_#808087] transition-[border-color,box-shadow]">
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
              rows={3}
              placeholder={
                mode === "workflow"
                  ? tr(
                      "描述团队协作需求，输入 @ 选择团队工作流、已就绪智能体或项目文件...",
                      "Describe your team task, or type @ to pick a team workflow, ready agent, or project file..."
                    )
                  : tr(
                      "描述你的需求，输入 / 调用命令或 @ 引用项目文件...",
                      "Describe your task, type / for commands, or @ to reference project files..."
                    )
              }
              className={`relative z-[1] block w-full min-h-[108px] max-h-[244px] [field-sizing:content] resize-none px-6 pt-4 pb-2 text-[15px] leading-[1.65] placeholder:text-[#66666E] focus:outline-none rounded-t-[14px] bg-transparent ${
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
                  className={`inline-flex items-center gap-1.5 h-[34px] px-3 rounded-[8px] text-[13.5px] font-medium bg-[#F1F1F3] hover:bg-[#E9E9EC] transition ${
                    activeProject ? "text-[#141518]" : "text-[#66666E]"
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
                  <ChevronDown size={13.5} className="text-[#66666E]" />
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
                          <span className="text-[11.5px] text-[#66666E] truncate w-full">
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
              <div className="ct-segmented h-[34px]">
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

              {mode === "single" ? (
                <div ref={targetPickerRef} className="ct-home-agent-picker relative">
                  <button
                    type="button"
                    aria-expanded={pickerOpen === "target"}
                    onClick={() =>
                      setPickerOpen(pickerOpen === "target" ? null : "target")
                    }
                    className="inline-flex items-center gap-1.5 h-[34px] px-3 rounded-[8px] text-[13.5px] font-medium bg-[#F1F1F3] text-[#141518] hover:bg-[#E9E9EC] transition"
                  >
                    {activeAgent ? (
                      <>
                        <AgentLogo
                          agentId={activeAgent.id}
                          name={activeAgent.name}
                          size={20}
                        />
                        <span className="max-w-40 truncate">{activeAgent.name}</span>
                      </>
                    ) : (
                      <span className="text-[#66666E]">
                        {tr("暂无就绪 Agent", "No ready agent")}
                      </span>
                    )}
                    <ChevronDown size={14} className="text-[#66666E]" />
                  </button>

                  {pickerOpen === "target" && (
                    <div className="absolute left-0 bottom-full mb-2 w-[256px] bg-white border border-slate-900/[0.08] rounded-[14px] shadow-xl py-1.5 z-30 max-h-72 overflow-y-auto">
                      {readyAgents.length === 0 ? (
                        <div className="px-3.5 py-3 text-center space-y-2">
                          <p className="text-[12.5px] text-[#66666E]">
                            {tr("暂无已就绪的 Agent", "No ready agents available")}
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setPickerOpen(null);
                              navigate("/agents");
                            }}
                            className="w-full py-1.5 px-2.5 rounded-lg text-[12.5px] font-medium text-[#27272A] bg-[#F1F1F3] hover:bg-[#E9E9EC] transition"
                          >
                            {tr("前往 Agents 安装或登录 →", "Go to Agents to install or sign in →")}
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
                            className={`w-full px-3 py-2 text-left text-[13px] flex items-center justify-between hover:bg-[#F5F5F6] ${
                              a.id === activeAgent?.id ? "bg-[#EEEEF0]" : ""
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <AgentLogo agentId={a.id} name={a.name} size={19} />
                              <span className="truncate font-semibold text-[#141518]">
                                {a.name}
                              </span>
                              <span className="text-[12px] text-[#66666E] truncate">
                                {a.vendor}
                              </span>
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={insertTeamMention}
                  className="inline-flex items-center gap-1.5 h-[34px] px-3 rounded-[8px] text-[13.5px] font-medium bg-[#F1F1F3] text-[#3F3F46] hover:bg-[#E9E9EC] transition"
                >
                  <AtSign size={15} aria-hidden="true" />
                  {tr("选择成员", "Pick members")}
                </button>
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
                    ? tr(
                        "已开启最高权限：启动对话后自动开启完全权限并放行文件写入与命令执行",
                        "Full Access enabled: automatically grants full permissions for file edits and command execution"
                      )
                    : tr(
                        "默认审批：按所选 Agent 的默认权限策略运行，可在对话内随时切换该 Agent 的专属审批档位",
                        "Default approval: uses the selected agent's default permission policy; you can switch approval levels anytime in chat"
                      )
                }
                className={`inline-flex items-center gap-1.5 h-[34px] px-2.5 rounded-[8px] text-[13.5px] font-medium transition ${
                  permissionMode === "full_access"
                    ? "bg-[#FFF1F2] text-[#E11D48] ring-1 ring-inset ring-[#FECDD3] hover:bg-[#FFE4E6]"
                    : "bg-[#F1F1F3] text-[#52525B] hover:bg-[#E9E9EC] hover:text-[#141518]"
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
                    className="ct-sidebar-icon"
                  />
                )}
                <span>
                  {permissionMode === "full_access"
                    ? tr("最高权限", "Full Access")
                    : tr("默认审批", "Default Approval")}
                </span>
              </button>
            </div>

            {/* Right Circular Paper-Plane Send Button */}
            <div className="flex items-center gap-2 shrink-0">
            <VoiceInputButton scopeId="new-chat" value={prompt} onChange={setPrompt} textareaRef={textareaRef} language={i18n.language} disabled={submitting} />
            <button
              type="button"
              disabled={submitting}
              aria-label={t("home.send")}
              title={t("home.send")}
              onClick={() => void handleSubmit()}
              className="w-[34px] h-[34px] rounded-full bg-[#141518] text-white hover:bg-[#27272A] active:scale-[0.97] disabled:opacity-35 inline-flex items-center justify-center shrink-0 transition"
            >
              <Send size={15.5} strokeWidth={2} className="-ml-0.5 mt-0.5" />
            </button>
            </div>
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

        <div className="w-full mt-5 grid grid-cols-2 lg:grid-cols-4 gap-3">
          {starterCards.map((card) => (
            <button
              key={card.title}
              type="button"
              onClick={() => {
                setPrompt(card.prompt);
                textareaRef.current?.focus();
              }}
              className="min-w-0 min-h-[68px] text-left px-3.5 py-3 rounded-[11px] border border-[#E4E4E7] bg-white hover:border-[#CBCBD0] hover:bg-[#FCFCFD] transition-colors flex flex-col gap-1.5"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <card.Icon size={23} strokeWidth={1.8} className="shrink-0 text-[#272727]" aria-hidden="true" />
                <div className="text-[15px] font-bold text-[#181818] truncate">
                  {card.title}
                </div>
              </div>
              <p className="text-[13px] leading-[1.5] text-[#5B5B5B] line-clamp-2">
                {card.desc}
              </p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
