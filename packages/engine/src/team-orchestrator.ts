import type { TeamMemberConfig } from "@codeteams/shared";

export interface LeadDispatchTask {
  memberId: string;
  title: string;
  instruction: string;
  parallelGroup?: string;
}

export interface ParsedLeadDispatchPlan {
  strategy: "direct" | "delegate";
  skipReview: boolean;
  tasks: LeadDispatchTask[];
}

export type ReviewVerdict = "pass" | "rework";

/**
 * Parses the Team Lead's structured `<codeteams_dispatch>{...}</codeteams_dispatch>` output.
 * Falls back gracefully when a model omits the tag: if non-review implementer/researcher members
 * are configured, delegates the objective cleanly to them; otherwise treats the Lead's response as direct.
 */
export function parseLeadDispatchPlan(
  rawText: string,
  members: TeamMemberConfig[],
  objective: string
): ParsedLeadDispatchPlan {
  const memberById = new Map(members.map((m) => [m.id, m]));
  const memberByAgent = new Map(members.map((m) => [m.agentId, m]));

  const tagMatch = rawText.match(
    /<codeteams_dispatch>\s*([\s\S]*?)\s*<\/codeteams_dispatch>/i
  );
  if (tagMatch?.[1]) {
    try {
      const parsed = JSON.parse(tagMatch[1]) as {
        strategy?: string;
        skipReview?: boolean;
        tasks?: Array<{
          memberId?: string;
          agentId?: string;
          title?: string;
          instruction?: string;
          parallelGroup?: string;
        }>;
      };
      if (parsed.strategy === "direct") {
        return {
          strategy: "direct",
          skipReview: Boolean(parsed.skipReview),
          tasks: [],
        };
      }
      if (Array.isArray(parsed.tasks) && parsed.tasks.length > 0) {
        const resolved: LeadDispatchTask[] = [];
        for (const t of parsed.tasks) {
          const member =
            (t.memberId ? memberById.get(t.memberId) : undefined) ??
            (t.agentId ? memberByAgent.get(t.agentId) : undefined);
          if (!member) continue;
          resolved.push({
            memberId: member.id,
            title: (t.title || `${member.roleLabel || member.role} 任务`).trim(),
            instruction: (t.instruction || objective).trim(),
            ...(t.parallelGroup?.trim()
              ? { parallelGroup: t.parallelGroup.trim() }
              : {}),
          });
        }
        if (resolved.length > 0) {
          return {
            strategy: "delegate",
            skipReview: Boolean(parsed.skipReview),
            tasks: resolved,
          };
        }
      }
    } catch {
      // Fall through to deterministic default
    }
  }

  // Deterministic fallback: delegate to non-review worker members (implement/research/test/plan/custom)
  const workerMembers = members.filter((m) => m.role !== "review");
  if (workerMembers.length > 0) {
    return {
      strategy: "delegate",
      skipReview: false,
      tasks: workerMembers.map((m) => ({
        memberId: m.id,
        title: m.roleLabel?.trim() || (m.role === "implement" ? "实现任务" : m.role === "research" ? "调研分析" : m.role === "test" ? "测试验证" : "成员任务"),
        instruction: m.specialty
          ? `围绕用户需求完成你的职责（${m.specialty}）：${objective}`
          : objective,
      })),
    };
  }

  return { strategy: "direct", skipReview: false, tasks: [] };
}

/**
 * Deterministically classifies a Reviewer / Gate step output as "pass" or "rework".
 */
export function parseReviewVerdict(rawText: string): ReviewVerdict {
  const text = rawText.trim();
  if (!text) return "pass";

  // Explicit structured verdict lines take highest priority (check last occurrence)
  const explicitMatches = [
    ...text.matchAll(
      /(?:^|\n)\s*(?:\*\*|##\s*)?(?:VERDICT|审查结论|结论|判定|结果)\s*[:：]\s*\*{0,2}\s*(PASS|REWORK|REJECT|FAIL|APPROVED|CHANGES_REQUESTED|通过|需修复|不通过|打回|驳回)/gim
    ),
  ];
  const lastExplicit = explicitMatches.at(-1)?.[1]?.toLowerCase();
  if (lastExplicit) {
    if (
      ["rework", "reject", "fail", "changes_requested", "需修复", "不通过", "打回", "驳回"].includes(
        lastExplicit
      )
    ) {
      return "rework";
    }
    return "pass";
  }

  // Standalone keyword fallback on the last 400 chars
  const tail = text.slice(-400);
  if (/\bVERDICT\s*[:：]\s*REWORK\b/i.test(tail)) return "rework";
  if (/\bVERDICT\s*[:：]\s*PASS\b/i.test(tail)) return "pass";
  if (/(?:^|\n)\s*(?:需修复|不通过|请修复后重审|CHANGES_REQUESTED)\s*(?:$|[。.!！])/m.test(tail)) {
    return "rework";
  }

  return "pass";
}

/**
 * Removes internal orchestration control tags (e.g. `<codeteams_dispatch>...</codeteams_dispatch>`)
 * from user-visible text, including optional markdown code fences or incomplete streaming tails.
 */
export function stripTeamControlTags(rawText: string): string {
  if (!rawText) return "";
  return rawText
    .replace(
      /```(?:json|xml)?\s*<codeteams_dispatch>[\s\S]*?<\/codeteams_dispatch>\s*```/gi,
      ""
    )
    .replace(/<codeteams_dispatch>[\s\S]*?<\/codeteams_dispatch>/gi, "")
    .replace(/```(?:json|xml)?\s*<codeteams_dispatch[\s\S]*$/gi, "")
    .replace(/<codeteams_dispatch[\s\S]*$/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Checks whether an ACP tool permission request represents a write/mutation operation
 * that must be blocked for `permission === "readonly"` members.
 */
export function isMutatingToolPermission(
  toolKind?: string | null,
  toolTitle?: string | null
): boolean {
  const k = (toolKind ?? "").toLowerCase();
  if (["edit", "write", "delete", "move", "execute", "command", "shell", "terminal"].includes(k)) {
    return true;
  }
  const title = (toolTitle ?? "").toLowerCase();
  if (
    /\b(write|edit|patch|delete|remove|rm\b|mv\b|git\s+(commit|push|reset|checkout|apply)|apply_patch|create_file)\b/.test(
      title
    )
  ) {
    return true;
  }
  return false;
}
