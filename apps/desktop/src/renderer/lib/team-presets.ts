import type {
  AgentWithStatus,
  TeamMemberConfig,
  TeamMemberPermission,
  TeamMemberRole,
  TeamStepInputKind,
  WorkflowDefinition,
  WorkflowStep,
} from "@codeteams/shared";
import { tr } from "./i18n";

export interface TeamRoleOption {
  value: TeamMemberRole;
  label: string;
  defaultPermission: TeamMemberPermission;
  placeholder: string;
}

export interface TeamPermissionOption {
  value: TeamMemberPermission;
  label: string;
  description: string;
}

export interface StepInputOption {
  value: TeamStepInputKind;
  label: string;
}

export const TEAM_ROLE_OPTIONS: Array<TeamRoleOption> = [
  {
    value: "implement",
    get label() {
      return tr("实现", "Implement");
    },
    defaultPermission: "write",
    get placeholder() {
      return tr(
        "擅长：后端接口、业务逻辑、页面开发",
        "Focus: backend APIs, business logic, UI development"
      );
    },
  },
  {
    value: "review",
    get label() {
      return tr("审查", "Review");
    },
    defaultPermission: "readonly",
    get placeholder() {
      return tr(
        "检查：正确性、异常处理、测试覆盖",
        "Checks: correctness, error handling, test coverage"
      );
    },
  },
  {
    value: "research",
    get label() {
      return tr("调研", "Research");
    },
    defaultPermission: "readonly",
    get placeholder() {
      return tr(
        "擅长：代码库分析、技术选型、定位根因",
        "Focus: codebase analysis, tech choices, root-cause investigation"
      );
    },
  },
  {
    value: "test",
    get label() {
      return tr("测试", "Test");
    },
    defaultPermission: "write",
    get placeholder() {
      return tr(
        "擅长：编写单测、回归验证、边界排查",
        "Focus: unit tests, regression verification, edge cases"
      );
    },
  },
  {
    value: "plan",
    get label() {
      return tr("规划", "Plan");
    },
    defaultPermission: "readonly",
    get placeholder() {
      return tr(
        "擅长：需求拆解、架构方案、接口设计",
        "Focus: requirement breakdown, architecture, API design"
      );
    },
  },
  {
    value: "custom",
    get label() {
      return tr("自定义", "Custom");
    },
    defaultPermission: "write",
    get placeholder() {
      return tr(
        "描述该成员的擅长领域或关注重点",
        "Describe this member's strengths or focus areas"
      );
    },
  },
];

export function getTeamRoleOptions(): TeamRoleOption[] {
  return TEAM_ROLE_OPTIONS.map((opt) => ({
    value: opt.value,
    label: opt.label,
    defaultPermission: opt.defaultPermission,
    placeholder: opt.placeholder,
  }));
}

export const TEAM_PERMISSION_OPTIONS: Array<TeamPermissionOption> = [
  {
    value: "write",
    get label() {
      return tr("允许修改文件", "Allow file edits");
    },
    get description() {
      return tr(
        "可读写工作区文件与执行开发命令",
        "Can read/write workspace files and run dev commands"
      );
    },
  },
  {
    value: "readonly",
    get label() {
      return tr("只读审查", "Read-only review");
    },
    get description() {
      return tr(
        "仅阅读代码与检查差异，禁止修改文件",
        "Read code and inspect diffs only; cannot modify files"
      );
    },
  },
];

export function getTeamPermissionOptions(): TeamPermissionOption[] {
  return TEAM_PERMISSION_OPTIONS.map((opt) => ({
    value: opt.value,
    label: opt.label,
    description: opt.description,
  }));
}

export const STEP_INPUT_OPTIONS: Array<StepInputOption> = [
  {
    value: "objective",
    get label() {
      return tr("用户需求", "User request");
    },
  },
  {
    value: "upstream_results",
    get label() {
      return tr("上游步骤的结果", "Upstream step outputs");
    },
  },
  {
    value: "git_diff",
    get label() {
      return tr("本次代码差异", "Current code diff");
    },
  },
];

export function getStepInputOptions(): StepInputOption[] {
  return STEP_INPUT_OPTIONS.map((opt) => ({
    value: opt.value,
    label: opt.label,
  }));
}

export function getRoleLabel(role: TeamMemberRole, roleLabel?: string): string {
  if (roleLabel?.trim()) return roleLabel.trim();
  return TEAM_ROLE_OPTIONS.find((r) => r.value === role)?.label ?? tr("成员", "Member");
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
      const leadName = agentName(def.lead.agentId);
      segments.push(tr(`负责人 ${leadName}`, `Lead ${leadName}`));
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
      segments.push(`${label} ${names.join(tr("、", ", "))}`);
    }
    if (segments.length > 0) return segments.join(" · ");
  }

  if (def.steps.length === 0) return tr("尚未配置成员", "No members configured");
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
      return tr(
        "多人独立检查，负责人汇总问题",
        "Multiple independent reviewers; lead consolidates findings"
      );
    }
    if (rules?.requireReview) {
      return rules.autoReworkOnReject
        ? tr(
            `按需分派任务，完成后进行独立审查（最多返工 ${rules.maxRework} 次）`,
            `Dispatches tasks on demand with independent review (up to ${rules.maxRework} rework rounds)`
          )
        : tr(
            "按需分派任务，完成后进行独立审查",
            "Dispatches tasks on demand with independent review"
          );
    }
    return tr(
      "负责人根据需求动态分派成员，简单问题可直接处理",
      "Lead dynamically dispatches members as needed and handles simple tasks directly"
    );
  }

  const hasRework = def.steps.some((s) => Boolean(s.onRejectTargetStepId));
  if (def.steps.length === 0) {
    return tr(
      "尚未添加固定流程步骤，点击「编辑」进行配置",
      "No fixed-flow steps yet. Click Edit to configure."
    );
  }
  return hasRework
    ? tr(
        `固定流程 · 共 ${def.steps.length} 个步骤（含审查退回返工规则）`,
        `Fixed flow · ${def.steps.length} steps (with review rework rules)`
      )
    : tr(
        `固定流程 · 按预设顺序依次执行 ${def.steps.length} 个步骤`,
        `Fixed flow · Runs ${def.steps.length} steps in preset order`
      );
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
      specialty: tr("后端接口、业务逻辑与功能实现", "Backend APIs, business logic, and feature implementation"),
      permission: "write",
    },
    {
      id: "member-review-1",
      agentId: review,
      role: "review",
      specialty: tr("正确性、异常处理与测试覆盖", "Correctness, error handling, and test coverage"),
      permission: "readonly",
    },
  ];
  const steps: WorkflowStep[] = [
    {
      id: "step-plan",
      agentId: lead,
      title: tr("分析需求", "Analyze Requirements"),
      role: "plan",
      permission: "readonly",
      instruction: tr(
        "拆解用户需求，明确修改范围、关键边界和验收标准。",
        "Break down user requirements and clarify change scope, key boundaries, and acceptance criteria."
      ),
      inputs: ["objective"],
      doneCriteria: tr(
        "输出清晰的实现方案与待修改文件清单。",
        "Output a clear implementation plan and list of files to modify."
      ),
      position: { x: 80, y: 180 },
    },
    {
      id: "step-impl",
      agentId: impl,
      memberId: "member-impl-1",
      title: tr("实现功能", "Implement Feature"),
      role: "implement",
      permission: "write",
      instruction: tr(
        "依据需求与分析方案完成代码实现与必要的测试补充。",
        "Complete code implementation and necessary tests based on requirements and plan."
      ),
      inputs: ["objective", "upstream_results"],
      doneCriteria: tr(
        "代码改动完整、构建与测试通过。",
        "Code changes are complete and build/tests pass."
      ),
      position: { x: 380, y: 180 },
    },
    {
      id: "step-review",
      agentId: review,
      memberId: "member-review-1",
      title: tr("审查验证", "Review & Verify"),
      role: "review",
      permission: "readonly",
      instruction: tr(
        "检查本次修改是否满足需求，指出具体文件和问题。",
        "Verify whether the changes satisfy the requirements, citing specific files and issues."
      ),
      inputs: ["objective", "upstream_results", "git_diff"],
      doneCriteria: tr(
        "给出“通过”或“需修复”，附验证结果。",
        'Provide a "Pass" or "Needs Fixes" verdict with verification results.'
      ),
      onRejectTargetStepId: "step-impl",
      maxRework: 2,
      position: { x: 680, y: 180 },
    },
    {
      id: "step-summary",
      agentId: lead,
      title: tr("负责人汇总", "Lead Summary"),
      role: "plan",
      permission: "write",
      instruction: tr(
        "整合改动摘要、审查结论与验证结果，向用户交付最终说明。",
        "Consolidate change summary, review findings, and verification results into a final delivery note."
      ),
      inputs: ["objective", "upstream_results", "git_diff"],
      doneCriteria: tr(
        "给出清晰的交付总结与任何残余风险。",
        "Deliver a clear summary and call out any residual risks."
      ),
      position: { x: 980, y: 180 },
    },
  ];
  return {
    name: tr("日常开发团队", "Daily Dev Team"),
    description: tr(
      "按需分派任务，完成后进行独立审查",
      "Dispatches tasks on demand with independent review"
    ),
    mode: "lead_dispatch",
    lead: {
      agentId: lead,
      summary: tr(
        "理解需求、分派任务、整合结果、向用户交付",
        "Understand requirements, dispatch tasks, integrate results, and deliver to the user"
      ),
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
      specialty: tr(
        "逻辑正确性、边界条件与回归风险",
        "Logic correctness, edge cases, and regression risks"
      ),
      permission: "readonly",
    },
    {
      id: "member-rev-2",
      agentId: review,
      role: "review",
      specialty: tr(
        "安全边界、异常处理与代码可维护性",
        "Security boundaries, error handling, and maintainability"
      ),
      permission: "readonly",
    },
  ];
  const steps: WorkflowStep[] = [
    {
      id: "step-rev-1",
      agentId: lead,
      memberId: "member-rev-1",
      title: tr("正确性审查", "Correctness Review"),
      role: "review",
      permission: "readonly",
      instruction: tr(
        "重点检查业务逻辑正确性、边界条件与潜在回归风险。",
        "Focus on business logic correctness, edge cases, and potential regressions."
      ),
      inputs: ["objective", "git_diff"],
      doneCriteria: tr(
        "列出具体文件、行号与修复建议。",
        "List specific files, line numbers, and fix recommendations."
      ),
      parallelGroupId: "review-group",
      position: { x: 100, y: 110 },
    },
    {
      id: "step-rev-2",
      agentId: review,
      memberId: "member-rev-2",
      title: tr("安全与异常审查", "Security & Error Handling Review"),
      role: "review",
      permission: "readonly",
      instruction: tr(
        "重点检查权限边界、错误处理、并发安全与性能隐患。",
        "Focus on permission boundaries, error handling, concurrency safety, and performance risks."
      ),
      inputs: ["objective", "git_diff"],
      doneCriteria: tr(
        "列出具体文件、行号与严重级别。",
        "List specific files, line numbers, and severity levels."
      ),
      parallelGroupId: "review-group",
      position: { x: 100, y: 270 },
    },
    {
      id: "step-rev-summary",
      agentId: reviewLead,
      title: tr("负责人汇总问题", "Lead Consolidates Findings"),
      role: "plan",
      permission: "readonly",
      instruction: tr(
        "合并多位审查成员的问题清单，去重并按优先级排序交付给用户。",
        "Merge findings from all reviewers, deduplicate, and deliver a prioritized list."
      ),
      inputs: ["objective", "upstream_results", "git_diff"],
      doneCriteria: tr(
        "输出结构化审查报告与修复优先级。",
        "Output a structured review report with fix priorities."
      ),
      position: { x: 420, y: 190 },
    },
  ];
  return {
    name: tr("代码审查团队", "Code Review Team"),
    description: tr(
      "多人独立检查，负责人汇总问题",
      "Multiple independent reviewers; lead consolidates findings"
    ),
    mode: "lead_dispatch",
    lead: {
      agentId: reviewLead,
      summary: tr(
        "分配审查视角、汇总去重问题、向用户交付审查结论",
        "Assign review angles, deduplicate findings, and deliver the review conclusion"
      ),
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
