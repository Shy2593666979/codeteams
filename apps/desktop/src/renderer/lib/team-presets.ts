import type {
  AgentWithStatus,
  TeamMemberConfig,
  TeamMemberPermission,
  TeamMemberRole,
  TeamStepInputKind,
  WorkflowDefinition,
  WorkflowStep,
} from "@codeteams/shared";

export const TEAM_ROLE_OPTIONS: Array<{
  value: TeamMemberRole;
  label: string;
  defaultPermission: TeamMemberPermission;
  placeholder: string;
}> = [
  {
    value: "implement",
    label: "实现",
    defaultPermission: "write",
    placeholder: "擅长：后端接口、业务逻辑、页面开发",
  },
  {
    value: "review",
    label: "审查",
    defaultPermission: "readonly",
    placeholder: "检查：正确性、异常处理、测试覆盖",
  },
  {
    value: "research",
    label: "调研",
    defaultPermission: "readonly",
    placeholder: "擅长：代码库分析、技术选型、定位根因",
  },
  {
    value: "test",
    label: "测试",
    defaultPermission: "write",
    placeholder: "擅长：编写单测、回归验证、边界排查",
  },
  {
    value: "plan",
    label: "规划",
    defaultPermission: "readonly",
    placeholder: "擅长：需求拆解、架构方案、接口设计",
  },
  {
    value: "custom",
    label: "自定义",
    defaultPermission: "write",
    placeholder: "描述该成员的擅长领域或关注重点",
  },
];

export const TEAM_PERMISSION_OPTIONS: Array<{
  value: TeamMemberPermission;
  label: string;
  description: string;
}> = [
  {
    value: "write",
    label: "允许修改文件",
    description: "可读写工作区文件与执行开发命令",
  },
  {
    value: "readonly",
    label: "只读审查",
    description: "仅阅读代码与检查差异，禁止修改文件",
  },
];

export const STEP_INPUT_OPTIONS: Array<{
  value: TeamStepInputKind;
  label: string;
}> = [
  { value: "objective", label: "用户需求" },
  { value: "upstream_results", label: "上游步骤的结果" },
  { value: "git_diff", label: "本次代码差异" },
];

export function getRoleLabel(role: TeamMemberRole, roleLabel?: string): string {
  if (roleLabel?.trim()) return roleLabel.trim();
  return TEAM_ROLE_OPTIONS.find((r) => r.value === role)?.label ?? "成员";
}

export function getTeamMode(def: WorkflowDefinition): "lead_dispatch" | "fixed_flow" {
  return def.mode === "lead_dispatch" ? "lead_dispatch" : "fixed_flow";
}

export function getTeamAgentIds(def: WorkflowDefinition): string[] {
  const seen = new Set<string>();
  const add = (id?: string | null) => {
    if (id && !seen.has(id)) seen.add(id);
  };
  add(def.lead?.agentId);
  for (const m of def.members ?? []) add(m.agentId);
  for (const s of def.steps ?? []) add(s.agentId);
  return [...seen];
}

export function summarizeTeamRoles(
  def: WorkflowDefinition,
  agentName: (agentId: string) => string
): string {
  if (def.lead || (def.members && def.members.length > 0)) {
    const segments: string[] = [];
    if (def.lead?.agentId) {
      segments.push(`负责人 ${agentName(def.lead.agentId)}`);
    }
    const grouped = new Map<string, string[]>();
    for (const m of def.members ?? []) {
      const label = getRoleLabel(m.role, m.roleLabel);
      const list = grouped.get(label) ?? [];
      const name = agentName(m.agentId);
      if (!list.includes(name)) list.push(name);
      grouped.set(label, list);
    }
    for (const [label, names] of grouped) {
      segments.push(`${label} ${names.join("、")}`);
    }
    if (segments.length > 0) return segments.join(" · ");
  }

  if (def.steps.length === 0) return "尚未配置成员";
  return def.steps.map((s) => agentName(s.agentId)).join(" → ");
}

export function summarizeTeamStrategy(def: WorkflowDefinition): string {
  if (def.description?.trim()) return def.description.trim();
  const mode = getTeamMode(def);
  if (mode === "lead_dispatch") {
    const rules = def.completionRules;
    const hasOnlyReviewers =
      (def.members?.length ?? 0) > 0 &&
      (def.members ?? []).every((m) => m.role === "review");
    if (hasOnlyReviewers) {
      return "多人独立检查，负责人汇总问题";
    }
    if (rules?.requireReview) {
      return rules.autoReworkOnReject
        ? `按需分派任务，完成后进行独立审查（最多返工 ${rules.maxRework} 次）`
        : "按需分派任务，完成后进行独立审查";
    }
    return "负责人根据需求动态分派成员，简单问题可直接处理";
  }

  const hasRework = def.steps.some((s) => Boolean(s.onRejectTargetStepId));
  if (def.steps.length === 0) {
    return "尚未添加固定流程步骤，点击「编辑」进行配置";
  }
  return hasRework
    ? `固定流程 · 共 ${def.steps.length} 个步骤（含审查退回返工规则）`
    : `固定流程 · 按预设顺序依次执行 ${def.steps.length} 个步骤`;
}

export function isAgentReady(agent: AgentWithStatus): boolean {
  return (
    (agent.status.installState === "installed" || Boolean(agent.custom)) &&
    agent.verification === "verified" &&
    !agent.status.lastError &&
    agent.status.authState !== "auth_required"
  );
}

/**
 * Picks preferred READY agents cleanly when generating starter team templates.
 */
export function pickStarterAgents(agents: AgentWithStatus[]): {
  lead: string;
  impl: string;
  review: string;
} {
  const ready = agents.filter(isAgentReady);
  const readyAllowed = ready.filter((a) => a.automationPolicy !== "restricted");
  const pool =
    readyAllowed.length > 0
      ? readyAllowed
      : ready.length > 0
        ? ready
        : agents.filter((a) => a.automationPolicy !== "restricted");
  const fallbackPool = pool.length > 0 ? pool : agents;
  const pick = (preferred: string[], fallbackIdx: number): string => {
    for (const id of preferred) {
      if (fallbackPool.some((a) => a.id === id)) return id;
    }
    return fallbackPool[fallbackIdx % Math.max(1, fallbackPool.length)]?.id ?? "";
  };
  const lead = pick(["codex", "claude-code", "antigravity", "gemini-cli"], 0);
  const impl = pick(
    ["claude-code", "codex", "cursor-agent", "antigravity"].filter((x) => x !== lead),
    1
  );
  const review = pick(
    ["antigravity", "gemini-cli", "codex", "claude-code"].filter(
      (x) => x !== lead && x !== impl
    ),
    2
  );
  return { lead, impl: impl || lead, review: review || impl || lead };
}

export function buildDailyDevTeamPreset(agents: AgentWithStatus[]): Omit<WorkflowDefinition, "schemaVersion" | "id"> {
  const { lead, impl, review } = pickStarterAgents(agents);
  const members: TeamMemberConfig[] = [
    {
      id: "member-impl-1",
      agentId: impl,
      role: "implement",
      specialty: "后端接口、业务逻辑与功能实现",
      permission: "write",
    },
    {
      id: "member-review-1",
      agentId: review,
      role: "review",
      specialty: "正确性、异常处理与测试覆盖",
      permission: "readonly",
    },
  ];
  const steps: WorkflowStep[] = [
    {
      id: "step-plan",
      agentId: lead,
      title: "分析需求",
      role: "plan",
      permission: "readonly",
      instruction: "拆解用户需求，明确修改范围、关键边界和验收标准。",
      inputs: ["objective"],
      doneCriteria: "输出清晰的实现方案与待修改文件清单。",
      position: { x: 80, y: 180 },
    },
    {
      id: "step-impl",
      agentId: impl,
      memberId: "member-impl-1",
      title: "实现功能",
      role: "implement",
      permission: "write",
      instruction: "依据需求与分析方案完成代码实现与必要的测试补充。",
      inputs: ["objective", "upstream_results"],
      doneCriteria: "代码改动完整、构建与测试通过。",
      position: { x: 380, y: 180 },
    },
    {
      id: "step-review",
      agentId: review,
      memberId: "member-review-1",
      title: "审查验证",
      role: "review",
      permission: "readonly",
      instruction: "检查本次修改是否满足需求，指出具体文件和问题。",
      inputs: ["objective", "upstream_results", "git_diff"],
      doneCriteria: "给出“通过”或“需修复”，附验证结果。",
      onRejectTargetStepId: "step-impl",
      maxRework: 2,
      position: { x: 680, y: 180 },
    },
    {
      id: "step-summary",
      agentId: lead,
      title: "负责人汇总",
      role: "plan",
      permission: "write",
      instruction: "整合改动摘要、审查结论与验证结果，向用户交付最终说明。",
      inputs: ["objective", "upstream_results", "git_diff"],
      doneCriteria: "给出清晰的交付总结与任何残余风险。",
      position: { x: 980, y: 180 },
    },
  ];
  return {
    name: "日常开发团队",
    description: "按需分派任务，完成后进行独立审查",
    mode: "lead_dispatch",
    lead: {
      agentId: lead,
      summary: "理解需求、分派任务、整合结果、向用户交付",
    },
    members,
    completionRules: {
      requireReview: true,
      autoReworkOnReject: true,
      maxRework: 2,
    },
    executionPolicy: "single_writer_parallel_read",
    steps,
  };
}

export function buildCodeReviewTeamPreset(agents: AgentWithStatus[]): Omit<WorkflowDefinition, "schemaVersion" | "id"> {
  const { lead, impl, review } = pickStarterAgents(agents);
  const reviewLead = impl;
  const members: TeamMemberConfig[] = [
    {
      id: "member-rev-1",
      agentId: lead,
      role: "review",
      specialty: "逻辑正确性、边界条件与回归风险",
      permission: "readonly",
    },
    {
      id: "member-rev-2",
      agentId: review,
      role: "review",
      specialty: "安全边界、异常处理与代码可维护性",
      permission: "readonly",
    },
  ];
  const steps: WorkflowStep[] = [
    {
      id: "step-rev-1",
      agentId: lead,
      memberId: "member-rev-1",
      title: "正确性审查",
      role: "review",
      permission: "readonly",
      instruction: "重点检查业务逻辑正确性、边界条件与潜在回归风险。",
      inputs: ["objective", "git_diff"],
      doneCriteria: "列出具体文件、行号与修复建议。",
      parallelGroupId: "review-group",
      position: { x: 100, y: 110 },
    },
    {
      id: "step-rev-2",
      agentId: review,
      memberId: "member-rev-2",
      title: "安全与异常审查",
      role: "review",
      permission: "readonly",
      instruction: "重点检查权限边界、错误处理、并发安全与性能隐患。",
      inputs: ["objective", "git_diff"],
      doneCriteria: "列出具体文件、行号与严重级别。",
      parallelGroupId: "review-group",
      position: { x: 100, y: 270 },
    },
    {
      id: "step-rev-summary",
      agentId: reviewLead,
      title: "负责人汇总问题",
      role: "plan",
      permission: "readonly",
      instruction: "合并多位审查成员的问题清单，去重并按优先级排序交付给用户。",
      inputs: ["objective", "upstream_results", "git_diff"],
      doneCriteria: "输出结构化审查报告与修复优先级。",
      position: { x: 420, y: 190 },
    },
  ];
  return {
    name: "代码审查团队",
    description: "多人独立检查，负责人汇总问题",
    mode: "lead_dispatch",
    lead: {
      agentId: reviewLead,
      summary: "分配审查视角、汇总去重问题、向用户交付审查结论",
    },
    members,
    completionRules: {
      requireReview: true,
      autoReworkOnReject: false,
      maxRework: 0,
    },
    executionPolicy: "single_writer_parallel_read",
    steps,
  };
}
