import type {
  AgentWithStatus,
  CollaborationIntent,
  ControlActionKind,
  ExecutionPreview,
  ExecutionPreviewTask,
  MemberConstraint,
  RouteDecision,
  TeamMemberIdentity,
  TeamSnapshot,
  WorkflowRecord,
} from "@codeteams/shared";

// ============================================================================
// Intent Router (Section 2 & 5)
// - Zero-LLM deterministic routing for Ask, Fan-out, Chain, Review, Mission, Control
// - Simple by default: single Ask / single @agent goes straight to existing path
// - Explicit user constraints > team policy > availability > inference
// - Never silently substitutes an explicitly required unavailable agent (A17)
// ============================================================================

const AGENT_ALIAS_MAP: Array<{ aliases: string[]; matchers: string[] }> = [
  { aliases: ["codex"], matchers: ["codex"] },
  { aliases: ["cc", "claude", "claude-code", "claudecode"], matchers: ["claude"] },
  { aliases: ["agy", "antigravity"], matchers: ["antigravity", "agy"] },
  { aliases: ["codebuddy", "workbuddy", "workbuddy-code"], matchers: ["workbuddy", "codebuddy"] },
  { aliases: ["cursor"], matchers: ["cursor"] },
  { aliases: ["gemini", "gemini-cli"], matchers: ["gemini"] },
  { aliases: ["iflow"], matchers: ["iflow"] },
  { aliases: ["qoder"], matchers: ["qoder"] },
];

export function isAgentAvailableForTeam(agent: AgentWithStatus): boolean {
  const installed =
    agent.status.installState === "installed" ||
    agent.status.installState === "via_npx";
  return (
    installed &&
    agent.verification === "verified" &&
    agent.status.authState !== "auth_required"
  );
}

function resolveAliasToAgent(
  token: string,
  agents: AgentWithStatus[]
): AgentWithStatus | null {
  const lower = token.trim().toLowerCase();
  if (!lower) return null;

  // Direct ID or exact name match
  const exact = agents.find(
    (a) => a.id.toLowerCase() === lower || a.name.toLowerCase() === lower
  );
  if (exact) return exact;

  for (const entry of AGENT_ALIAS_MAP) {
    if (entry.aliases.includes(lower)) {
      const hit = agents.find((a) =>
        entry.matchers.some(
          (m) => a.id.toLowerCase().includes(m) || a.name.toLowerCase().includes(m)
        )
      );
      if (hit) return hit;
    }
  }
  return null;
}

function inferRoleFromClause(clause: string): {
  role: string;
  permission: "write" | "readonly";
} {
  const c = clause.toLowerCase();
  if (/(只审查|仅审查|不要修改|只读|review|审查|审核|复核|把关|检查|code\s*review)/i.test(c)) {
    return { role: "reviewer", permission: "readonly" };
  }
  if (/(验证|测试|验收|qa|verify|test)/i.test(c)) {
    return { role: "verifier", permission: "readonly" };
  }
  // Execution phrases like "执行计划 / 按计划实现 / 写代码 / 实现功能 / 干活" must resolve to developer, not planner
  if (
    !/(执行计划|按计划|执行任务|写代码|实现代码|开发实现|落实|落地实现|干活|动手)/i.test(c) &&
    /(\bplan\b|planner|manager|lead|leader|\bpm\b|负责人|经理|主管|统筹|规划|计划书|制定计划|出计划|做计划|拆解|安排|协调|指挥)/i.test(
      c
    )
  ) {
    return { role: "planner", permission: "readonly" };
  }
  if (/(文档|设计|方案|readme|契约|规范|doc|spec|design)/i.test(c)) {
    return { role: "writer", permission: "write" };
  }
  if (/(分析|调研|解释|研究|建议|评估|比较|对比|why|how|explain|analyze)/i.test(c)) {
    return { role: "researcher", permission: "readonly" };
  }
  if (/(前端|ui|页面|样式|frontend)/i.test(c)) {
    return { role: "frontend", permission: "write" };
  }
  if (/(后端|接口|服务|数据库|api|backend)/i.test(c)) {
    return { role: "backend", permission: "write" };
  }
  return { role: "developer", permission: "write" };
}

function detectControlIntent(
  input: string,
  agents: AgentWithStatus[],
  activeRunId?: string
): { action: ControlActionKind; targetAgentRef?: string } | null {
  if (!activeRunId) return null;
  const trimmed = input.trim();
  if (/^(暂停|pause)(\s|！|!|。|$)/i.test(trimmed)) {
    return { action: "pause" };
  }
  if (/^(继续执行|恢复|resume)(\s|！|!|。|$)/i.test(trimmed)) {
    return { action: "resume" };
  }
  if (/^(取消|停止|abort|cancel)(\s|！|!|。|$)/i.test(trimmed)) {
    return { action: "cancel" };
  }
  if (/(我来接管|人工接管|接管工作区|takeover)/i.test(trimmed)) {
    return { action: "takeover" };
  }
  const reassignMatch = trimmed.match(
    /(?:让|交给|换成|改由)\s*@?([a-zA-Z0-9_-]+)\s*(?:接手|负责|接管)/i
  );
  if (reassignMatch?.[1]) {
    const resolved = resolveAliasToAgent(reassignMatch[1], agents);
    return {
      action: "reassign",
      targetAgentRef: resolved?.id ?? reassignMatch[1].toLowerCase(),
    };
  }
  if (
    /(先不做|不要改|保持.*兼容|接口不能变|调整目标|变更约束)/i.test(trimmed)
  ) {
    return { action: "update_goal" };
  }
  return null;
}

interface ParsedMentionedClause {
  agentToken: string;
  agent: AgentWithStatus | null;
  clause: string;
  role: string;
  permission: "write" | "readonly";
  orderIndex: number;
}

function extractExplicitAssignments(
  input: string,
  agents: AgentWithStatus[]
): {
  explicitTeamTag: boolean;
  clauses: ParsedMentionedClause[];
  mentionedAgents: Array<{ token: string; agent: AgentWithStatus | null }>;
  hasSlashAmbiguity: boolean;
} {
  const explicitTeamTag = /@team\b/i.test(input);
  const knownTokens = new Set<string>();
  for (const a of agents) {
    knownTokens.add(a.id.toLowerCase());
    knownTokens.add(a.name.toLowerCase());
  }
  for (const entry of AGENT_ALIAS_MAP) {
    for (const al of entry.aliases) knownTokens.add(al);
  }

  // Detect ambiguous slash notation like "Codex/CC 干活"
  const slashMatch = input.match(
    /\b(codex|cc|claude|agy|antigravity|codebuddy|workbuddy|cursor|gemini)\s*\/\s*(codex|cc|claude|agy|antigravity|codebuddy|workbuddy|cursor|gemini)\b/i
  );
  const hasSlashAmbiguity = Boolean(slashMatch);

  // Split into natural clauses by Chinese/English punctuation, arrows, and inline @mentions
  const rawClauses = input
    .split(/(?=@[a-zA-Z0-9_-]+)|[，,；;。\n]|->|→|然后再|然后|接着|最后/)
    .map((s) => s.trim())
    .filter(Boolean);

  const clauses: ParsedMentionedClause[] = [];
  const seenMentionOrder: Array<{ token: string; agent: AgentWithStatus | null }> = [];
  const seenKeys = new Set<string>();

  const pushMention = (token: string, agent: AgentWithStatus | null) => {
    const key = agent?.id ?? token.toLowerCase();
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      seenMentionOrder.push({ token, agent });
    }
  };

  // Scan @mentions globally first
  for (const m of input.matchAll(/@([a-zA-Z0-9_-]+)/g)) {
    const tok = m[1]!;
    if (tok.toLowerCase() === "team") continue;
    const resolved = resolveAliasToAgent(tok, agents);
    if (resolved || knownTokens.has(tok.toLowerCase())) {
      pushMention(tok, resolved);
    }
  }

  // Scan clause-level role assignments (e.g. "AGY 写文档，Codex 做后端，CodeBuddy 验证")
  const tokenPattern =
    /(?:@)?\b(codex|claude-code|claude|cc|antigravity|agy|workbuddy-code|workbuddy|codebuddy|cursor|gemini-cli|gemini|iflow|qoder)\b/gi;

  rawClauses.forEach((clause, idx) => {
    const matches = [...clause.matchAll(tokenPattern)];
    if (matches.length === 0) return;
    const inferred = inferRoleFromClause(clause);
    for (const m of matches) {
      const tok = m[1]!;
      const resolved = resolveAliasToAgent(tok, agents);
      pushMention(tok, resolved);
      clauses.push({
        agentToken: tok,
        agent: resolved,
        clause,
        role: inferred.role,
        permission: inferred.permission,
        orderIndex: idx,
      });
    }
  });

  return {
    explicitTeamTag,
    clauses,
    mentionedAgents: seenMentionOrder,
    hasSlashAmbiguity,
  };
}

export function buildTeamSnapshotFromWorkflow(
  workflow: WorkflowRecord | null | undefined,
  agents: AgentWithStatus[],
  fallbackName = "临时协作团队"
): TeamSnapshot {
  const readyAgents = agents.filter(isAgentAvailableForTeam);
  const nameOf = (id: string) =>
    agents.find((a) => a.id === id)?.name ?? id;

  if (workflow) {
    const def = workflow.definition;
    const members: TeamMemberIdentity[] = [];
    const leadAgentId = def.lead?.agentId ?? def.steps[0]?.agentId;
    let leaderMemberId: string | undefined;

    if (leadAgentId) {
      leaderMemberId = "leader";
      members.push({
        id: "leader",
        name: `${nameOf(leadAgentId)}（负责人）`,
        agentRef: leadAgentId,
        role: "leader",
        instructions: "理解需求、规划与分派任务、整合结果并向用户交付",
        skills: ["planning", "synthesis"],
        permission: "write",
        maxConcurrency: 1,
      });
    }

    if (def.members && def.members.length > 0) {
      for (const m of def.members) {
        members.push({
          id: m.id,
          name: m.roleLabel?.trim() || `${nameOf(m.agentId)}（${m.role}）`,
          agentRef: m.agentId,
          role:
            m.role === "implement"
              ? "developer"
              : m.role === "review"
                ? "reviewer"
                : m.role === "test"
                  ? "verifier"
                  : m.role,
          instructions: m.specialty ?? "",
          skills: m.specialty ? [m.specialty] : [],
          permission: m.permission,
          maxConcurrency: 1,
        });
      }
    } else if (def.steps.length > 0) {
      def.steps.forEach((step, idx) => {
        members.push({
          id: step.memberId || `step-member-${idx + 1}`,
          name: step.title?.trim() || `${nameOf(step.agentId)}`,
          agentRef: step.agentId,
          role:
            step.role === "review"
              ? "reviewer"
              : step.role === "test"
                ? "verifier"
                : step.role === "research"
                  ? "researcher"
                  : "developer",
          instructions: step.instruction ?? "",
          skills: [],
          permission: step.permission ?? "write",
          maxConcurrency: 1,
        });
      });
    }

    return {
      id: workflow.id,
      name: workflow.name,
      members,
      leaderMemberId,
      policy: {
        maxParallelTasks:
          def.executionPolicy === "isolated_worktrees" ? 3 : 2,
        maxAttemptsPerTask: 2,
        maxPlanRevisions: 3,
        maxTotalTasks: 24,
        maxTurns: 60,
        maxConsultRounds: 6,
        fallback: "never",
        approval: "supervised",
        independentReview: def.completionRules?.requireReview ?? true,
      },
    };
  }

  // Ad-hoc team built from available ready agents
  const pool = readyAgents.length > 0 ? readyAgents : agents.slice(0, 3);
  const members: TeamMemberIdentity[] = pool.map((a) => ({
    id: `member-${a.id}`,
    name: a.name,
    agentRef: a.id,
    role: "developer",
    instructions: "",
    skills: [],
    permission: "write",
    maxConcurrency: 1,
  }));

  return {
    id: "adhoc-team",
    name: fallbackName,
    members,
    leaderMemberId: members[0]?.id,
    policy: {
      maxParallelTasks: 3,
      maxAttemptsPerTask: 2,
      maxPlanRevisions: 3,
      maxTotalTasks: 24,
      maxTurns: 60,
      maxConsultRounds: 6,
      fallback: "never",
      approval: "supervised",
      independentReview: false,
    },
  };
}

export function routeCollaborationIntent(params: {
  input: string;
  agents: AgentWithStatus[];
  workflow?: WorkflowRecord | null;
  workflows?: WorkflowRecord[];
  selectedAgentId?: string | null;
  activeRunId?: string;
  teamMode?: boolean;
}): RouteDecision {
  const input = params.input.trim();
  const { agents, selectedAgentId, activeRunId, teamMode = false } = params;

  // Resolve `@WorkflowName` mention if present (e.g. `@日常开发团队`)
  let workflow = params.workflow ?? null;
  if (!workflow && params.workflows && params.workflows.length > 0) {
    const mentionTokens = [...input.matchAll(/@([^\s@]+)/g)].map((m) =>
      m[1]!.toLowerCase()
    );
    for (const tok of mentionTokens) {
      const hit = params.workflows.find(
        (wf) =>
          wf.name.toLowerCase() === tok ||
          wf.name.replace(/\s+/g, "").toLowerCase() === tok
      );
      if (hit) {
        workflow = hit;
        break;
      }
    }
  }

  // 1. Control intent on an existing active Run takes highest priority after safety
  const controlHit = detectControlIntent(input, agents, activeRunId);
  if (controlHit && activeRunId) {
    const intent: CollaborationIntent = {
      kind: "control",
      objective: input,
      strategy: "direct",
      memberConstraints: controlHit.targetAgentRef
        ? [
            {
              agentRef: controlHit.targetAgentRef,
              binding: "required",
              permission: "write",
            },
          ]
        : [],
      requiredOrder: [],
      allowedEffects: ["control"],
      needsPlanning: false,
      needsApproval: false,
      relatedRunId: activeRunId,
      controlAction: controlHit.action,
      controlTargetAgentRef: controlHit.targetAgentRef,
      unavailableRequiredAgents: [],
    };
    return {
      mode: "control_existing",
      intent,
      reason: `识别为对当前团队运行（${activeRunId}）的控制指令：${controlHit.action}`,
    };
  }

  const parsed = extractExplicitAssignments(input, agents);
  if (teamMode && !workflow) {
    const named = new Set([...input.matchAll(/@([a-zA-Z0-9_-]+)/g)].map(match => {
      const token = match[1]!.toLowerCase();
      return resolveAliasToAgent(token, agents)?.id ?? token;
    }));
    const recipients = parsed.mentionedAgents.filter(item => named.has(item.agent?.id ?? item.token.toLowerCase()));
    if (recipients.length) parsed.mentionedAgents = recipients;
  }
  const withoutMentions = input
    .replace(/@[^\s@，,、；;。：:）)\]】]+/g, "")
    .replace(/^[\s,，=]+|[\s,，=]+$/g, "");
  const isGreeting = /^(?:(?:你们|大家|各位)\s*)?(?:你好|你们好|您好|哈[喽啰]|嗨|在吗|都在吗|hi|hello|hey)[\s，,。！？!?~～]*$/i.test(withoutMentions);
  const isReadOnlyQuestion = isGreeting ||
    /(为什么|怎么工作|解释|说明|分析|是什么|什么框架|什么版本|区别|原理|建议|对比|分别|只审查|不要修改|只读|\?|？)/i.test(
      input
    ) &&
    !/(实现|编写|修改|重构|新增|增加|开发|修复|改造|写文档|写\s*README|写方案)/i.test(
      input
    );
  const isFanoutAsk =
    parsed.mentionedAgents.length >= 2 &&
    /(分别|各自|对比|比较|多方|不同意见|各自给出|分别分析)/i.test(input);
  const isExplicitReviewOnly =
    /(只审查|仅审查|不要修改代码|只检查|审查刚才|review\s+only)/i.test(input);
  const isComplexMission =
    parsed.explicitTeamTag ||
    /(架构改造|插件化|性能优化到.*生产|端到端实现|完整实现.*系统|重构整个)/i.test(
      input
    );

  // Check availability of all explicitly required agents (Invariant A17: NEVER silently substitute)
  const unavailableRequiredAgents: string[] = [];
  for (const m of parsed.mentionedAgents) {
    if (!m.agent || !isAgentAvailableForTeam(m.agent)) {
      unavailableRequiredAgents.push(m.agent?.name ?? m.token);
    }
  }

  if (unavailableRequiredAgents.length > 0) {
    const intent: CollaborationIntent = {
      kind: isReadOnlyQuestion ? "ask" : "task",
      objective: input,
      strategy: parsed.mentionedAgents.length >= 2 ? "chain" : "direct",
      memberConstraints: parsed.mentionedAgents.map((m) => ({
        agentRef: m.agent?.id ?? m.token,
        binding: "required",
        permission: isReadOnlyQuestion ? "readonly" : "write",
      })),
      requiredOrder: [],
      allowedEffects: isReadOnlyQuestion ? ["read"] : ["read", "write"],
      needsPlanning: false,
      needsApproval: false,
      unavailableRequiredAgents,
    };
    return {
      mode: "blocked",
      intent,
      reason: `明确指定的 Agent 不可用或未就绪：${unavailableRequiredAgents.join("、")}。为避免擅自替换成员，请先在 Agents 页面完成安装/登录或调整指定成员。`,
    };
  }

  const temporaryTeam = teamMode && !workflow && parsed.mentionedAgents.length >= 2;
  const isSharedSimpleQuestion =
    /(?:什么框架|什么语言|什么版本|是什么|几点|多少|怎么运行|如何启动)[^，,；;。\n]*$/u.test(withoutMentions) &&
    parsed.clauses.filter(clause => /^@/.test(clause.clause) && clause.clause.replace(/^@[a-zA-Z0-9_-]+[\s,，]*/, "").trim()).length <= 1;
  const mayEdit =
    !/(?:不要|无需|禁止|不必|不用)(?:直接)?(?:修改|写入|改动|改代码)|只读|只审查/u.test(input) &&
    /实现|编写|修改|改好|重构|新增|开发|修复|改造|写代码|写文档|落地|优化(?:一下|这个|现有)|implement|refactor/i.test(input);
  const directIndependent = temporaryTeam && !mayEdit && (isGreeting || isSharedSimpleQuestion);
  if (temporaryTeam && !directIndependent) {
    const intent: CollaborationIntent = {
      kind: "task",
      objective: input,
      strategy: "chain",
      memberConstraints: parsed.mentionedAgents.map(({ agent }) => ({
        agentRef: agent!.id,
        memberId: `member-${agent!.id}`,
        binding: "required",
        permission: mayEdit ? "write" : "readonly",
      })),
      requiredOrder: [],
      allowedEffects: mayEdit ? ["read", "write"] : ["read"],
      needsPlanning: true,
      needsApproval: parsed.hasSlashAmbiguity,
      unavailableRequiredAgents: [],
    };
    return {
      mode: "team_runtime",
      intent,
      preview: {
        intent, teamName: "临时协作",
        summary: "由负责人安排点名成员的任务和依赖关系。",
        tasks: [],
        requiresConfirmation: parsed.hasSlashAmbiguity,
        warnings: parsed.hasSlashAmbiguity ? ["检测到斜杠写法，请确认点名的成员是否都需要参与。"] : [],
        estimatedWriteScope: mayEdit ? ["*"] : [],
      },
      reason: "由负责人为本轮点名成员生成任务图。",
    };
  }

  // 2. Simple Ask / Single @agent Direct -> ALWAYS reuse existing direct fast path when not in explicit Team Mode (A01)
  if (
    !workflow &&
    !parsed.explicitTeamTag &&
    !isComplexMission &&
    parsed.mentionedAgents.length <= 1 &&
    !isExplicitReviewOnly &&
    (!teamMode || parsed.mentionedAgents.length === 1)
  ) {
    const explicitOne = parsed.mentionedAgents[0]?.agent ?? null;
    const targetAgentId = explicitOne?.id ?? selectedAgentId ?? undefined;
    const intent: CollaborationIntent = {
      kind: isReadOnlyQuestion ? "ask" : "task",
      objective: input,
      strategy: "direct",
      memberConstraints: targetAgentId
        ? [
            {
              agentRef: targetAgentId,
              binding: explicitOne ? "required" : "preferred",
              permission: isReadOnlyQuestion ? "readonly" : "write",
            },
          ]
        : [],
      requiredOrder: [],
      allowedEffects: isReadOnlyQuestion ? ["read"] : ["read", "write"],
      needsPlanning: false,
      needsApproval: false,
      unavailableRequiredAgents: [],
    };
    if (teamMode && explicitOne) {
      return {
        mode: "team_runtime",
        intent,
        directAgentId: explicitOne.id,
        preview: {
          intent,
          teamName: `${explicitOne.name} 协作任务`,
          summary: `由 ${explicitOne.name} 直接回复本次消息。`,
          tasks: [
            {
              id: `direct-${explicitOne.id}`,
              title: isReadOnlyQuestion
                ? `${explicitOne.name}：直接回复`
                : `${explicitOne.name}：直接执行`,
              objective: isReadOnlyQuestion
                ? `直接自然回复用户消息，不需要额外复核或团队分工说明：${input}`
                : input,
              role: isReadOnlyQuestion ? "researcher" : "developer",
              executorKind: "agent",
              memberId: `member-${explicitOne.id}`,
              agentRef: explicitOne.id,
              binding: "required",
              dependencies: [],
              permission: isReadOnlyQuestion ? "readonly" : "write",
              writeScope: isReadOnlyQuestion ? [] : ["*"],
              acceptanceCriteria: isReadOnlyQuestion
                ? ["直接回答用户"]
                : ["输出明确结果与事实依据"],
            },
          ],
          requiresConfirmation: false,
          warnings: [],
          estimatedWriteScope: isReadOnlyQuestion ? [] : ["*"],
        },
        reason: `团队模式下指定由 @${explicitOne.name} 执行。`,
      };
    }
    return {
      mode: "direct_existing",
      intent,
      directAgentId: targetAgentId,
      reason: isReadOnlyQuestion
        ? "简单问答，走现有单 Agent 只读直达路径（零额外编排开销）。"
        : "单 Agent 明确任务，走现有直达路径。",
    };
  }

  // 3. Multi-agent Fan-out / Compare Ask (A02)
  if (directIndependent || isFanoutAsk && !(teamMode && workflow)) {
    const constraints: MemberConstraint[] = parsed.mentionedAgents.map((m) => ({
      agentRef: m.agent!.id,
      roleHint: "researcher",
      binding: "required",
      permission: "readonly",
      taskSummary: `独立分析：${input}`,
    }));
    const tasks: ExecutionPreviewTask[] = constraints.map((c, idx) => {
      const aName = agents.find((a) => a.id === c.agentRef)?.name ?? c.agentRef;
      return {
        id: `analyze-${idx + 1}`,
        title: `${aName} 独立分析`,
        objective: isGreeting || isSharedSimpleQuestion ? `直接回答这条消息：${input}` : `请独立分析用户问题并给出代码/事实依据：${input}`,
        role: "researcher",
        executorKind: "agent",
        memberId: `member-${c.agentRef}`,
        agentRef: c.agentRef,
        binding: "required",
        dependencies: [],
        permission: "readonly",
        writeScope: [],
        acceptanceCriteria: isGreeting || isSharedSimpleQuestion ? ["直接回答用户"] : ["引用具体代码位置或事实证据", "独立给出结论，不受其他成员污染"],
      };
    });
    const intent: CollaborationIntent = {
      kind: "ask",
      objective: input,
      strategy: "fanout",
      memberConstraints: constraints,
      requiredOrder: [],
      allowedEffects: ["read"],
      needsPlanning: false,
      needsApproval: false,
      unavailableRequiredAgents: [],
    };
    return {
      mode: "team_runtime",
      intent,
      preview: {
        intent,
        teamName: workflow?.name ?? "多方独立分析",
        summary: `由 ${constraints.length} 位成员并行独立分析并对比观点（只读，不修改代码）。`,
        tasks,
        requiresConfirmation: false,
        warnings: [],
        estimatedWriteScope: [],
      },
      reason: "识别为多 Agent 独立分析（Fan-out/Compare），只读并行执行并汇总分歧。",
    };
  }

  // 4. Explicit Review-only request (e.g. "让 Cursor 只审查刚才的改动，不要修改代码")
  if (isExplicitReviewOnly && parsed.mentionedAgents.length >= 1 && !(teamMode && workflow)) {
    const reviewers = parsed.mentionedAgents.map((m) => m.agent!);
    const tasks: ExecutionPreviewTask[] = reviewers.map((rev, idx) => ({
      id: `review-${idx + 1}`,
      title: `${rev.name} 独立只读审查`,
      objective: `仅进行只读审查，严禁修改代码。${input}`,
      role: "reviewer",
      executorKind: "agent",
      memberId: `member-${rev.id}`,
      agentRef: rev.id,
      binding: "required",
      dependencies: [],
      permission: "readonly",
      writeScope: [],
      acceptanceCriteria: ["给出明确审查结论（PASS/REWORK）", "附具体文件和问题证据"],
    }));
    const intent: CollaborationIntent = {
      kind: "task",
      objective: input,
      strategy: "review",
      memberConstraints: reviewers.map((r) => ({
        agentRef: r.id,
        roleHint: "reviewer",
        binding: "required",
        permission: "readonly",
      })),
      requiredOrder: [],
      allowedEffects: ["read"],
      needsPlanning: false,
      needsApproval: false,
      unavailableRequiredAgents: [],
    };
    return {
      mode: "team_runtime",
      intent,
      preview: {
        intent,
        teamName: workflow?.name ?? "独立代码审查",
        summary: `由 ${reviewers.map((r) => r.name).join("、")} 只读审查当前改动。`,
        tasks,
        requiresConfirmation: false,
        warnings: [],
        estimatedWriteScope: [],
      },
      reason: "识别为显式只读审查请求。",
    };
  }

  // 5. Explicit multi-agent Chain / Parallel Division (A03 / A04)
  // e.g. "AGY 写设计和接口文档，Codex 做后端，CC 做前端，CodeBuddy 验证"
  if (parsed.mentionedAgents.length >= 2 && !(teamMode && workflow)) {
    const uniqueClauses = new Map<string, ParsedMentionedClause>();
    for (const c of parsed.clauses) {
      if (!c.agent) continue;
      if (!uniqueClauses.has(c.agent.id)) {
        uniqueClauses.set(c.agent.id, c);
      }
    }

    const ordered = [...uniqueClauses.values()].sort(
      (a, b) => a.orderIndex - b.orderIndex
    );

    const planners = ordered.filter((c) => c.role === "planner");
    const writers = ordered.filter((c) => c.role === "writer");
    const developers = ordered.filter(
      (c) =>
        c.role === "developer" || c.role === "backend" || c.role === "frontend"
    );
    const verifiers = ordered.filter(
      (c) => c.role === "verifier" || c.role === "reviewer"
    );

    const tasks: ExecutionPreviewTask[] = [];
    const requiredOrder: Array<[string, string]> = [];

    const hasStructuredRoles =
      planners.length > 0 ||
      writers.length > 0 ||
      verifiers.length > 0 ||
      developers.length >= 2;

    if (hasStructuredRoles) {
      const designTaskIds: string[] = [];
      for (const p of planners) {
        const tid = `plan-${p.agent!.id}`;
        designTaskIds.push(tid);
        tasks.push({
          id: tid,
          title: `${p.agent!.name}：规划与统筹`,
          objective: `你是本次协作的规划负责人（Manager）。请围绕用户完整需求，直接输出清晰、可执行的分步实现计划、涉及文件与验收标准（无需修改代码，完成后系统会自动把你的计划交接给下游执行成员）：\n\n用户原始需求：${input}`,
          role: "writer",
          executorKind: "agent",
          memberId: `member-${p.agent!.id}`,
          agentRef: p.agent!.id,
          binding: "required",
          dependencies: [],
          permission: "readonly",
          writeScope: [],
          acceptanceCriteria: ["输出清晰可执行的实现计划与步骤拆解"],
        });
      }
      for (const w of writers) {
        const tid = `design-${w.agent!.id}`;
        designTaskIds.push(tid);
        tasks.push({
          id: tid,
          title: `${w.agent!.name}：方案与契约文档`,
          objective: w.clause || `围绕需求输出技术方案与接口契约：${input}`,
          role: "writer",
          executorKind: "agent",
          memberId: `member-${w.agent!.id}`,
          agentRef: w.agent!.id,
          binding: "required",
          dependencies: [],
          permission: "write",
          writeScope: ["docs/**", "*.md"],
          acceptanceCriteria: ["产出完整的设计/契约文档 artifact"],
        });
      }

      const devTaskIds: string[] = [];
      for (const d of developers) {
        const tid = `dev-${d.role}-${d.agent!.id}`;
        devTaskIds.push(tid);
        for (const dtid of designTaskIds) {
          requiredOrder.push([dtid, tid]);
        }
        const scope =
          d.role === "backend"
            ? ["packages/**", "apps/core/**", "server/**", "api/**"]
            : d.role === "frontend"
              ? ["apps/desktop/src/renderer/**", "web/**", "ui/**", "src/**"]
              : ["*"];
        tasks.push({
          id: tid,
          title: `${d.agent!.name}：${d.role === "backend" ? "后端实现" : d.role === "frontend" ? "前端实现" : "执行与实现"}`,
          objective:
            designTaskIds.length > 0
              ? `请严格按照上游规划/方案文档落地实现，并给出具体改动与验证结果。\n\n你的分工：${d.clause}\n用户原始需求：${input}`
              : d.clause || `根据上游契约实现：${input}`,
          role: d.role,
          executorKind: "agent",
          memberId: `member-${d.agent!.id}`,
          agentRef: d.agent!.id,
          binding: "required",
          dependencies: [...designTaskIds],
          permission: "write",
          writeScope: scope,
          acceptanceCriteria: ["提交真实代码变更与验证说明"],
        });
      }

      // Insert deterministic System Integrator ONLY when 2+ parallel developers write concurrently
      let preVerifyDeps =
        devTaskIds.length > 0
          ? [...designTaskIds, ...devTaskIds]
          : [...designTaskIds];
      if (devTaskIds.length >= 2) {
        const integId = "system-integrate";
        for (const dId of devTaskIds) requiredOrder.push([dId, integId]);
        tasks.push({
          id: integId,
          title: "系统集成候选快照",
          objective: "收集已通过任务级检查的变更，校验写入范围并生成统一候选快照。",
          role: "integrator",
          executorKind: "system",
          binding: "auto",
          dependencies: [...devTaskIds],
          permission: "write",
          writeScope: ["*"],
          acceptanceCriteria: ["无未解决合并冲突", "生成有效候选快照引用"],
        });
        preVerifyDeps = [...designTaskIds, integId];
      }

      for (const v of verifiers) {
        const tid = `verify-${v.agent!.id}`;
        for (const dep of preVerifyDeps) requiredOrder.push([dep, tid]);
        tasks.push({
          id: tid,
          title: `${v.agent!.name}：审核与验证`,
          objective: `现在轮到你进行独立只读审核（不要直接修改代码）。请结合上游各位成员的计划书与执行成果进行全面检查：\n- 如果一切符合要求，给出肯定总结并在文末附 VERDICT: PASS。\n- 如果发现文档或实现存在出入/问题，请自然、明确地指出具体问题以及需要哪位成员修改，并在文末附 VERDICT: REWORK。\n\n你的分工：${v.clause}\n用户原始需求：${input}`,
          role: v.role,
          executorKind: "agent",
          memberId: `member-${v.agent!.id}`,
          agentRef: v.agent!.id,
          binding: "required",
          dependencies: [...preVerifyDeps],
          permission: "readonly",
          writeScope: [],
          acceptanceCriteria: ["基于上游计划与实际变更完成独立审核", "给出明确 VERDICT 与改进建议"],
        });
      }
    } else {
      // Sequential chain preserving exact user order
      let prevId: string | null = null;
      ordered.forEach((c, idx) => {
        const tid = `step-${idx + 1}-${c.agent!.id}`;
        if (prevId) requiredOrder.push([prevId, tid]);
        tasks.push({
          id: tid,
          title: `${c.agent!.name}：${c.clause.slice(0, 28)}`,
          objective: c.clause || input,
          role: c.role,
          executorKind: "agent",
          memberId: `member-${c.agent!.id}`,
          agentRef: c.agent!.id,
          binding: "required",
          dependencies: prevId ? [prevId] : [],
          permission: c.permission,
          writeScope: c.permission === "write" ? ["*"] : [],
          acceptanceCriteria: ["产出结构化交接成果"],
        });
        prevId = tid;
      });
    }

    const warnings: string[] = [];
    if (parsed.hasSlashAmbiguity) {
      warnings.push(
        "检测到斜杠写法（如 Codex/CC），系统默认按并行分工编排；如只需任选其一，请在确认前调整。"
      );
    }

    const intent: CollaborationIntent = {
      kind: "task",
      objective: input,
      strategy: "chain",
      memberConstraints: ordered.map((c) => ({
        agentRef: c.agent!.id,
        roleHint: c.role,
        binding: "required",
        permission: c.permission,
        taskSummary: c.clause,
      })),
      requiredOrder,
      allowedEffects: tasks.some((t) => t.permission === "write")
        ? ["read", "write"]
        : ["read"],
      needsPlanning: false,
      needsApproval: parsed.hasSlashAmbiguity,
      unavailableRequiredAgents: [],
      ambiguousNote: warnings[0],
    };

    return {
      mode: "team_runtime",
      intent,
      preview: {
        intent,
        teamName: workflow?.name ?? "显式分工协作",
        summary: `严格按你指定的分工与顺序执行（共 ${tasks.length} 项任务，不擅自替换成员）。`,
        tasks,
        requiresConfirmation: parsed.hasSlashAmbiguity,
        warnings,
        estimatedWriteScope: tasks
          .flatMap((t) => t.writeScope)
          .filter((s, i, arr) => arr.indexOf(s) === i),
      },
      reason: "识别为显式多 Agent 分工协作，直接生成确定性任务图与交接链。",
    };
  }

  // 6. Configured Team or @team Mission (Goal-driven planning — Leader decides direct reply vs delegation)
  const snapshot = buildTeamSnapshotFromWorkflow(workflow, agents);

  const needsWrite = !isReadOnlyQuestion;
  const intent: CollaborationIntent = {
    kind: isComplexMission ? "mission" : isReadOnlyQuestion ? "ask" : "task",
    objective: input,
    strategy: "team",
    memberConstraints: snapshot.members.map((m) => ({
      agentRef: m.agentRef,
      memberId: m.id,
      roleHint: m.role,
      binding: "preferred",
      permission: m.permission,
    })),
    requiredOrder: [],
    allowedEffects: needsWrite ? ["read", "write"] : ["read"],
    needsPlanning:
      isComplexMission ||
      workflow?.definition.mode === "lead_dispatch" ||
      (!workflow && teamMode),
    needsApproval: isComplexMission,
    unavailableRequiredAgents: [],
  };

  const previewTasks: ExecutionPreviewTask[] =
    workflow?.definition.mode === "fixed_flow" && workflow.definition.steps.length > 0
      ? (() => {
          const explicitEdges = workflow.definition.edges;
          const depsByTarget = new Map<string, string[]>();
          if (explicitEdges && explicitEdges.length > 0) {
            for (const e of explicitEdges) {
              const arr = depsByTarget.get(e.target) ?? [];
              arr.push(e.source);
              depsByTarget.set(e.target, arr);
            }
          }
          return workflow.definition.steps.map((s, idx) => ({
            id: s.id,
            title: s.title?.trim() || `步骤 ${idx + 1}`,
            objective: s.instruction?.trim()
              ? `${s.instruction.trim()}\n\n用户需求：${input}`
              : input,
            role: s.role ?? "developer",
            executorKind: "agent" as const,
            memberId: s.memberId || `step-member-${idx + 1}`,
            agentRef: s.agentId,
            binding: "required" as const,
            dependencies:
              explicitEdges && explicitEdges.length > 0
                ? depsByTarget.get(s.id) ?? []
                : idx > 0
                  ? [workflow.definition.steps[idx - 1]!.id]
                  : [],
            permission: s.permission ?? "write",
            writeScope: s.permission === "readonly" ? [] : ["*"],
            acceptanceCriteria: s.doneCriteria ? [s.doneCriteria] : [],
          }));
        })()
      : [
          {
            id: "lead-plan",
            title: "负责人分析目标并制定任务计划",
            objective: input,
            role: "leader",
            executorKind: "agent",
            memberId: snapshot.leaderMemberId,
            agentRef: snapshot.members.find((m) => m.id === snapshot.leaderMemberId)
              ?.agentRef,
            binding: "required",
            dependencies: [],
            permission: "readonly",
            writeScope: [],
            acceptanceCriteria: ["输出经校验的 GoalContract 与任务 DAG"],
          },
        ];

  return {
    mode: "team_runtime",
    intent,
    preview: {
      intent,
      teamName: snapshot.name,
      summary: isComplexMission
        ? `目标驱动协作：由负责人建立 GoalContract 与执行计划，经 Kernel 校验后按权限与预算推进。`
        : `使用「${snapshot.name}」协作完成当前请求。`,
      tasks: previewTasks,
      requiresConfirmation: isComplexMission,
      warnings: [],
      estimatedWriteScope: needsWrite ? ["*"] : [],
    },
    reason: isComplexMission
      ? "识别为复杂目标（Mission），进入目标契约 + 动态规划团队运行时。"
      : "使用已选团队执行协作任务。",
  };
}
