import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useSetAtom } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  Check,
  GitBranch,
  Layers,
  ListOrdered,
  MessageSquare,
  Plus,
  RotateCcw,
  Shield,
  Trash2,
  Users,
} from "lucide-react";
import type {
  AgentWithStatus,
  TeamCollaborationMode,
  TeamCompletionRules,
  TeamExecutionPolicy,
  TeamLeadConfig,
  TeamMemberConfig,
  TeamMemberPermission,
  TeamMemberRole,
  TeamStepInputKind,
  WorkflowEdge,
  WorkflowRecord,
  WorkflowStep,
} from "@codeteams/shared";
import { rpc } from "../lib/bridge";
import { selectedModeAtom, selectedWorkflowIdAtom } from "../store/atoms";
import { AgentLogo } from "../components/AgentLogo";
import { AppSelect, type AppSelectOption } from "../components/AppSelect";
import { TeamFlowCanvas } from "../components/TeamFlowCanvas";
import "./workflow-editor.css";
import {
  buildDailyDevTeamPreset,
  getRoleLabel,
  isAgentReady,
  pickStarterAgents,
  STEP_INPUT_OPTIONS,
  TEAM_PERMISSION_OPTIONS,
  TEAM_ROLE_OPTIONS,
} from "../lib/team-presets";

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export const WorkflowEditorPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === "new";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setSelectedMode = useSetAtom(selectedModeAtom);
  const setSelectedWorkflowId = useSetAtom(selectedWorkflowIdAtom);

  const { data: agents = [] } = useQuery<AgentWithStatus[]>({
    queryKey: ["agents"],
    queryFn: () => rpc("agents.list"),
  });

  const { data: existing, isLoading: loadingExisting } =
    useQuery<WorkflowRecord>({
      queryKey: ["workflow", id],
      queryFn: () => rpc("workflows.get", { workflowId: id! }),
      enabled: !isNew && Boolean(id),
    });

  const [initialized, setInitialized] = useState(false);
  const [name, setName] = useState("日常开发团队");
  const [description, setDescription] = useState("");
  const [mode, setMode] = useState<TeamCollaborationMode>("lead_dispatch");
  const [lead, setLead] = useState<TeamLeadConfig>({
    agentId: "codex",
    summary: "理解需求、分派任务、整合结果、向用户交付",
  });
  const [members, setMembers] = useState<TeamMemberConfig[]>([]);
  const [completionRules, setCompletionRules] = useState<TeamCompletionRules>({
    requireReview: true,
    autoReworkOnReject: true,
    maxRework: 2,
  });
  const [executionPolicy, setExecutionPolicy] = useState<TeamExecutionPolicy>(
    "single_writer_parallel_read"
  );
  const [steps, setSteps] = useState<WorkflowStep[]>([]);
  const [edges, setEdges] = useState<WorkflowEdge[] | undefined>(undefined);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [fixedFlowView, setFixedFlowView] = useState<"cards" | "canvas">("canvas");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const readyAgents = useMemo(
    () => agents.filter(isAgentReady),
    [agents]
  );

  const usableAgents = useMemo(() => {
    const allowed = readyAgents.filter((a) => a.automationPolicy !== "restricted");
    return allowed.length > 0 ? allowed : readyAgents;
  }, [readyAgents]);

  const agentName = (agentId: string) => {
    const raw = agents.find((a) => a.id === agentId)?.name ?? agentId;
    return raw === "Gemini CLI" ? "Gemini" : raw;
  };

  const readyAgentSelectOptions = useMemo<Array<AppSelectOption<string>>>(
    () =>
      readyAgents.map((a) => ({
        value: a.id,
        label: a.name === "Gemini CLI" ? "Gemini" : a.name,
        description: a.vendor,
        badge: a.automationPolicy === "restricted" ? "受限" : undefined,
        icon: <AgentLogo agentId={a.id} name={a.name} size={17} />,
      })),
    [readyAgents]
  );

  // Only ready agents are selectable; if an existing saved team references an agent that is no longer ready,
  // display it as a disabled current value so the user can clearly see and replace it.
  const getAgentOptionsForValue = (
    currentAgentId?: string
  ): Array<AppSelectOption<string>> => {
    if (
      !currentAgentId ||
      readyAgentSelectOptions.some((o) => o.value === currentAgentId)
    ) {
      return readyAgentSelectOptions;
    }
    const found = agents.find((a) => a.id === currentAgentId);
    return [
      {
        value: currentAgentId,
        label: found ? (found.name === "Gemini CLI" ? "Gemini" : found.name) : currentAgentId,
        description: found?.vendor ? `${found.vendor} · 需先在 Agents 页面完成就绪` : "当前未就绪",
        badge: "未就绪",
        disabled: true,
        icon: <AgentLogo agentId={currentAgentId} name={found?.name ?? currentAgentId} size={17} />,
      },
      ...readyAgentSelectOptions,
    ];
  };

  const roleSelectOptions = useMemo<Array<AppSelectOption<TeamMemberRole>>>(
    () =>
      TEAM_ROLE_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label,
      })),
    []
  );

  const permissionSelectOptions = useMemo<
    Array<AppSelectOption<TeamMemberPermission>>
  >(
    () =>
      TEAM_PERMISSION_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label,
        description: opt.description,
      })),
    []
  );

  const executionPolicyOptions = useMemo<
    Array<AppSelectOption<TeamExecutionPolicy>>
  >(
    () => [
      {
        value: "single_writer_parallel_read",
        label: "单成员修改，调查与审查可并行",
        description: "同一时间只允许一位成员修改代码，避免冲突",
      },
      {
        value: "isolated_worktrees",
        label: "多成员隔离开发（Git Worktree）",
        description: "多个开发任务并行时自动隔离在独立工作区",
      },
    ],
    []
  );

  // Reset initialization flag when switching between /workflows/new and /workflows/:id
  useEffect(() => {
    setInitialized(false);
    setErrorMsg(null);
    setSavedNotice(false);
  }, [id]);

  // Initialize form state from either existing workflow or clean starter defaults
  useEffect(() => {
    if (initialized || agents.length === 0) return;

    if (isNew) {
      if (readyAgents.length === 0) {
        setName("日常开发团队");
        setDescription("按需分派任务，完成后进行独立审查");
        setMode("lead_dispatch");
        setLead({
          agentId: "",
          summary: "理解需求、分派任务、整合结果、向用户交付",
        });
        setMembers([]);
        setCompletionRules({
          requireReview: true,
          autoReworkOnReject: true,
          maxRework: 2,
        });
        setExecutionPolicy("single_writer_parallel_read");
        setSteps([]);
        setEdges(undefined);
        setSelectedStepId(null);
        setFixedFlowView("canvas");
        setInitialized(true);
        return;
      }
      const starter = buildDailyDevTeamPreset(readyAgents);
      setName(starter.name);
      setDescription(starter.description ?? "");
      setMode("lead_dispatch");
      setLead(starter.lead!);
      setMembers(starter.members ?? []);
      setCompletionRules(starter.completionRules!);
      setExecutionPolicy(starter.executionPolicy ?? "single_writer_parallel_read");
      setSteps(starter.steps);
      setEdges(undefined);
      setSelectedStepId(starter.steps[0]?.id ?? null);
      setFixedFlowView("canvas");
      setInitialized(true);
      return;
    }

    if (!existing) return;
    const def = existing.definition;
    const picked = pickStarterAgents(agents);
    setName(def.name);
    setDescription(def.description ?? "");
    setMode(def.mode ?? "fixed_flow");
    setLead(
      def.lead ?? {
        agentId: def.steps[0]?.agentId ?? picked.lead,
        summary: "理解需求、分派任务、整合结果、向用户交付",
      }
    );
    if (def.members && def.members.length > 0) {
      setMembers(def.members);
    } else if (def.steps.length > 1) {
      // Derive sensible starter member cards for legacy workflows when editing
      const derived: TeamMemberConfig[] = def.steps.slice(1).map((s, idx) => ({
        id: `member-${idx + 1}`,
        agentId: s.agentId,
        role: idx === def.steps.length - 2 ? "review" : "implement",
        specialty: "",
        permission: idx === def.steps.length - 2 ? "readonly" : "write",
      }));
      setMembers(derived);
    } else {
      setMembers([]);
    }
    setCompletionRules(
      def.completionRules ?? {
        requireReview: true,
        autoReworkOnReject: true,
        maxRework: 2,
      }
    );
    setExecutionPolicy(def.executionPolicy ?? "single_writer_parallel_read");
    setSteps(def.steps);
    setEdges(def.edges);
    setSelectedStepId(def.steps[0]?.id ?? null);
    setFixedFlowView("canvas");
    setInitialized(true);
  }, [initialized, isNew, existing, agents]);

  const selectedStep =
    steps.find((s) => s.id === selectedStepId) ?? steps[0] ?? null;

  // Member actions
  const handleAddMember = () => {
    if (usableAgents.length === 0) {
      setErrorMsg("暂无已就绪的 Agent，请先前往 Agents 页面完成安装与登录。");
      return;
    }
    const usedIds = new Set([lead.agentId, ...members.map((m) => m.agentId)]);
    const nextAgent =
      usableAgents.find((a) => !usedIds.has(a.id))?.id ??
      usableAgents[0]!.id;
    const hasReview = members.some((m) => m.role === "review");
    const nextRole: TeamMemberRole = hasReview ? "implement" : "review";
    const roleMeta = TEAM_ROLE_OPTIONS.find((r) => r.value === nextRole)!;
    setMembers((prev) => [
      ...prev,
      {
        id: makeId("member"),
        agentId: nextAgent,
        role: nextRole,
        specialty: "",
        permission: roleMeta.defaultPermission,
      },
    ]);
  };

  const updateMember = (
    memberId: string,
    patch: Partial<TeamMemberConfig>
  ) => {
    setMembers((prev) =>
      prev.map((m) => (m.id === memberId ? { ...m, ...patch } : m))
    );
  };

  const removeMember = (memberId: string) => {
    setMembers((prev) => prev.filter((m) => m.id !== memberId));
  };

  // Fixed-flow step actions
  const handleAddStep = (explicitAgentId?: string) => {
    const readyIdSet = new Set(readyAgents.map((a) => a.id));
    const fallbackAgent =
      (explicitAgentId && readyIdSet.has(explicitAgentId) ? explicitAgentId : undefined) ??
      members.find((m) => readyIdSet.has(m.agentId))?.agentId ??
      (lead.agentId && readyIdSet.has(lead.agentId) ? lead.agentId : undefined) ??
      usableAgents[0]?.id;
    if (!fallbackAgent) {
      setErrorMsg("暂无已就绪的 Agent，请先前往 Agents 页面完成安装与登录。");
      return;
    }
    const nextIdx = steps.length + 1;
    const newStep: WorkflowStep = {
      id: makeId("step"),
      agentId: fallbackAgent,
      title: `步骤 ${nextIdx}`,
      role: "implement",
      permission: "write",
      instruction: "",
      inputs: ["objective", "upstream_results"],
      doneCriteria: "",
      onRejectTargetStepId: null,
      maxRework: 2,
      position: { x: 80 + steps.length * 280, y: 180 },
    };
    const nextSteps = [...steps, newStep];
    setSteps(nextSteps);
    // If custom edges existed (canvas mode), link previous tail cleanly
    if (edges !== undefined && steps.length > 0) {
      const prevTail = steps[steps.length - 1]!;
      setEdges([
        ...edges,
        {
          id: `edge-${prevTail.id}-${newStep.id}`,
          source: prevTail.id,
          target: newStep.id,
        },
      ]);
    }
    setSelectedStepId(newStep.id);
  };

  const updateStep = (stepId: string, patch: Partial<WorkflowStep>) => {
    setSteps((prev) =>
      prev.map((s) => (s.id === stepId ? { ...s, ...patch } : s))
    );
  };

  const deleteStep = (stepId: string) => {
    const nextSteps = steps
      .filter((s) => s.id !== stepId)
      .map((s) =>
        s.onRejectTargetStepId === stepId
          ? { ...s, onRejectTargetStepId: null }
          : s
      );
    setSteps(nextSteps);
    if (edges !== undefined) {
      setEdges(edges.filter((e) => e.source !== stepId && e.target !== stepId));
    }
    if (selectedStepId === stepId) {
      setSelectedStepId(nextSteps[0]?.id ?? null);
    }
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    setSteps(next);
    // Reset custom edges so card order drives execution cleanly
    setEdges(undefined);
  };

  const toggleParallelWithPrevious = (index: number) => {
    if (index <= 0) return;
    const prev = steps[index - 1]!;
    const cur = steps[index]!;
    const sameGroup =
      Boolean(cur.parallelGroupId) && cur.parallelGroupId === prev.parallelGroupId;
    const next = [...steps];
    if (sameGroup) {
      next[index] = { ...cur, parallelGroupId: null };
    } else {
      const gid = prev.parallelGroupId || makeId("pg");
      next[index - 1] = { ...prev, parallelGroupId: gid };
      next[index] = { ...cur, parallelGroupId: gid };
    }
    setSteps(next);
    setEdges(undefined);
  };

  const toggleStepInput = (step: WorkflowStep, inputKind: TeamStepInputKind) => {
    const current = new Set<TeamStepInputKind>(
      step.inputs && step.inputs.length > 0
        ? step.inputs
        : ["objective", "upstream_results"]
    );
    if (current.has(inputKind)) {
      current.delete(inputKind);
    } else {
      current.add(inputKind);
    }
    updateStep(step.id, { inputs: [...current] });
  };

  // Switch between Lead Dispatch and Fixed Flow cleanly (auto-populate steps if empty)
  const handleSwitchMode = (nextMode: TeamCollaborationMode) => {
    setMode(nextMode);
    if (nextMode === "fixed_flow" && steps.length === 0) {
      const starterSteps: WorkflowStep[] = [
        {
          id: makeId("step"),
          agentId: lead.agentId,
          title: "分析需求",
          role: "plan",
          permission: "readonly",
          instruction: "拆解用户需求，明确修改范围与验收标准。",
          inputs: ["objective"],
          doneCriteria: "输出清晰的实现计划。",
          position: { x: 80, y: 180 },
        },
      ];
      let implStepId: string | null = null;
      for (const m of members) {
        const sid = makeId("step");
        if (m.role === "implement" && !implStepId) implStepId = sid;
        starterSteps.push({
          id: sid,
          agentId: m.agentId,
          memberId: m.id,
          title:
            m.role === "review"
              ? "审查验证"
              : m.role === "implement"
                ? "实现功能"
                : getRoleLabel(m.role, m.roleLabel),
          role: m.role,
          permission: m.permission,
          instruction:
            m.role === "review"
              ? "检查本次修改是否满足需求，指出具体文件和问题。"
              : m.specialty
                ? `围绕需求完成：${m.specialty}`
                : "完成该阶段开发与自测。",
          inputs:
            m.role === "review"
              ? ["objective", "upstream_results", "git_diff"]
              : ["objective", "upstream_results"],
          doneCriteria:
            m.role === "review"
              ? "给出“通过”或“需修复”，附验证结果。"
              : "代码改动完整并通过验证。",
          onRejectTargetStepId: m.role === "review" ? implStepId : null,
          maxRework: m.role === "review" ? completionRules.maxRework : undefined,
          position: { x: 80 + starterSteps.length * 280, y: 180 },
        });
      }
      setSteps(starterSteps);
      setEdges(undefined);
      setSelectedStepId(starterSteps[0]?.id ?? null);
    }
  };

  const handleSave = async (startChatAfter = false) => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg("请先填写团队名称。");
      return;
    }
    if (mode === "lead_dispatch" && !lead.agentId) {
      setErrorMsg("请为团队选择一位已就绪的负责人 Agent。");
      return;
    }
    if (mode === "fixed_flow" && steps.length === 0) {
      setErrorMsg("固定流程至少需要 1 个执行步骤。");
      return;
    }
    const readySet = new Set(readyAgents.map((a) => a.id));
    const configuredAgentIds =
      mode === "lead_dispatch"
        ? [lead.agentId, ...members.map((m) => m.agentId)].filter(Boolean)
        : steps.map((s) => s.agentId).filter(Boolean);
    const unreadyIds = configuredAgentIds.filter((aid) => !readySet.has(aid));
    if (unreadyIds.length > 0) {
      const names = [...new Set(unreadyIds)].map(agentName).join("、");
      setErrorMsg(
        `所选 Agent（${names}）尚未就绪，请先替换为已就绪的 Agent 或前往 Agents 页面完成安装与登录。`
      );
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      // Keep canonical steps populated for lead_dispatch too so avatar summaries & legacy readers stay seamless
      const payloadSteps: WorkflowStep[] =
        mode === "fixed_flow"
          ? steps
          : steps.length > 0
            ? steps
            : [
                { id: "lead-step", agentId: lead.agentId, title: "负责人" },
                ...members.map((m) => ({
                  id: `member-step-${m.id}`,
                  agentId: m.agentId,
                  memberId: m.id,
                  title: getRoleLabel(m.role, m.roleLabel),
                  role: m.role,
                  permission: m.permission,
                })),
              ];

      const saved = await rpc<"workflows.save", WorkflowRecord>(
        "workflows.save",
        {
          ...(isNew ? {} : { id }),
          name: trimmedName,
          description: description.trim() || undefined,
          mode,
          lead,
          members,
          completionRules,
          executionPolicy,
          steps: payloadSteps,
          ...(mode === "fixed_flow" && edges !== undefined ? { edges } : {}),
        }
      );

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["workflows"] }),
        queryClient.invalidateQueries({ queryKey: ["workflow", saved.id] }),
      ]);

      if (startChatAfter) {
        setSelectedMode("workflow");
        setSelectedWorkflowId(saved.id);
        navigate("/");
        return;
      }

      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 1800);
      if (isNew) {
        navigate(`/workflows/${saved.id}`, { replace: true });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (!isNew && loadingExisting && !initialized) {
    return (
      <div className="h-full flex items-center justify-center bg-[#FAFAFA] text-[14px] text-[#71717A]">
        正在加载团队配置...
      </div>
    );
  }

  return (
    <div className="ct-workflow-editor h-full flex flex-col bg-[#FAFAFA] overflow-hidden">
      {/* Top Sticky Editor Header */}
      <header className="ct-editor-header h-[58px] px-6 border-b border-slate-900/[0.07] bg-white flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => navigate("/workflows")}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 -ml-1.5 rounded-[8px] text-[13.5px] font-medium text-[#52525B] hover:text-[#141518] hover:bg-slate-900/[0.045] transition shrink-0"
          >
            <ArrowLeft size={15} />
            <span>团队</span>
          </button>
          <span className="text-[#CBD5E1] select-none">/</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="输入团队名称（如：日常开发团队）"
            aria-label="团队名称"
            className="min-w-[180px] max-w-[360px] flex-1 h-9 px-2.5 rounded-[8px] text-[16px] font-bold text-[#141518] bg-transparent hover:bg-[#F4F5F8] focus:bg-white focus:ring-2 focus:ring-[#141518]/12 focus:outline-none transition"
          />
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#15803D] shrink-0">
              <Check size={14} />
              已保存
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!isNew && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(true)}
              className="ct-btn-secondary inline-flex items-center gap-1.5 h-[36px] px-3.5 text-[13.5px] font-medium"
            >
              <MessageSquare size={14} />
              <span>保存并开始对话</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave(false)}
            className="ct-btn-primary inline-flex items-center gap-1.5 h-[36px] px-4 text-[13.5px] font-semibold"
          >
            <span>{saving ? "保存中..." : "保存"}</span>
          </button>
        </div>
      </header>

      {/* Scrollable Editor Body */}
      <div className="flex-1 overflow-y-auto">
        <div
          className={`ct-editor-layout mx-auto px-6 py-7 space-y-8 pb-20 transition-[max-width] duration-200 ${
            mode === "fixed_flow" && fixedFlowView === "canvas"
              ? "max-w-[1140px]"
              : "max-w-[960px]"
          }`}
        >
          {errorMsg && (
            <div className="rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 flex items-center gap-2.5 text-[13.5px] text-[#B91C1C]">
              <AlertCircle size={16} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Optional one-line summary */}
          <div className="ct-editor-description space-y-1.5">
            <label className="block text-[12.5px] font-semibold text-[#52525B]">
              团队说明（选填）
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例如：按需分派任务，完成后进行独立审查"
              className="w-full h-[38px] px-3.5 rounded-[10px] border border-slate-900/[0.09] bg-white text-[13.5px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#141518]"
            />
          </div>

          {/* ============================================================== */}
          {/* SECTION 1: 成员配置                                             */}
          {/* ============================================================== */}
          <section className="ct-editor-members space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-900/[0.08]">
              <div>
                <h2 className="text-[16px] font-bold text-[#141518]">成员配置</h2>
                <p className="text-[12.5px] text-[#71717A] mt-0.5">
                  配置团队负责人和成员的职责分工、擅长方向与文件修改权限。
                </p>
              </div>
            </div>

            {readyAgents.length === 0 && (
              <div className="rounded-[12px] border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[13px] text-[#92400E]">
                <span>当前没有已就绪的 Agent，编辑团队时只能选择已安装并验证通过的 Agent。</span>
                <button
                  type="button"
                  onClick={() => navigate("/agents")}
                  className="px-3 py-1 rounded-[7px] bg-white border border-[#F59E0B]/40 text-[12.5px] font-semibold text-[#92400E] hover:bg-[#FEF3C7] transition shrink-0"
                >
                  前往 Agents 安装或登录 →
                </button>
              </div>
            )}

            {/* 负责人 Card */}
            <details className="ct-editor-member-card">
              <summary>
                <AgentLogo agentId={lead.agentId} name={agentName(lead.agentId)} size={27} />
                <span><strong>{agentName(lead.agentId)}</strong><small>负责人</small></span>
                <ChevronDown size={14} />
              </summary>
              <div className="ct-editor-member-fields space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[12px] font-medium text-[#71717A]">
                      负责人 Agent
                    </label>
                    <AppSelect
                      value={lead.agentId}
                      options={getAgentOptionsForValue(lead.agentId)}
                      onChange={(val) =>
                        setLead((prev) => ({ ...prev, agentId: val }))
                      }
                      placeholder="选择已就绪的 Agent"
                      ariaLabel="负责人 Agent"
                      menuMinWidth={260}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[12px] font-medium text-[#71717A]">
                      模型
                    </label>
                    <input
                      type="text"
                      value={lead.model ?? ""}
                      onChange={(e) =>
                        setLead((prev) => ({
                          ...prev,
                          model: e.target.value || undefined,
                        }))
                      }
                      placeholder="跟随 Agent 默认"
                      className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.1] bg-white text-[13.5px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#141518]"
                    />
                  </div>
                </div>
                <p className="text-[12.5px] text-[#71717A]">
                  理解需求、分派任务、整合结果、向用户交付
                </p>
              </div>
            </details>

            {/* 成员 List */}
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between">
                <div className="text-[13px] font-semibold text-[#3F3F46]">
                  成员（{members.length}）
                </div>
                <button
                  type="button"
                  onClick={handleAddMember}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-[8px] border border-slate-900/[0.1] bg-white text-[13px] font-medium text-[#141518] hover:bg-[#F4F5F8] transition"
                >
                  <Plus size={14} />
                  <span>添加成员</span>
                </button>
              </div>

              {members.length === 0 ? (
                <div className="rounded-[13px] border border-dashed border-slate-900/[0.12] bg-white/70 px-5 py-7 text-center text-[13px] text-[#71717A]">
                  暂未添加其他成员。可点击右上角「＋ 添加成员」配置实现、审查或调研成员。
                </div>
              ) : (
                <div className="space-y-3">
                  {members.map((member) => {
                    const roleMeta =
                      TEAM_ROLE_OPTIONS.find((r) => r.value === member.role) ??
                      TEAM_ROLE_OPTIONS[0]!;
                    return (
                      <details
                        key={member.id}
                        className="ct-editor-member-card"
                      >
                        <summary>
                          <AgentLogo agentId={member.agentId} name={agentName(member.agentId)} size={27} />
                          <span><strong>{agentName(member.agentId)}</strong><small>{roleMeta.label}</small></span>
                          <ChevronDown size={14} />
                        </summary>
                        <div className="ct-editor-member-fields space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div className="w-[220px] shrink-0">
                              <AppSelect
                                value={member.agentId}
                                options={getAgentOptionsForValue(member.agentId)}
                                onChange={(val) =>
                                  updateMember(member.id, { agentId: val })
                                }
                                placeholder="选择已就绪的 Agent"
                                ariaLabel="成员 Agent"
                                menuMinWidth={240}
                              />
                            </div>

                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-medium ${
                                member.permission === "readonly"
                                  ? "bg-[#EFF6FF] text-[#1D4ED8]"
                                  : "bg-[#ECFDF5] text-[#047857]"
                              }`}
                            >
                              <Shield size={11} />
                              {member.permission === "readonly"
                                ? "只读审查"
                                : "允许修改文件"}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => removeMember(member.id)}
                            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] text-[12.5px] text-[#71717A] hover:text-[#DC2626] hover:bg-[#FEF2F2] transition"
                          >
                            <Trash2 size={13} />
                            <span>移除</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="space-y-1">
                            <label className="block text-[12px] font-medium text-[#71717A]">
                              职责
                            </label>
                            <AppSelect
                              value={member.role}
                              options={roleSelectOptions}
                              onChange={(nextRole) => {
                                const nextMeta = TEAM_ROLE_OPTIONS.find(
                                  (r) => r.value === nextRole
                                );
                                updateMember(member.id, {
                                  role: nextRole,
                                  permission:
                                    nextMeta?.defaultPermission ?? member.permission,
                                });
                              }}
                              ariaLabel="成员职责"
                            />
                          </div>

                          <div className="space-y-1">
                            <label className="block text-[12px] font-medium text-[#71717A]">
                              工作权限
                            </label>
                            <AppSelect
                              value={member.permission}
                              options={permissionSelectOptions}
                              onChange={(val) =>
                                updateMember(member.id, { permission: val })
                              }
                              ariaLabel="工作权限"
                              menuMinWidth={240}
                            />
                          </div>

                          <div className="space-y-1">
                            <label className="block text-[12px] font-medium text-[#71717A]">
                              {member.role === "review" ? "检查重点" : "擅长领域"}
                            </label>
                            <input
                              type="text"
                              value={member.specialty ?? ""}
                              onChange={(e) =>
                                updateMember(member.id, {
                                  specialty: e.target.value,
                                })
                              }
                              placeholder={roleMeta.placeholder}
                              className="w-full h-[35px] px-3 rounded-[8px] border border-slate-900/[0.1] bg-white text-[13px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#141518]"
                            />
                          </div>
                        </div>
                        </div>
                      </details>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* ============================================================== */}
          {/* SECTION 2: 协作方式                                             */}
          {/* ============================================================== */}
          <section className="ct-editor-collaboration space-y-4">
            <div className="ct-editor-mode-heading pb-2 border-b border-slate-900/[0.08]">
              <h2 className="text-[16px] font-bold text-[#141518]">协作方式</h2>
              <p className="text-[12.5px] text-[#71717A] mt-0.5">
                日常开发推荐使用「负责人调度」；需要严格按预设步骤执行的场景可切换「固定流程」。
              </p>
            </div>

            {/* Mode Radio Cards */}
            <div className="ct-editor-mode-picker grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleSwitchMode("lead_dispatch")}
                className={`text-left rounded-[13px] border p-4 transition ${
                  mode === "lead_dispatch"
                    ? "border-[#141518] bg-white ring-2 ring-[#141518]/10 shadow-[0_2px_10px_rgba(15,23,42,0.05)]"
                    : "border-slate-900/[0.09] bg-white/70 hover:bg-white"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-[14.5px] font-bold text-[#141518]">
                    <span
                      className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                        mode === "lead_dispatch"
                          ? "border-[#141518]"
                          : "border-[#CBD5E1]"
                      }`}
                    >
                      {mode === "lead_dispatch" && (
                        <span className="w-2 h-2 rounded-full bg-[#141518]" />
                      )}
                    </span>
                    <Users size={15} />
                    <span>负责人调度</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-[#EEF2FF] text-[#4338CA] text-[11px] font-semibold">
                    默认推荐
                  </span>
                </div>
                <p className="mt-2 text-[12.5px] text-[#71717A] leading-relaxed">
                  负责人根据任务需要选择成员，简单问题可直接处理；配置好职责与完成规则即可。
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleSwitchMode("fixed_flow")}
                className={`text-left rounded-[13px] border p-4 transition ${
                  mode === "fixed_flow"
                    ? "border-[#141518] bg-white ring-2 ring-[#141518]/10 shadow-[0_2px_10px_rgba(15,23,42,0.05)]"
                    : "border-slate-900/[0.09] bg-white/70 hover:bg-white"
                }`}
              >
                <div className="flex items-center gap-2 text-[14.5px] font-bold text-[#141518]">
                  <span
                    className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                      mode === "fixed_flow"
                        ? "border-[#141518]"
                        : "border-[#CBD5E1]"
                    }`}
                  >
                    {mode === "fixed_flow" && (
                      <span className="w-2 h-2 rounded-full bg-[#141518]" />
                    )}
                  </span>
                  <GitBranch size={15} />
                  <span>固定流程</span>
                </div>
                <p className="mt-2 text-[12.5px] text-[#71717A] leading-relaxed">
                  明确指定执行顺序、每步任务说明、输入与退回规则，适合固定审查与发布检查。
                </p>
              </button>
            </div>

            {/* MODE A: 负责人调度 Rules */}
            {mode === "lead_dispatch" && (
              <div className="ct-editor-rules grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                {/* 完成规则 */}
                <div className="rounded-[14px] border border-slate-900/[0.08] bg-white p-5 space-y-3.5">
                  <div className="text-[14px] font-bold text-[#141518]">
                    完成规则
                  </div>

                  <label className="flex items-start gap-2.5 text-[13.5px] text-[#27272A] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={completionRules.requireReview}
                      onChange={(e) =>
                        setCompletionRules((prev) => ({
                          ...prev,
                          requireReview: e.target.checked,
                        }))
                      }
                      className="mt-1 accent-[#141518]"
                    />
                    <span>代码修改完成后必须由审查成员独立审查</span>
                  </label>

                  <label
                    className={`flex items-start gap-2.5 text-[13.5px] cursor-pointer ${
                      completionRules.requireReview
                        ? "text-[#141518]"
                        : "text-[#A1A1AA]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={!completionRules.requireReview}
                      checked={completionRules.autoReworkOnReject}
                      onChange={(e) =>
                        setCompletionRules((prev) => ({
                          ...prev,
                          autoReworkOnReject: e.target.checked,
                        }))
                      }
                      className="mt-1 accent-[#141518]"
                    />
                    <span>审查发现问题时交回实现成员修复</span>
                  </label>

                  <div
                    className={`flex items-center flex-wrap gap-2 text-[13px] pt-1 ${
                      completionRules.requireReview &&
                      completionRules.autoReworkOnReject
                        ? "text-[#3F3F46]"
                        : "text-[#A1A1AA]"
                    }`}
                  >
                    <span>最多返工</span>
                    <input
                      type="number"
                      min={0}
                      max={5}
                      disabled={
                        !completionRules.requireReview ||
                        !completionRules.autoReworkOnReject
                      }
                      value={completionRules.maxRework}
                      onChange={(e) => {
                        const v = Math.max(
                          0,
                          Math.min(5, Number(e.target.value) || 0)
                        );
                        setCompletionRules((prev) => ({
                          ...prev,
                          maxRework: v,
                        }));
                      }}
                      aria-label="最多返工次数"
                      className="w-14 h-8 px-2 rounded-[7px] border border-slate-900/[0.12] bg-white text-center font-semibold text-[#141518] disabled:bg-[#F4F5F8] focus:outline-none focus:border-[#141518]"
                    />
                    <span>次，仍未通过则报告未解决问题</span>
                  </div>
                </div>

                {/* 执行方式 */}
                <div className="rounded-[14px] border border-slate-900/[0.08] bg-white p-5 space-y-3.5">
                  <div className="text-[14px] font-bold text-[#141518]">
                    执行方式
                  </div>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="executionPolicy"
                      checked={executionPolicy === "single_writer_parallel_read"}
                      onChange={() =>
                        setExecutionPolicy("single_writer_parallel_read")
                      }
                      className="mt-1 accent-[#141518]"
                    />
                    <div>
                      <div className="text-[13.5px] font-medium text-[#141518]">
                        单成员修改，调查与审查可并行
                      </div>
                      <div className="text-[12px] text-[#71717A] mt-0.5">
                        同一时间只允许一位成员修改代码，避免文件冲突；只读调研与多人审查自动并行。
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="executionPolicy"
                      checked={executionPolicy === "isolated_worktrees"}
                      onChange={() => setExecutionPolicy("isolated_worktrees")}
                      className="mt-1 accent-[#141518]"
                    />
                    <div>
                      <div className="text-[13.5px] font-medium text-[#141518]">
                        多成员隔离开发（独立工作区）
                      </div>
                      <div className="text-[12px] text-[#71717A] mt-0.5">
                        多个开发任务并行时自动创建独立 Git Worktree 隔离改动，完成后自动尝试同步回主工作区。
                      </div>
                    </div>
                  </label>
                </div>
              </div>
            )}

            {/* MODE B: 固定流程 Step Cards + Advanced Canvas */}
            {mode === "fixed_flow" && (
              <div className="ct-editor-fixed-flow space-y-4 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center p-1 rounded-[10px] bg-[#EFEFF2] gap-1">
                    <button
                      type="button"
                      onClick={() => setFixedFlowView("cards")}
                      className={`inline-flex items-center gap-1.5 h-7 px-3 rounded-[7px] text-[12.5px] font-medium transition ${
                        fixedFlowView === "cards"
                          ? "bg-white text-[#141518] shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                          : "text-[#64748B] hover:text-[#141518]"
                      }`}
                    >
                      <ListOrdered size={13.5} />
                      <span>步骤编排</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setFixedFlowView("canvas")}
                      className={`inline-flex items-center gap-1.5 h-7 px-3 rounded-[7px] text-[12.5px] font-medium transition ${
                        fixedFlowView === "canvas"
                          ? "bg-white text-[#141518] shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                          : "text-[#64748B] hover:text-[#141518]"
                      }`}
                    >
                      <Layers size={13.5} />
                      <span>高级画布</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2 text-[12px] text-[#71717A]">
                    <span className="shrink-0">执行方式：</span>
                    <div className="w-[238px]">
                      <AppSelect
                        size="sm"
                        value={executionPolicy}
                        options={executionPolicyOptions}
                        onChange={setExecutionPolicy}
                        ariaLabel="固定流程执行方式"
                        menuMinWidth={270}
                      />
                    </div>
                  </div>
                </div>

                <div
                  className={`ct-editor-flow-grid grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_336px] gap-4 ${
                    fixedFlowView === "canvas" ? "items-stretch" : "items-start"
                  }`}
                >
                  {/* Left: Sortable Step Cards OR Advanced ReactFlow Canvas */}
                  {fixedFlowView === "canvas" ? (
                    <TeamFlowCanvas
                      steps={steps}
                      edges={edges}
                      agents={agents}
                      readyAgents={readyAgents}
                      selectedStepId={selectedStep?.id ?? null}
                      onSelectStep={setSelectedStepId}
                      onChange={(nextSteps, nextEdges) => {
                        setSteps(nextSteps);
                        setEdges(nextEdges);
                      }}
                      onAddStep={(aid) => handleAddStep(aid)}
                      onDeleteStep={deleteStep}
                    />
                  ) : (
                    <div className="rounded-[14px] border border-slate-900/[0.08] bg-white p-4 space-y-2">
                      {steps.length === 0 ? (
                        <div className="py-10 text-center text-[13px] text-[#71717A]">
                          还没有步骤，点击下方「＋ 添加步骤」开始编排固定流程。
                        </div>
                      ) : (
                        steps.map((step, idx) => {
                          const isSelected = step.id === selectedStep?.id;
                          const prevStep = idx > 0 ? steps[idx - 1] : null;
                          const isGroupedWithPrev =
                            Boolean(step.parallelGroupId) &&
                            step.parallelGroupId === prevStep?.parallelGroupId;
                          const nextStep =
                            idx < steps.length - 1 ? steps[idx + 1] : null;
                          const rejectTarget = step.onRejectTargetStepId
                            ? steps.find(
                                (s) => s.id === step.onRejectTargetStepId
                              )
                            : null;

                          return (
                            <React.Fragment key={step.id}>
                              {idx > 0 && (
                                <div className="flex items-center justify-center py-0.5 text-[#94A3B8]">
                                  {isGroupedWithPrev ? (
                                    <span className="px-2 py-0.5 rounded-full bg-[#EEF2FF] text-[#4338CA] text-[11px] font-medium">
                                      与上一步并行执行
                                    </span>
                                  ) : (
                                    <ArrowDown size={14} />
                                  )}
                                </div>
                              )}

                              <div
                                onClick={() => setSelectedStepId(step.id)}
                                className={`rounded-[12px] border p-3.5 cursor-pointer transition ${
                                  isSelected
                                    ? "border-[#141518] bg-[#FAFBFD] ring-2 ring-[#141518]/10"
                                    : "border-slate-900/[0.09] bg-white hover:border-slate-900/[0.18]"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <span className="w-7 h-7 rounded-[8px] bg-[#F4F5F8] inline-flex items-center justify-center shrink-0">
                                      <AgentLogo
                                        agentId={step.agentId}
                                        name={agentName(step.agentId)}
                                        size={17}
                                      />
                                    </span>
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-[13.5px] font-semibold text-[#141518] truncate">
                                          {step.title?.trim() || `步骤 ${idx + 1}`}
                                        </span>
                                        <span className="text-[12px] text-[#71717A]">
                                          · {agentName(step.agentId)}
                                        </span>
                                        {step.permission === "readonly" && (
                                          <span className="px-1.5 py-0 rounded bg-[#EFF6FF] text-[#1D4ED8] text-[10.5px] font-medium">
                                            只读
                                          </span>
                                        )}
                                      </div>
                                      {step.instruction?.trim() && (
                                        <p className="text-[12px] text-[#71717A] truncate mt-0.5">
                                          {step.instruction.trim()}
                                        </p>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-0.5 shrink-0">
                                    {idx > 0 && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleParallelWithPrevious(idx);
                                        }}
                                        title={
                                          isGroupedWithPrev
                                            ? "取消并行组"
                                            : "与上一步设为并行组"
                                        }
                                        className={`h-6 px-1.5 rounded-[5px] text-[11px] font-medium transition ${
                                          isGroupedWithPrev
                                            ? "bg-[#EEF2FF] text-[#4338CA]"
                                            : "text-[#71717A] hover:bg-slate-900/[0.05] hover:text-[#141518]"
                                        }`}
                                      >
                                        并行
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        moveStep(idx, -1);
                                      }}
                                      aria-label="上移步骤"
                                      className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center text-[#71717A] hover:bg-slate-900/[0.05] disabled:opacity-30"
                                    >
                                      <ArrowUp size={12.5} />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === steps.length - 1}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        moveStep(idx, 1);
                                      }}
                                      aria-label="下移步骤"
                                      className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center text-[#71717A] hover:bg-slate-900/[0.05] disabled:opacity-30"
                                    >
                                      <ArrowDown size={12.5} />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        deleteStep(step.id);
                                      }}
                                      aria-label="删除步骤"
                                      className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center text-[#71717A] hover:text-[#DC2626] hover:bg-[#FEF2F2]"
                                    >
                                      <Trash2 size={12.5} />
                                    </button>
                                  </div>
                                </div>

                                {/* Visual Branch Preview when reject/rework rule is set */}
                                {rejectTarget && (
                                  <div className="mt-2.5 pt-2 border-t border-slate-900/[0.06] pl-2 space-y-1 text-[11.5px] font-mono">
                                    <div className="text-[#15803D]">
                                      ├─ 通过 →{" "}
                                      {nextStep
                                        ? `[${nextStep.title?.trim() || agentName(nextStep.agentId)}]`
                                        : "[完成并交付]"}
                                    </div>
                                    <div className="text-[#B45309] flex items-center gap-1">
                                      <span>
                                        └─ 需修复 → 返回「
                                        {rejectTarget.title?.trim() ||
                                          agentName(rejectTarget.agentId)}
                                        」，最多 {step.maxRework ?? 2} 次
                                      </span>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </React.Fragment>
                          );
                        })
                      )}

                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => handleAddStep()}
                          className="w-full h-9 rounded-[9px] border border-dashed border-slate-900/[0.15] text-[13px] font-medium text-[#52525B] hover:text-[#141518] hover:border-slate-900/[0.3] hover:bg-[#FAFBFD] inline-flex items-center justify-center gap-1.5 transition"
                        >
                          <Plus size={14} />
                          <span>添加步骤</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Right: Selected Step Detail Configuration Panel */}
                  <div className="ct-editor-step-detail rounded-[14px] border border-slate-900/[0.08] bg-white p-4 space-y-4">
                    {!selectedStep ? (
                      <div className="py-10 text-center text-[13px] text-[#71717A]">
                        点击左侧任意步骤，在此编辑任务说明、输入与退回规则。
                      </div>
                    ) : (
                      <>
                        {(() => {
                          const selectedStepNum =
                            steps.findIndex((s) => s.id === selectedStep.id) + 1;
                          const displayStepTitle =
                            selectedStep.title?.trim() || `步骤 ${selectedStepNum}`;
                          return (
                            <>
                              <div className="flex items-center justify-between pb-2 border-b border-slate-900/[0.06]">
                                <div className="text-[14px] font-bold text-[#141518]">
                                  步骤：{displayStepTitle}
                                </div>
                                <span className="text-[11.5px] text-[#94A3B8]">
                                  第 {selectedStepNum} 步
                                </span>
                              </div>

                              <div className="space-y-1">
                                <label className="block text-[12px] font-medium text-[#52525B]">
                                  步骤名称
                                </label>
                                <input
                                  type="text"
                                  value={selectedStep.title ?? ""}
                                  onChange={(e) =>
                                    updateStep(selectedStep.id, {
                                      title: e.target.value,
                                    })
                                  }
                                  placeholder={`步骤 ${selectedStepNum}（如：审查验证）`}
                                  className="w-full h-[35px] px-3 rounded-[8px] border border-slate-900/[0.1] bg-white text-[13px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#141518]"
                                />
                              </div>
                            </>
                          );
                        })()}

                        <div className="space-y-3">
                          <div className="space-y-1">
                            <label className="block text-[12px] font-medium text-[#52525B]">
                              执行成员
                            </label>
                            <AppSelect
                              value={selectedStep.agentId}
                              options={getAgentOptionsForValue(selectedStep.agentId)}
                              onChange={(val) =>
                                updateStep(selectedStep.id, { agentId: val })
                              }
                              placeholder="选择已就绪的 Agent"
                              ariaLabel="步骤执行成员"
                              menuMinWidth={260}
                            />
                          </div>

                          <div className="space-y-1">
                            <label className="block text-[12px] font-medium text-[#52525B]">
                              工作权限
                            </label>
                            <AppSelect
                              value={selectedStep.permission ?? "write"}
                              options={permissionSelectOptions}
                              onChange={(val) =>
                                updateStep(selectedStep.id, { permission: val })
                              }
                              ariaLabel="步骤工作权限"
                              menuMinWidth={260}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[12px] font-medium text-[#52525B]">
                            任务说明
                          </label>
                          <textarea
                            rows={3}
                            value={selectedStep.instruction ?? ""}
                            onChange={(e) =>
                              updateStep(selectedStep.id, {
                                instruction: e.target.value,
                              })
                            }
                            placeholder="例如：检查本次修改是否满足需求，指出具体文件和问题。"
                            className="w-full px-3 py-2 rounded-[8px] border border-slate-900/[0.1] bg-white text-[13px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#141518] resize-none leading-relaxed"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <div className="text-[12px] font-medium text-[#52525B]">
                            输入
                          </div>
                          <div className="space-y-1.5">
                            {STEP_INPUT_OPTIONS.map((opt) => {
                              const currentInputs =
                                selectedStep.inputs && selectedStep.inputs.length > 0
                                  ? selectedStep.inputs
                                  : (["objective", "upstream_results"] as TeamStepInputKind[]);
                              const checked = currentInputs.includes(opt.value);
                              return (
                                <label
                                  key={opt.value}
                                  className="flex items-center gap-2 text-[13px] text-[#27272A] cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      toggleStepInput(selectedStep, opt.value)
                                    }
                                    className="accent-[#141518]"
                                  />
                                  <span>{opt.label}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[12px] font-medium text-[#52525B]">
                            完成条件
                          </label>
                          <textarea
                            rows={2}
                            value={selectedStep.doneCriteria ?? ""}
                            onChange={(e) =>
                              updateStep(selectedStep.id, {
                                doneCriteria: e.target.value,
                              })
                            }
                            placeholder="例如：给出“通过”或“需修复”，附验证结果。"
                            className="w-full px-3 py-2 rounded-[8px] border border-slate-900/[0.1] bg-white text-[13px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#141518] resize-none leading-relaxed"
                          />
                        </div>

                        <div className="space-y-2 pt-1 border-t border-slate-900/[0.06]">
                          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[#52525B]">
                            <RotateCcw size={12.5} />
                            <span>需修复时</span>
                          </div>
                          <AppSelect
                            value={selectedStep.onRejectTargetStepId ?? ""}
                            options={[
                              {
                                value: "",
                                label: "不退回，直接继续",
                                description: "无论审查结果均继续下一步",
                              },
                              ...steps
                                .map((candidate, cIdx) => ({ candidate, cIdx }))
                                .filter(
                                  ({ candidate, cIdx }) =>
                                    candidate.id !== selectedStep.id &&
                                    cIdx <
                                      steps.findIndex(
                                        (s) => s.id === selectedStep.id
                                      )
                                )
                                .map(({ candidate, cIdx }) => ({
                                  value: candidate.id,
                                  label: `返回「${candidate.title?.trim() || `步骤 ${cIdx + 1}`}」`,
                                  description: agentName(candidate.agentId),
                                  icon: (
                                    <AgentLogo
                                      agentId={candidate.agentId}
                                      name={agentName(candidate.agentId)}
                                      size={15}
                                    />
                                  ),
                                })),
                            ]}
                            onChange={(val) =>
                              updateStep(selectedStep.id, {
                                onRejectTargetStepId: val || null,
                                maxRework:
                                  val && selectedStep.maxRework == null
                                    ? 2
                                    : selectedStep.maxRework,
                              })
                            }
                            ariaLabel="需修复时退回目标"
                          />

                          {selectedStep.onRejectTargetStepId && (
                            <div className="flex items-center gap-2 text-[12.5px] text-[#52525B]">
                              <span>最多返工</span>
                              <input
                                type="number"
                                min={1}
                                max={5}
                                value={selectedStep.maxRework ?? 2}
                                onChange={(e) =>
                                  updateStep(selectedStep.id, {
                                    maxRework: Math.max(
                                      1,
                                      Math.min(5, Number(e.target.value) || 1)
                                    ),
                                  })
                                }
                                className="w-14 h-7 px-2 rounded-[6px] border border-slate-900/[0.12] bg-white text-center font-semibold text-[#141518]"
                              />
                              <span>次</span>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Bottom Action Row */}
          <div className="ct-editor-actions pt-4 border-t border-slate-900/[0.08] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => navigate("/workflows")}
              className="ct-btn-secondary h-[38px] px-5 text-[13.5px] font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(false)}
              className="ct-btn-primary h-[38px] px-5 text-[13.5px] font-semibold"
            >
              {saving ? "保存中..." : "保存团队"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
