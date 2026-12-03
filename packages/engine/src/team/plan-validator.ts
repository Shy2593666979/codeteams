import type {
  PlanPatch,
  PlanProposal,
  TeamSnapshot,
  TeamTask,
} from "@codeteams/shared";

// ============================================================================
// Programmatic Plan & Patch Validator (Section 7.2)
// "AI 提议，程序执行" — Kernel rejects cycles, unknown members, out-of-scope
// writes, missing inputs, budget overflows, and same-developer independent review.
// ============================================================================

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
}

function isPathCoveredByAllowedScope(
  requestedScope: string[],
  allowedWritePaths: string[]
): boolean {
  if (requestedScope.length === 0) return true;
  if (allowedWritePaths.includes("*") || allowedWritePaths.includes("**")) {
    return true;
  }
  const normalizedAllowed = allowedWritePaths.map((p) =>
    p.replace(/\\/g, "/").replace(/\/\*+$/, "").replace(/\/$/, "")
  );
  for (const req of requestedScope) {
    const normReq = req
      .replace(/\\/g, "/")
      .replace(/\/\*+$/, "")
      .replace(/\/$/, "");
    if (normReq === "*" || normReq === "**") {
      return false;
    }
    const ok = normalizedAllowed.some(
      (allowed) =>
        normReq === allowed || normReq.startsWith(`${allowed}/`)
    );
    if (!ok) return false;
  }
  return true;
}

export function detectDagCycle(
  nodes: Array<{ id: string; dependencies: string[] }>
): string[] | null {
  const adj = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const n of nodes) {
    adj.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  for (const n of nodes) {
    for (const dep of n.dependencies) {
      if (!adj.has(dep)) continue;
      adj.get(dep)!.push(n.id);
      inDeg.set(n.id, (inDeg.get(n.id) ?? 0) + 1);
    }
  }
  const q: string[] = [];
  for (const [id, deg] of inDeg.entries()) {
    if (deg === 0) q.push(id);
  }
  let visited = 0;
  while (q.length > 0) {
    const cur = q.shift()!;
    visited++;
    for (const nxt of adj.get(cur) ?? []) {
      const nd = (inDeg.get(nxt) ?? 0) - 1;
      inDeg.set(nxt, nd);
      if (nd === 0) q.push(nxt);
    }
  }
  if (visited === nodes.length) return null;
  return [...inDeg.entries()]
    .filter(([, deg]) => deg > 0)
    .map(([id]) => id);
}

export function validatePlanProposal(params: {
  proposal: PlanProposal;
  team: TeamSnapshot;
  authorizedScope: {
    allowWrite: boolean;
    allowedWritePaths: string[];
  };
  existingArtifactIds?: Set<string>;
}): PlanValidationResult {
  const { proposal, team, authorizedScope } = params;
  const errors: string[] = [];

  if (!proposal.tasks || proposal.tasks.length === 0) {
    return { valid: false, errors: ["计划至少需要包含 1 个任务节点。"] };
  }

  // Budget: maxTotalTasks
  if (proposal.tasks.length > team.policy.maxTotalTasks) {
    errors.push(
      `计划任务数（${proposal.tasks.length}）超过团队预算上限 maxTotalTasks=${team.policy.maxTotalTasks}。`
    );
  }

  const memberById = new Map(team.members.map((m) => [m.id, m]));
  const taskIds = new Set<string>();
  const producedArtifactIds = new Set<string>(params.existingArtifactIds ?? []);

  for (const t of proposal.tasks) {
    if (taskIds.has(t.id)) {
      errors.push(`存在重复的任务 ID："${t.id}"。`);
    }
    taskIds.add(t.id);
    for (const out of t.produces) {
      producedArtifactIds.add(out.artifactId);
    }
  }

  // Validate dependencies existence & DAG acyclicity
  for (const t of proposal.tasks) {
    for (const dep of t.dependsOn) {
      if (dep === t.id) {
        errors.push(`任务 "${t.id}" 不能依赖自身。`);
      } else if (!taskIds.has(dep)) {
        errors.push(`任务 "${t.id}" 依赖了不存在的任务 "${dep}"。`);
      }
    }
  }

  const cycleNodes = detectDagCycle(
    proposal.tasks.map((t) => ({ id: t.id, dependencies: t.dependsOn }))
  );
  if (cycleNodes) {
    errors.push(`计划任务依赖图存在环路，涉及节点：${cycleNodes.join(", ")}。`);
  }

  // Validate members, scopes, input provenance & independent verification
  const devMemberIds = new Set<string>();
  const devAgentRefs = new Set<string>();
  for (const t of proposal.tasks) {
    if (t.executorKind === "agent") {
      if (t.memberId) {
        const m = memberById.get(t.memberId);
        if (!m) {
          errors.push(`任务 "${t.id}" 指定了不存在的团队成员 "${t.memberId}"。`);
        } else {
          if (t.permission === "write" && m.permission === "readonly") {
            errors.push(
              `任务 "${t.id}" 要求写权限，但成员 "${m.name}" 仅被授权为只读。`
            );
          }
          if (t.permission === "write") {
            devMemberIds.add(m.id);
            devAgentRefs.add(m.agentRef);
          }
        }
      } else if (t.candidateMemberIds && t.candidateMemberIds.length > 0) {
        for (const cid of t.candidateMemberIds) {
          if (!memberById.has(cid)) {
            errors.push(`任务 "${t.id}" 候选成员 "${cid}" 不存在。`);
          }
        }
      } else {
        errors.push(`Agent 任务 "${t.id}" 必须指定 memberId 或 candidateMemberIds。`);
      }
    }

    // Write authorization & scope boundary
    if (t.permission === "write" || t.writeScope.length > 0) {
      if (!authorizedScope.allowWrite) {
        errors.push(
          `任务 "${t.id}" 需要写入权限，但当前运行仅获只读授权，禁止擅自扩大权限。`
        );
      } else if (
        !isPathCoveredByAllowedScope(
          t.writeScope,
          authorizedScope.allowedWritePaths
        )
      ) {
        errors.push(
          `任务 "${t.id}" 的写入范围（${t.writeScope.join(", ")}）超出已批准范围（${authorizedScope.allowedWritePaths.join(", ")}）。`
        );
      }
    }

    // Input artifact provenance
    for (const consumedId of t.consumes) {
      if (!producedArtifactIds.has(consumedId)) {
        errors.push(
          `任务 "${t.id}" 声明消费的输入成果 "${consumedId}" 在当前计划或历史成果中不存在来源。`
        );
      }
    }
  }

  // Independent review check when enabled and distinct reviewers exist
  if (team.policy.independentReview && devMemberIds.size > 0) {
    const distinctReviewerExists = team.members.some(
      (m) =>
        (m.role === "reviewer" || m.role === "verifier") &&
        !devMemberIds.has(m.id)
    );
    if (distinctReviewerExists) {
      const reviewTasks = proposal.tasks.filter(
        (t) => t.role === "reviewer" || t.role === "verifier"
      );
      for (const rt of reviewTasks) {
        if (rt.memberId && devMemberIds.has(rt.memberId) && rt.permission === "write") {
          errors.push(
            `独立验证任务 "${rt.id}" 不得与写入开发任务共享同一可写成员。`
          );
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validatePlanPatch(params: {
  patch: PlanPatch;
  currentPlanVersion: number;
  currentTasks: TeamTask[];
  team: TeamSnapshot;
  currentPlanRevisions: number;
  authorizedScope: {
    allowWrite: boolean;
    allowedWritePaths: string[];
  };
  existingArtifactIds?: Set<string>;
}): PlanValidationResult {
  const {
    patch,
    currentPlanVersion,
    currentTasks,
    team,
    currentPlanRevisions,
    authorizedScope,
  } = params;
  const errors: string[] = [];

  // CAS version check
  if (patch.expectedPlanVersion !== currentPlanVersion) {
    errors.push(
      `计划版本冲突（CAS 失败）：期望 v${patch.expectedPlanVersion}，当前已为 v${currentPlanVersion}。`
    );
    return { valid: false, errors };
  }

  if (currentPlanRevisions >= team.policy.maxPlanRevisions) {
    errors.push(
      `已达到计划修订上限 maxPlanRevisions=${team.policy.maxPlanRevisions}。`
    );
  }

  const cancelSet = new Set(patch.cancelTaskIds);
  const activeExisting = currentTasks.filter(
    (t) => !cancelSet.has(t.id) && t.state !== "cancelled"
  );

  // Never mutate an actively running task directly without cancelling/coordinating first
  for (const supId of patch.supersedeTaskIds) {
    const existing = currentTasks.find((t) => t.id === supId);
    if (existing && existing.state === "running") {
      errors.push(
        `任务 "${supId}" 正在执行中，不能直接覆盖版本；请先取消或等待检查点。`
      );
    }
  }

  const totalAfter = activeExisting.length + patch.addTasks.length;
  if (totalAfter > team.policy.maxTotalTasks) {
    errors.push(
      `补丁应用后任务总数（${totalAfter}）将超过预算上限 maxTotalTasks=${team.policy.maxTotalTasks}。`
    );
  }

  // Validate newly added tasks against combined graph
  if (patch.addTasks.length > 0) {
    const combinedTasks = [
      ...activeExisting.map((t) => ({
        id: t.id,
        title: t.title,
        objective: t.objective,
        role: t.role,
        executorKind: t.executorKind,
        memberId: t.assignment.memberId,
        candidateMemberIds: t.assignment.candidateMemberIds,
        binding: t.assignment.binding,
        dependsOn: t.dependencies.filter((d) => !cancelSet.has(d)),
        consumes: t.consumesArtifactIds,
        produces: t.outputContracts,
        acceptance: t.acceptanceCriteria,
        readScope: t.readScope,
        writeScope: t.writeScope,
        permission: t.permission,
        priority: t.priority,
      })),
      ...patch.addTasks,
    ];
    const subCheck = validatePlanProposal({
      proposal: {
        objective: patch.reason,
        planVersion: currentPlanVersion + 1,
        tasks: combinedTasks,
      },
      team,
      authorizedScope,
      existingArtifactIds: params.existingArtifactIds,
    });
    if (!subCheck.valid) {
      errors.push(...subCheck.errors);
    }
  }

  return { valid: errors.length === 0, errors };
}
