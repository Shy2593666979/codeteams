import { captureWorkspaceManifest, changedManifestPaths, type WorkspaceManifest } from "../workspace-snapshot";
import { WorkingStateStore } from "../working-state";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import type {
  AgentWithStatus,
  CollaborationIntent,
  ControlActionKind,
  ExecutionPreview,
  GoalContract,
  PlanPatch,
  PlanProposal,
  PlanTaskProposal,
  RouteDecision,
  TeamArtifact,
  TeamArtifactRef,
  TeamAttempt,
  TeamFailureClass,
  TeamMemberIdentity,
  TeamRunSnapshot,
  TeamRunState,
  TeamRunUsage,
  TeamSnapshot,
  TeamTask,
  TeamTaskState,
  TurnTokenUsage,
  WorkflowRecord,
} from "@codeteams/shared";
import {
  teamAttemptsTable,
  teamOutboxTable,
  teamRunsTable,
  teamTasksTable,
  type CodeTeamsStorage,
} from "@codeteams/storage";
import type { CoreEventBus } from "../event-bus";
import type { WorkspaceManager } from "../workspace-manager";
import { parseReviewVerdict } from "../team-orchestrator";
import { TeamArtifactStore } from "./artifact-store";
import {
  buildTeamSnapshotFromWorkflow,
  isAgentAvailableForTeam,
  routeCollaborationIntent,
} from "./intent-router";
import { auditWriteScope, TeamIntegrator } from "./integrator";
import { validatePlanPatch, validatePlanProposal } from "./plan-validator";
import { TeamQualityGate } from "./quality-gate";
import { TeamBus } from "./team-bus";
import {
  buildLeaderMissionPlanPrompt,
  buildTaskContextPackage,
  parseLeaderDirectReply,
  parseLeaderPlanProposal,
  parseStructuredTeamActions,
  probeAgentCapabilities,
  stripAllTeamProtocolTags,
} from "./team-mcp-bridge";

// ============================================================================
// TeamKernel + Deterministic Scheduler (Section 6, 8, 12, 13, 14)
// Single unified runtime for Fan-out, Chain, Parallel Dev + Integrate,
// Independent Verification, Goal-Driven Missions, Consult/Blocker & Control.
// ============================================================================

export interface TeamAgentExecutionInput {
  projectId: string;
  conversationId: string;
  runId: string;
  taskId: string;
  attemptId: string;
  agentId: string;
  memberId: string;
  cwd: string;
  permission: "write" | "readonly";
  promptText: string;
  signal: AbortSignal;
  silentStream?: boolean;
  role?: string;
  workingStateVersion?: number;
  contextMessageSeq?: number;
}

export interface TeamAgentExecutionResult {
  ok: boolean;
  outputText: string;
  segments?: unknown[];
  turnUsage?: TurnTokenUsage | null;
  turnElapsedMs?: number;
  turnDurationMs?: number;
  stopReason?: string;
  sessionRef?: string;
  contextPacketRef?: string;
  failureClass?: TeamFailureClass;
  errorMessage?: string;
}

export interface TeamAgentExecutorAdapter {
  execute(input: TeamAgentExecutionInput): Promise<TeamAgentExecutionResult>;
  listAgents(): AgentWithStatus[];
  getProjectPath(projectId: string): string;
  getWorkflow(workflowId: string): WorkflowRecord | null;
  listWorkflows?(): WorkflowRecord[];
  appendConversationNotice?(params: {
    projectId?: string;
    conversationId: string;
    runId: string;
    nodeRunId?: string;
    agentId?: string;
    role: "user" | "system" | "assistant";
    content: string;
    metadata?: Record<string, unknown>;
  }): void;
}

interface ActiveTeamRunControl {
  cancelled: boolean;
  abortControllers: Map<string, AbortController>;
  worktreesByTask: Map<string, { gitRoot: string; worktreePath: string; writeScope: string[]; baseline: WorkspaceManifest }>;
  baseline: WorkspaceManifest;
  preExistingDirtyFiles: Set<string>;
  completionPromise: Promise<TeamRunSnapshot>;
  resolveCompletion: (snap: TeamRunSnapshot) => void;
}

const ACTIVE_RUN_STATES = new Set<TeamRunState>([
  "planning",
  "running",
  "waiting_for_input",
  "pausing",
  "verifying",
]);

export class TeamKernel {
  public readonly artifacts: TeamArtifactStore;
  public readonly bus: TeamBus;
  public readonly qualityGate: TeamQualityGate;
  public readonly integrator: TeamIntegrator;

  private readonly activeControls = new Map<string, ActiveTeamRunControl>();
  private readonly runningTaskPromises = new Map<string, Promise<void>>();

  constructor(
    private readonly storage: CodeTeamsStorage,
    private readonly eventBus: CoreEventBus,
    private readonly workspace: WorkspaceManager,
    private readonly adapter: TeamAgentExecutorAdapter
  ) {
    this.artifacts = new TeamArtifactStore(storage);
    this.bus = new TeamBus(storage);
    this.qualityGate = new TeamQualityGate(storage);
    this.integrator = new TeamIntegrator(workspace, storage.paths.backupsDir);
  }

  private runTx<T>(fn: () => T): T {
    return this.storage.sqlite.transaction(fn)();
  }

  // --------------------------------------------------------------------------
  // Public TeamCollaborationService Surface (Section 16)
  // --------------------------------------------------------------------------

  route(params: {
    projectId: string;
    conversationId?: string;
    input: string;
    workflowId?: string;
    selectedAgentId?: string;
    teamMode?: boolean;
  }): RouteDecision {
    const agents = this.adapter.listAgents();
    const workflows = this.adapter.listWorkflows?.() ?? [];
    const workflow = params.workflowId
      ? this.adapter.getWorkflow(params.workflowId)
      : null;
    const activeRunId = params.conversationId
      ? this.findActiveRunForConversation(params.conversationId)
      : undefined;

    return routeCollaborationIntent({
      input: params.input,
      agents,
      workflow,
      workflows,
      selectedAgentId: params.selectedAgentId,
      activeRunId,
      teamMode: params.teamMode,
    });
  }

  preview(params: {
    projectId: string;
    conversationId?: string;
    input: string;
    workflowId?: string;
    selectedAgentId?: string;
    teamMode?: boolean;
  }): ExecutionPreview {
    const decision = this.route(params);
    if (decision.preview) return decision.preview;

    return {
      intent: decision.intent,
      teamName: "直接执行",
      summary: decision.reason,
      tasks: decision.directAgentId
        ? [
            {
              id: "direct-1",
              title: "单 Agent 执行",
              objective: params.input,
              role: decision.intent.kind === "ask" ? "researcher" : "developer",
              executorKind: "agent",
              agentRef: decision.directAgentId,
              binding: "required",
              dependencies: [],
              permission: decision.intent.allowedEffects.includes("write")
                ? "write"
                : "readonly",
              writeScope: decision.intent.allowedEffects.includes("write")
                ? ["*"]
                : [],
              acceptanceCriteria: [],
            },
          ]
        : [],
      requiresConfirmation: false,
      warnings: decision.mode === "blocked" ? [decision.reason] : [],
      estimatedWriteScope: decision.intent.allowedEffects.includes("write")
        ? ["*"]
        : [],
    };
  }

  getCapabilities(agentId?: string) {
    const agents = this.adapter.listAgents();
    const filtered = agentId ? agents.filter((a) => a.id === agentId) : agents;
    return probeAgentCapabilities(filtered);
  }

  /**
   * Starts a persisted TeamRun transactionally (with idempotency key support, A11).
   */
  async start(params: {
    projectId: string;
    conversationId: string;
    input: string;
    workflowId?: string;
    selectedAgentId?: string;
    teamMode?: boolean;
    preview?: ExecutionPreview;
    approvedScope?: {
      allowWrite?: boolean;
      allowedWritePaths?: string[];
      allowExternalCommands?: boolean;
    };
    explicitPlan?: PlanProposal;
    teamOverride?: TeamSnapshot;
    idempotencyKey?: string;
  }): Promise<TeamRunSnapshot> {
    // Idempotency check (A11)
    if (params.idempotencyKey) {
      const existingOutbox = this.storage.db
        .select()
        .from(teamOutboxTable)
        .where(eq(teamOutboxTable.idempotencyKey, params.idempotencyKey))
        .limit(1)
        .get();
      if (existingOutbox) {
        return this.getState(existingOutbox.runId);
      }
    }

    const decision = this.route({
      projectId: params.projectId,
      conversationId: params.conversationId,
      input: params.input,
      workflowId: params.workflowId,
      selectedAgentId: params.selectedAgentId,
      teamMode: params.teamMode,
    });

    if (decision.mode === "blocked" && !params.explicitPlan) {
      throw new Error(decision.reason);
    }

    const agents = this.adapter.listAgents();
    const allWorkflows = this.adapter.listWorkflows?.() ?? [];
    let workflow = params.workflowId
      ? this.adapter.getWorkflow(params.workflowId)
      : null;
    if (!workflow && allWorkflows.length > 0) {
      const mentionTokens = [...params.input.matchAll(/@([^\s@]+)/g)].map(
        (m) => m[1]!.toLowerCase()
      );
      for (const tok of mentionTokens) {
        const hit = allWorkflows.find(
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
    const preview = params.preview ?? decision.preview;
    const teamSnapshot =
      params.teamOverride ??
      this.buildSnapshotForRun(workflow, agents, preview, decision.intent);

    const projectPath = this.adapter.getProjectPath(params.projectId);
    if (this.workspace.getLockOwner(params.projectId)) throw new Error("工作区已有任务正在执行，请等待完成或停止后再启动团队。");
    const baseline = this.integrator.captureSnapshot(
      params.projectId,
      projectPath
    );

    const baselineManifest = baseline.manifest;

    const allowWrite =
      params.approvedScope?.allowWrite ??
      decision.intent.allowedEffects.includes("write");
    const authorizedScope = {
      allowWrite,
      allowedWritePaths: params.approvedScope?.allowedWritePaths ?? ["*"],
      allowExternalCommands: params.approvedScope?.allowExternalCommands ?? false,
      userTakeoverActive: false,
    };

    const runId = `trun-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const initialUsage: TeamRunUsage = {
      totalTurns: 0,
      totalTasks: 0,
      planRevisions: 0,
      consultRounds: 0,
      reworkCount: 0,
    };

    // Build initial PlanProposal either from explicitPlan or from deterministic preview
    const initialProposal: PlanProposal | null =
      params.explicitPlan ??
      (preview && !decision.intent.needsPlanning
        ? this.previewToPlanProposal(preview, teamSnapshot)
        : null);

    if (initialProposal) {
      const check = validatePlanProposal({
        proposal: initialProposal,
        team: teamSnapshot,
        authorizedScope,
      });
      if (!check.valid) {
        throw new Error(`计划校验未通过：${check.errors.join("；")}`);
      }
    }

    // Atomic creation: run + initial tasks + transactional outbox entry
    this.runTx(() => {
      this.storage.db
        .insert(teamRunsTable)
        .values({
          id: runId,
          conversationId: params.conversationId,
          projectId: params.projectId,
          workflowId: params.workflowId ?? null,
          teamSnapshotJson: JSON.stringify(teamSnapshot),
          objective: params.input,
          intentJson: JSON.stringify(decision.intent),
          goalContractJson: initialProposal?.goalContract
            ? JSON.stringify(initialProposal.goalContract)
            : null,
          planVersion: initialProposal?.planVersion ?? 1,
          state: initialProposal ? "running" : "planning",
          authorizedScopeJson: JSON.stringify(authorizedScope),
          baselineSnapshotRef: baseline.snapshotRef,
          candidateSnapshotRef: baseline.snapshotRef,
          usageJson: JSON.stringify({
            ...initialUsage,
            totalTasks: initialProposal?.tasks.length ?? 0,
          }),
          pauseRequested: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      this.storage.sqlite.query("INSERT INTO team_workspace_baselines(run_id,manifest_json) VALUES (?,?)").run(runId, JSON.stringify(baselineManifest));
      if (initialProposal) {
        this.insertTasksFromProposal(runId, initialProposal, now);
      }

      this.enqueueOutbox(
        runId,
        "run.start",
        { runId },
        params.idempotencyKey ?? `start:${runId}`
      );
    });

    // Record the user's request cleanly in the conversation transcript
    this.adapter.appendConversationNotice?.({
      projectId: params.projectId,
      conversationId: params.conversationId,
      runId,
      role: "user",
      content: params.input,
      metadata: { teamRunId: runId },
    });

    const stateVersion = new WorkingStateStore(this.storage).get(params.conversationId).version;
    const messageSeq = this.storage.sqlite.query<{ seq: number }, [string]>("SELECT MAX(seq) AS seq FROM messages WHERE conversation_id=?").get(params.conversationId)?.seq ?? 0;
    this.storage.db.update(teamRunsTable).set({ workingStateVersion: stateVersion, contextMessageSeq: messageSeq }).where(eq(teamRunsTable.id, runId)).run();

    this.emitTeamEvent(params.projectId, params.conversationId, runId, "team.run.created", {
      runId,
      teamName: teamSnapshot.name,
      strategy: decision.intent.strategy,
      taskCount: initialProposal?.tasks.length ?? 0,
    });

    if (initialProposal) {
      this.emitTeamEvent(params.projectId, params.conversationId, runId, "team.plan.applied", {
        planVersion: initialProposal.planVersion,
        taskCount: initialProposal.tasks.length,
      });
    }

    // Launch asynchronous run driver
    this.spawnRunDriver(runId, new Set(baseline.changedFiles));
    return this.getState(runId);
  }

  /**
   * Waits for an active TeamRun to reach a terminal or paused state (used in tests & sync callers).
   */
  async waitForRun(runId: string): Promise<TeamRunSnapshot> {
    const ctrl = this.activeControls.get(runId);
    if (ctrl) {
      return await ctrl.completionPromise;
    }
    return this.getState(runId);
  }

  getState(runId: string): TeamRunSnapshot {
    const row = this.storage.db
      .select()
      .from(teamRunsTable)
      .where(eq(teamRunsTable.id, runId))
      .limit(1)
      .get();
    if (!row) {
      throw new Error(`TeamRun not found: ${runId}`);
    }
    return this.hydrateRunSnapshot(row);
  }

  listRuns(opts?: {
    projectId?: string;
    conversationId?: string;
    limit?: number;
  }): TeamRunSnapshot[] {
    const conditions = [];
    if (opts?.projectId) {
      conditions.push(eq(teamRunsTable.projectId, opts.projectId));
    }
    if (opts?.conversationId) {
      conditions.push(eq(teamRunsTable.conversationId, opts.conversationId));
    }

    const rows =
      conditions.length > 0
        ? this.storage.db
            .select()
            .from(teamRunsTable)
            .where(and(...conditions))
            .orderBy(desc(teamRunsTable.createdAt))
            .limit(opts?.limit ?? 50)
            .all()
        : this.storage.db
            .select()
            .from(teamRunsTable)
            .orderBy(desc(teamRunsTable.createdAt))
            .limit(opts?.limit ?? 50)
            .all();

    return rows.map((r) => this.hydrateRunSnapshot(r));
  }

  /**
   * User Control Commands (Section 14.3, Invariants A18, A19):
   * pause / resume / cancel / reassign / update_goal / takeover / approve
   */
  invalidateWorkingState(conversationId: string, version: number): void {
    const rows = this.storage.sqlite.query<{ id: string; working_state_version: number; state: string }, [string]>("SELECT id,working_state_version,state FROM team_runs WHERE conversation_id=?").all(conversationId);
    for (const row of rows) {
      if (row.working_state_version === version || !ACTIVE_RUN_STATES.has(row.state as TeamRunState)) continue;
      this.storage.db.update(teamRunsTable).set({ pauseRequested: 1, state: "pausing", errorCode: "CONTEXT_CHANGED",
        errorMessage: "共享目标或约束已改变，请重新规划后继续。", updatedAt: new Date().toISOString() }).where(eq(teamRunsTable.id, row.id)).run();
      for (const ac of this.activeControls.get(row.id)?.abortControllers.values() ?? []) ac.abort();
    }
  }

  async control(params: {
    runId: string;
    command: ControlActionKind;
    taskId?: string;
    targetMemberId?: string;
    targetAgentRef?: string;
    note?: string;
    planPatch?: PlanPatch;
    goalContract?: GoalContract;
  }): Promise<{ ok: boolean; run: TeamRunSnapshot; note: string }> {
    const snap = this.getState(params.runId);
    const now = new Date().toISOString();
    const ctrl = this.activeControls.get(params.runId);

    switch (params.command) {
      case "pause": {
        this.storage.db
          .update(teamRunsTable)
          .set({
            pauseRequested: 1,
            state: ACTIVE_RUN_STATES.has(snap.state) ? "pausing" : snap.state,
            updatedAt: now,
          })
          .where(eq(teamRunsTable.id, params.runId))
          .run();
        // Cancel any currently active attempts cleanly if none are left, move to paused
        if (!ctrl || ctrl.abortControllers.size === 0) {
          this.updateRunState(params.runId, "paused");
        }
        return {
          ok: true,
          run: this.getState(params.runId),
          note: "已请求暂停团队执行，不再派发新任务。",
        };
      }

      case "resume": {
        if (new WorkingStateStore(this.storage).get(snap.conversationId).version !== (snap.workingStateVersion ?? 0))
          throw new Error("共享上下文已改变，请更新目标或计划后再恢复。");
        if (!this.storage.sqlite.query("SELECT 1 FROM team_workspace_baselines WHERE run_id=?").get(snap.id))
          throw new Error("此任务缺少可信的工作区基线，请新建团队任务后继续。");
        this.workspace.acquireLock(snap.projectId, snap.id);
        this.storage.db
          .update(teamRunsTable)
          .set({
            pauseRequested: 0,
            state: "running",
            authorizedScopeJson: JSON.stringify({
              ...snap.authorizedScope,
              userTakeoverActive: false,
            }),
            updatedAt: now,
          })
          .where(eq(teamRunsTable.id, params.runId))
          .run();
        if (!this.activeControls.has(params.runId)) {
          const projectPath = this.adapter.getProjectPath(snap.projectId);
          const curSnap = this.integrator.captureSnapshot(
            snap.projectId,
            projectPath
          );
          this.spawnRunDriver(params.runId, new Set(curSnap.changedFiles));
        }
        return {
          ok: true,
          run: this.getState(params.runId),
          note: "已恢复团队执行，重新评估依赖与待执行任务。",
        };
      }

      case "cancel": {
        if (ctrl) {
          ctrl.cancelled = true;
          for (const ac of ctrl.abortControllers.values()) {
            ac.abort();
          }
          this.cleanupRunWorktrees(ctrl);
        }
        this.runTx(() => {
          for (const t of snap.tasks) {
            if (
              ["pending", "ready", "running", "blocked", "retry_wait"].includes(
                t.state
              )
            ) {
              this.storage.db
                .update(teamTasksTable)
                .set({
                  state: "cancelled",
                  fencingToken: t.fencingToken + 1,
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(teamTasksTable.runId, params.runId),
                    eq(teamTasksTable.id, t.id)
                  )
                )
                .run();
            }
          }
          this.storage.db
            .update(teamRunsTable)
            .set({
              state: "cancelled",
              errorMessage: params.note || "已由用户取消。",
              updatedAt: now,
              finishedAt: now,
            })
            .where(eq(teamRunsTable.id, params.runId))
            .run();
        });
        const updated = this.getState(params.runId);
        ctrl?.resolveCompletion(updated);
        this.activeControls.delete(params.runId);
        return { ok: true, run: updated, note: "团队运行已取消，活跃任务已中止并隔离。" };
      }

      case "takeover": {
        this.storage.db
          .update(teamRunsTable)
          .set({
            pauseRequested: 1,
            state: "paused",
            authorizedScopeJson: JSON.stringify({
              ...snap.authorizedScope,
              userTakeoverActive: true,
            }),
            updatedAt: now,
          })
          .where(eq(teamRunsTable.id, params.runId))
          .run();
        if (ctrl) {
          for (const ac of ctrl.abortControllers.values()) ac.abort();
        }
        return {
          ok: true,
          run: this.getState(params.runId),
          note: "你已接管工作区控制权，系统已暂停所有自动写入。",
        };
      }

      case "reassign": {
        const targetTask = params.taskId
          ? snap.tasks.find((t) => t.id === params.taskId)
          : snap.tasks.find((t) =>
              ["running", "ready", "pending", "blocked", "needs_revision"].includes(
                t.state
              )
            );
        if (!targetTask) {
          throw new Error("未找到可切换成员的任务。");
        }
        const targetMember = params.targetMemberId
          ? snap.teamSnapshot.members.find((m) => m.id === params.targetMemberId)
          : params.targetAgentRef
            ? snap.teamSnapshot.members.find(
                (m) => m.agentRef === params.targetAgentRef
              )
            : undefined;
        if (!targetMember && !params.targetAgentRef) {
          throw new Error("请指定目标成员或 Agent。");
        }

        // Abort old attempt & bump fencingToken so stale results are rejected (A13)
        ctrl?.abortControllers.get(targetTask.id)?.abort();
        let nextTeam = snap.teamSnapshot;
        let assignedMemberId = targetMember?.id;
        if (!assignedMemberId && params.targetAgentRef) {
          const agents = this.adapter.listAgents();
          const ag = agents.find((a) => a.id === params.targetAgentRef);
          if (!ag || !isAgentAvailableForTeam(ag)) {
            throw new Error(`指定的 Agent（${params.targetAgentRef}）不可用或未就绪。`);
          }
          assignedMemberId = `reassigned-${ag.id}`;
          nextTeam = {
            ...snap.teamSnapshot,
            members: [
              ...snap.teamSnapshot.members,
              {
                id: assignedMemberId,
                name: ag.name,
                agentRef: ag.id,
                role: targetTask.role,
                instructions: "",
                skills: [],
                permission: targetTask.permission,
                maxConcurrency: 1,
              },
            ],
          };
        }

        this.runTx(() => {
          this.storage.db
            .update(teamRunsTable)
            .set({
              teamSnapshotJson: JSON.stringify(nextTeam),
              updatedAt: now,
            })
            .where(eq(teamRunsTable.id, params.runId))
            .run();

          this.storage.db
            .update(teamTasksTable)
            .set({
              revision: targetTask.revision + 1,
              fencingToken: targetTask.fencingToken + 1,
              assignmentJson: JSON.stringify({
                memberId: assignedMemberId,
                binding: "required",
              }),
              state: "ready",
              updatedAt: now,
            })
            .where(
              and(
                eq(teamTasksTable.runId, params.runId),
                eq(teamTasksTable.id, targetTask.id)
              )
            )
            .run();
        });

        this.bus.recordDecision({
          runId: params.runId,
          authority: "user",
          title: `切换任务「${targetTask.title}」执行成员`,
          rationale: params.note || `用户显式将任务交由 ${assignedMemberId} 接手`,
          impactedTaskIds: [targetTask.id],
          proposedBy: "user",
          approvedBy: "user",
        });

        return {
          ok: true,
          run: this.getState(params.runId),
          note: `已停止旧 Attempt 并递增 fencingToken，任务「${targetTask.title}」已交由新成员接手。`,
        };
      }

      case "update_goal": {
        const patch: PlanPatch = params.planPatch ?? {
          expectedPlanVersion: snap.planVersion,
          reason: params.note || "用户中途调整目标或约束",
          addTasks: [],
          cancelTaskIds: [],
          supersedeTaskIds: [],
          updateGoalContract: params.goalContract,
          requiresUserApproval: false,
        };

        const check = validatePlanPatch({
          patch,
          currentPlanVersion: snap.planVersion,
          currentTasks: snap.tasks,
          team: snap.teamSnapshot,
          currentPlanRevisions: snap.usage.planRevisions,
          authorizedScope: snap.authorizedScope,
          existingArtifactIds: new Set(snap.artifacts.map((a) => a.ref.id)),
        });
        if (!check.valid) {
          throw new Error(`计划变更校验失败：${check.errors.join("；")}`);
        }

        const nextPlanVersion = snap.planVersion + 1;
        const nextGoal: GoalContract | undefined =
          patch.updateGoalContract
            ? {
                ...patch.updateGoalContract,
                version: (snap.goalContract?.version ?? 0) + 1,
              }
            : snap.goalContract
              ? {
                  ...snap.goalContract,
                  version: snap.goalContract.version + 1,
                  constraints: params.note
                    ? [...snap.goalContract.constraints, params.note]
                    : snap.goalContract.constraints,
                }
              : {
                  version: 2,
                  objective: snap.objective,
                  successCriteria: [],
                  constraints: params.note ? [params.note] : [],
                  nonGoals: [],
                };

        this.runTx(() => {
          // Cancel requested tasks & abort active ones
          for (const cid of patch.cancelTaskIds) {
            ctrl?.abortControllers.get(cid)?.abort();
            const t = snap.tasks.find((x) => x.id === cid);
            if (!t) continue;
            this.storage.db
              .update(teamTasksTable)
              .set({
                state: "cancelled",
                fencingToken: t.fencingToken + 1,
                updatedAt: now,
              })
              .where(
                and(
                  eq(teamTasksTable.runId, params.runId),
                  eq(teamTasksTable.id, cid)
                )
              )
              .run();
          }

          // Mark superseded tasks cleanly while preserving historical records (A19)
          for (const sid of patch.supersedeTaskIds) {
            const t = snap.tasks.find((x) => x.id === sid);
            if (!t) continue;
            this.storage.db
              .update(teamTasksTable)
              .set({
                state: "superseded",
                revision: t.revision + 1,
                fencingToken: t.fencingToken + 1,
                updatedAt: now,
              })
              .where(
                and(
                  eq(teamTasksTable.runId, params.runId),
                  eq(teamTasksTable.id, sid)
                )
              )
              .run();
          }

          if (patch.addTasks.length > 0) {
            this.insertTasksFromProposal(
              params.runId,
              {
                objective: patch.reason,
                planVersion: nextPlanVersion,
                tasks: patch.addTasks,
              },
              now
            );
          }

          const nextUsage: TeamRunUsage = {
            ...snap.usage,
            planRevisions: snap.usage.planRevisions + 1,
            totalTasks: snap.usage.totalTasks + patch.addTasks.length,
          };

          this.storage.db
            .update(teamRunsTable)
            .set({
              planVersion: nextPlanVersion,
              goalContractJson: JSON.stringify(nextGoal),
              workingStateVersion: new WorkingStateStore(this.storage).get(snap.conversationId).version,
              contextMessageSeq: this.storage.sqlite.query<{ seq: number }, [string]>("SELECT MAX(seq) AS seq FROM messages WHERE conversation_id=?").get(snap.conversationId)?.seq ?? 0,
              usageJson: JSON.stringify(nextUsage),
              updatedAt: now,
            })
            .where(eq(teamRunsTable.id, params.runId))
            .run();
        });

        this.bus.recordDecision({
          runId: params.runId,
          authority: "user",
          title: `目标/计划更新至 v${nextPlanVersion}`,
          rationale: patch.reason,
          impactedTaskIds: [
            ...patch.cancelTaskIds,
            ...patch.supersedeTaskIds,
            ...patch.addTasks.map((t) => t.id),
          ],
          proposedBy: "user",
          approvedBy: "user",
        });

        return {
          ok: true,
          run: this.getState(params.runId),
          note: `已更新目标与计划至 v${nextPlanVersion}，历史记录已保留。`,
        };
      }

      case "approve": {
        this.storage.db
          .update(teamRunsTable)
          .set({
            authorizedScopeJson: JSON.stringify({
              ...snap.authorizedScope,
              allowWrite: true,
            }),
            state: snap.state === "waiting_for_input" ? "running" : snap.state,
            updatedAt: now,
          })
          .where(eq(teamRunsTable.id, params.runId))
          .run();
        return {
          ok: true,
          run: this.getState(params.runId),
          note: "已确认授权，继续执行。",
        };
      }
    }
  }

  /**
   * Startup Crash Recovery (Section 14.2 & A12):
   * Reconciles orphaned active runs/attempts after process restart without duplicating side effects.
   */
  recoverInterruptedRuns(): { recoveredRunIds: string[] } {
    const rows = this.storage.db
      .select()
      .from(teamRunsTable)
      .all()
      .filter((r) => ACTIVE_RUN_STATES.has(r.state as TeamRunState));

    const recoveredRunIds: string[] = [];
    const now = new Date().toISOString();

    for (const row of rows) {
      if (this.activeControls.has(row.id)) continue;
      this.runTx(() => {
        const activeAttempts = this.storage.db
          .select()
          .from(teamAttemptsTable)
          .where(eq(teamAttemptsTable.runId, row.id))
          .all()
          .filter((a) => a.state === "claimed" || a.state === "running");

        for (const att of activeAttempts) {
          this.storage.db
            .update(teamAttemptsTable)
            .set({
              state: "failed",
              failureClass: "transient",
              errorMessage: "进程重启中断，原 Attempt 已隔离回收。",
              finishedAt: now,
            })
            .where(eq(teamAttemptsTable.id, att.id))
            .run();
        }

        const runningTasks = this.storage.db
          .select()
          .from(teamTasksTable)
          .where(eq(teamTasksTable.runId, row.id))
          .all()
          .filter((t) => t.state === "running");

        for (const t of runningTasks) {
          this.storage.db
            .update(teamTasksTable)
            .set({
              state: "ready",
              fencingToken: t.fencingToken + 1,
              updatedAt: now,
            })
            .where(
              and(
                eq(teamTasksTable.runId, row.id),
                eq(teamTasksTable.id, t.id)
              )
            )
            .run();
        }

        this.storage.db
          .update(teamRunsTable)
          .set({
            state: "paused",
            errorMessage: "检测到进程重启，已保留已完成成果与证据，等待确认恢复。",
            updatedAt: now,
          })
          .where(eq(teamRunsTable.id, row.id))
          .run();
      });
      recoveredRunIds.push(row.id);
    }

    return { recoveredRunIds };
  }

  /**
   * Public fencing-checked submission hook (also directly testable for A13 stale late Attempt rejection!).
   */
  submitAttemptResult(params: {
    runId: string;
    taskId: string;
    attemptId: string;
    fencingToken: number;
    outputText: string;
  }): { accepted: boolean; reason?: string } {
    const now = new Date().toISOString();
    const taskRow = this.storage.db
      .select()
      .from(teamTasksTable)
      .where(
        and(
          eq(teamTasksTable.runId, params.runId),
          eq(teamTasksTable.id, params.taskId)
        )
      )
      .limit(1)
      .get();

    if (!taskRow) {
      return { accepted: false, reason: "Task does not exist." };
    }

    // Invariant 2 & A13: Stale fencing token MUST be rejected without mutating task state!
    if (params.fencingToken !== taskRow.fencingToken) {
      this.storage.db
        .update(teamAttemptsTable)
        .set({
          state: "stale_rejected",
          errorMessage: `过期 fencingToken (${params.fencingToken} != ${taskRow.fencingToken})，已拒绝迟到提交。`,
          finishedAt: now,
        })
        .where(eq(teamAttemptsTable.id, params.attemptId))
        .run();
      return {
        accepted: false,
        reason: `Stale fencing token ${params.fencingToken} (current ${taskRow.fencingToken}).`,
      };
    }

    this.storage.db
      .update(teamAttemptsTable)
      .set({
        state: "submitted",
        outputSummary: stripAllTeamProtocolTags(params.outputText).slice(0, 1200),
        finishedAt: now,
      })
      .where(eq(teamAttemptsTable.id, params.attemptId))
      .run();

    this.storage.db
      .update(teamTasksTable)
      .set({
        state: "submitted",
        updatedAt: now,
      })
      .where(
        and(
          eq(teamTasksTable.runId, params.runId),
          eq(teamTasksTable.id, params.taskId)
        )
      )
      .run();

    return { accepted: true };
  }

  // --------------------------------------------------------------------------
  // Internal Scheduler & Execution Driver (Section 8.2)
  // --------------------------------------------------------------------------

  private spawnRunDriver(runId: string, preExistingDirtyFiles: Set<string>): void {
    const run = this.getState(runId);
    let resolveCompletion!: (snap: TeamRunSnapshot) => void;
    const completionPromise = new Promise<TeamRunSnapshot>((resolve) => {
      resolveCompletion = resolve;
    });

    const ctrl: ActiveTeamRunControl = {
      cancelled: false,
      abortControllers: new Map(),
      worktreesByTask: new Map(this.storage.sqlite.query<{ task_id: string; git_root: string; worktree_path: string; write_scope_json: string; manifest_json: string }, [string]>(
        "SELECT * FROM team_workspaces WHERE run_id=? AND status='retained' ORDER BY rowid"
      ).all(runId).map(row => [row.task_id, { gitRoot: row.git_root, worktreePath: row.worktree_path, writeScope: JSON.parse(row.write_scope_json), baseline: JSON.parse(row.manifest_json) }])),
      baseline: (() => {
        const row = this.storage.sqlite.query<{ manifest_json: string }, [string]>("SELECT manifest_json FROM team_workspace_baselines WHERE run_id=?").get(runId);
        if (!row) throw new Error("Missing persisted workspace baseline; restart requires a new run.");
        return JSON.parse(row.manifest_json);
      })(),
      preExistingDirtyFiles,
      completionPromise,
      resolveCompletion,
    };
    this.workspace.acquireLock(run.projectId, runId);
    this.activeControls.set(runId, ctrl);

    void this.driveRun(runId, ctrl)
      .catch(async (err) => {
        ctrl.cancelled = true;
        for (const controller of ctrl.abortControllers.values()) controller.abort();
        await Promise.allSettled([...this.runningTaskPromises.entries()].filter(([key]) => key.startsWith(`${runId}:`)).map(([, promise]) => promise));
        const msg = err instanceof Error ? err.message : String(err);
        this.finalizeRun(runId, "failed", {
          errorCode: "TEAM_RUNTIME_ERROR",
          errorMessage: msg,
        });
      })
      .finally(async () => {
        await Promise.allSettled([...this.runningTaskPromises.entries()].filter(([key]) => key.startsWith(`${runId}:`)).map(([, promise]) => promise));
        this.cleanupRunWorktrees(ctrl);
        const finalSnap = this.getState(runId);
        this.workspace.releaseLock(finalSnap.projectId, runId);
        ctrl.resolveCompletion(finalSnap);
        this.activeControls.delete(runId);
      });
  }

  private async driveRun(
    runId: string,
    ctrl: ActiveTeamRunControl
  ): Promise<void> {
    let snap = this.getState(runId);

    // Phase 0: Mission Planning when no initial task DAG was pre-built
    if (snap.state === "planning" && snap.tasks.length === 0) {
      const planned = await this.runLeaderPlanningPhase(runId, ctrl);
      if (!planned) return;
      snap = this.getState(runId);
    }

    // Main deterministic scheduling loop
    while (!ctrl.cancelled) {
      snap = this.getState(runId);
      if (snap.state === "cancelled" || snap.state === "paused") return;

      if (new WorkingStateStore(this.storage).get(snap.conversationId).version !== (snap.workingStateVersion ?? 0)) {
        this.invalidateWorkingState(snap.conversationId, new WorkingStateStore(this.storage).get(snap.conversationId).version);
        snap = this.getState(runId);
      }
      // Pause check: stop dispatching new work once requested
      if (snap.pauseRequested) {
        const activePromises = [...this.runningTaskPromises.entries()].filter(([key]) => key.startsWith(`${runId}:`)).map(([, promise]) => promise);
        if (activePromises.length === 0) {
          this.updateRunState(runId, "paused");
          return;
        }
        await Promise.race(activePromises);
        continue;
      }

      // Budget check: maxTurns (A23)
      if (snap.usage.totalTurns >= snap.teamSnapshot.policy.maxTurns) {
        this.finalizeRun(runId, "partial", {
          errorCode: "BUDGET_EXHAUSTED",
          errorMessage: `已达到团队轮次预算上限（maxTurns=${snap.teamSnapshot.policy.maxTurns}），已保留全部阶段性成果。`,
        });
        return;
      }

      // 1. Reconcile dependencies: promote pending -> ready, or block tasks whose dependency permanently failed (A06)
      this.reconcileTaskDependencies(runId);
      snap = this.getState(runId);

      // 2. Check circular wait deadlock across active consult questions (A16)
      const waitCycle = this.bus.detectCircularWait(runId);
      if (waitCycle) {
        this.bus.recordDecision({
          runId,
          authority: "leader",
          title: "检测到成员循环等待（死锁），自动升级处理",
          rationale: `检测到循环等待链：${waitCycle.join(" -> ")}，已停止互相等待并交由负责人/用户裁决。`,
          proposedBy: "kernel",
        });
        this.finalizeRun(runId, "partial", {
          errorCode: "CIRCULAR_WAIT_DEADLOCK",
          errorMessage: `检测到成员循环等待（${waitCycle.join(" → ")}），已阻止无限消耗并等待人工决策。`,
        });
        return;
      }

      // 3. Pick eligible `ready` tasks respecting maxParallelTasks & user takeover
      const activeCount = snap.tasks.filter((t) => t.state === "running").length;
      const slotsAvailable = Math.max(
        0,
        snap.teamSnapshot.policy.maxParallelTasks - activeCount
      );

      const readyTasks = snap.tasks
        .filter((t) => t.state === "ready")
        .filter(
          (t) =>
            !(
              snap.authorizedScope.userTakeoverActive &&
              t.permission === "write"
            )
        )
        .sort((a, b) => b.priority - a.priority);

      if (readyTasks.length > 0 && slotsAvailable > 0) {
        const toLaunch = readyTasks.slice(0, slotsAvailable);
        // Determine if multiple write tasks are launching concurrently -> isolate each in Git worktree (A04)
        const concurrentWriters =
          toLaunch.filter(
            (t) => t.executorKind === "agent" && t.permission === "write"
          ).length +
          snap.tasks.filter(
            (t) =>
              t.state === "running" &&
              t.executorKind === "agent" &&
              t.permission === "write"
          ).length;

        const isolateWrites = concurrentWriters > 1;

        for (const task of toLaunch) {
          const p = this.executeSingleTask(runId, task.id, ctrl, {
            isolateInWorktree: isolateWrites && task.permission === "write",
          }).finally(() => {
            this.runningTaskPromises.delete(`${runId}:${task.id}`);
          });
          this.runningTaskPromises.set(`${runId}:${task.id}`, p);
        }
      }

      // 4. If tasks are running in parallel, wait for ANY one to finish before next scheduling tick
      const runPromises = [...this.runningTaskPromises.entries()]
        .filter(([k]) => k.startsWith(`${runId}:`))
        .map(([, p]) => p);

      if (runPromises.length > 0) {
        await Promise.race(runPromises);
        continue;
      }

      // 5. No tasks running and none ready -> Evaluate completion / replan / terminal state!
      snap = this.getState(runId);
      const stillReady = snap.tasks.some((t) => t.state === "ready");
      if (stillReady) continue;

      const hasFailed = snap.tasks.some((t) => t.state === "failed");
      const hasBlocked = snap.tasks.some((t) => t.state === "blocked");
      const allDone = snap.tasks.every((t) =>
        ["succeeded", "cancelled", "superseded"].includes(t.state)
      );

      const actualSnapshot = captureWorkspaceManifest(this.adapter.getProjectPath(snap.projectId)).snapshotRef;
      if (allDone && !hasFailed && !hasBlocked) {
        const pendingContributions = [...ctrl.worktreesByTask.values()].some(w => changedManifestPaths(w.baseline, captureWorkspaceManifest(w.worktreePath)).length > 0);
        if (pendingContributions || actualSnapshot !== snap.candidateSnapshotRef) {
          this.storage.db.update(teamRunsTable).set({ candidateSnapshotRef: actualSnapshot }).where(eq(teamRunsTable.id, runId)).run();
          this.finalizeRun(runId, "partial", {
            errorCode: pendingContributions ? "UNINTEGRATED_CONTRIBUTIONS" : "CANDIDATE_CHANGED",
            errorMessage: pendingContributions ? "Worktree contributions still require integration; their directories were retained." : "Workspace changed after the candidate was checked; verification must be repeated.",
          });
          return;
        }
      }
      this.storage.db.update(teamRunsTable).set({ candidateSnapshotRef: actualSnapshot }).where(eq(teamRunsTable.id, runId)).run();
      snap = this.getState(runId);
      if (snap.goalContract) {
        this.updateRunState(runId, "verifying");
        const evalRes = this.qualityGate.evaluateGoalContract({
          goalContract: snap.goalContract,
          currentSnapshotRef:
            snap.candidateSnapshotRef ?? snap.baselineSnapshotRef ?? "snap-init",
          verifications: snap.verifications,
          artifacts: snap.artifacts,
          issues: snap.issues,
          tasks: snap.tasks,
        });

        this.emitTeamEvent(
          snap.projectId,
          snap.conversationId,
          runId,
          "team.goal.evaluated",
          {
            satisfied: evalRes.satisfied,
            unmetCount: evalRes.unmetCriteria.length,
            openBlockingIssues: evalRes.openBlockingIssues.length,
          }
        );

        if (evalRes.satisfied && !hasFailed && !hasBlocked) {
          this.finalizeRun(runId, "succeeded", {
            deliverySummary: this.buildDeliverySummary(snap, "succeeded"),
          });
          return;
        }

        // Bounded replanning if all tasks finished but GoalContract is still unmet (A10)
        if (
          allDone &&
          snap.usage.planRevisions < snap.teamSnapshot.policy.maxPlanRevisions &&
          snap.teamSnapshot.leaderMemberId
        ) {
          const reason = evalRes.unmetCriteria
            .map((c) => `${c.description}: ${c.reason}`)
            .join("；");
          const replanned = await this.runLeaderPlanningPhase(runId, ctrl, reason);
          if (replanned) continue;
        }

        const reasonSummary = [
          ...evalRes.unmetCriteria.map((c) => `${c.description}（${c.reason}）`),
          ...evalRes.openBlockingIssues.map((i) => `${i.id}: ${i.actual}`),
        ].join("；");
        this.finalizeRun(runId, snap.milestones.succeeded > 0 ? "partial" : "failed", {
          errorCode: "GOAL_NOT_MET",
          errorMessage:
            reasonSummary || "所有任务已结束，但目标契约尚未满足或预算已耗尽。",
          deliverySummary: this.buildDeliverySummary(
            snap,
            snap.milestones.succeeded > 0 ? "partial" : "failed",
            reasonSummary
          ),
        });
        return;
      }

      // Non-Mission Task/Ask completion evaluation
      const openBlocking = snap.issues.filter(
        (i) =>
          i.state !== "resolved" &&
          i.state !== "wontfix" &&
          (i.severity === "blocker" || i.severity === "high")
      );
      if (!hasFailed && !hasBlocked && openBlocking.length === 0 && allDone) {
        this.finalizeRun(runId, "succeeded", {
          deliverySummary: this.buildDeliverySummary(snap, "succeeded"),
        });
      } else {
        const finalState: TeamRunState =
          snap.milestones.succeeded > 0 ? "partial" : "failed";
        const errMsg = hasBlocked
          ? "存在阻塞任务未能解除。"
          : openBlocking.length > 0
            ? `存在未解决缺陷：${openBlocking.map((i) => `${i.id}(${i.actual})`).join("；")}`
            : "部分任务执行失败，已保留已完成成果。";
        this.finalizeRun(runId, finalState, {
          errorCode: hasBlocked ? "TASK_BLOCKED" : "PARTIAL_OR_FAILED",
          errorMessage: errMsg,
          deliverySummary: this.buildDeliverySummary(snap, finalState, errMsg),
        });
      }
      return;
    }
  }

  private async runLeaderPlanningPhase(
    runId: string,
    ctrl: ActiveTeamRunControl,
    replanReason?: string
  ): Promise<boolean> {
    const snap = this.getState(runId);
    const leaderMember =
      snap.teamSnapshot.members.find(
        (m) => m.id === snap.teamSnapshot.leaderMemberId
      ) ?? snap.teamSnapshot.members[0];

    if (!leaderMember) {
      this.finalizeRun(runId, "failed", {
        errorCode: "NO_LEADER",
        errorMessage: "未配置负责人成员，无法生成目标计划。",
      });
      return false;
    }

    const nextVersion = replanReason ? snap.planVersion + 1 : snap.planVersion;
    const temporaryTeam = !snap.workflowId && snap.intent.strategy === "chain" && snap.intent.needsPlanning;
    const allowDirectReply = !temporaryTeam && !replanReason;
    const promptText = buildLeaderMissionPlanPrompt({
      objective: snap.objective,
      team: snap.teamSnapshot,
      planVersion: nextVersion,
      existingGoal: snap.goalContract,
      replanReason,
      temporaryTeamScope: temporaryTeam ? snap.authorizedScope.allowWrite ? "write" : "readonly" : undefined,
    });

    const projectPath = this.adapter.getProjectPath(snap.projectId);
    const maxRetries = 2;
    let lastError = "";

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      if (ctrl.cancelled) return false;
      const ac = new AbortController();
      ctrl.abortControllers.set("leader-plan", ac);
      this.incrementUsage(runId, { totalTurns: 1 });
      const res = await this.adapter.execute({
        projectId: snap.projectId,
        conversationId: snap.conversationId,
        workingStateVersion: snap.workingStateVersion ?? 0,
        contextMessageSeq: snap.contextMessageSeq ?? 0,
        runId,
        taskId: `leader-plan-v${nextVersion}`,
        attemptId: `att-plan-${randomUUID().slice(0, 8)}`,
        agentId: leaderMember.agentRef,
        memberId: leaderMember.id,
        role: "leader",
        cwd: projectPath,
        permission: "readonly",
        silentStream: true,
        promptText:
          attempt === 1
            ? promptText
            : allowDirectReply
              ? `${promptText}\n\nPrevious response was rejected by Kernel:\n${lastError}\nPlease emit either <codeteams_reply>...</codeteams_reply> (if you can answer directly without delegation) or a corrected <codeteams_plan> JSON (if team delegation is needed).`
              : `${promptText}\n\nPrevious plan proposal was rejected by Kernel:\n${lastError}\nPlease emit a corrected <codeteams_plan> JSON.`,
        signal: ac.signal,
      });
      ctrl.abortControllers.delete("leader-plan");

      if (!res.ok) {
        lastError = res.errorMessage ?? "Leader 执行失败";
        continue;
      }

      if (allowDirectReply) {
        const directReply = parseLeaderDirectReply(res.outputText);
        if (directReply !== null) {
          const now = new Date().toISOString();
          const updatedIntent: CollaborationIntent = {
            ...snap.intent,
            kind: "ask",
            strategy: "direct",
            needsPlanning: false,
            needsApproval: false,
          };
          this.storage.db
            .update(teamRunsTable)
            .set({
              intentJson: JSON.stringify(updatedIntent),
              updatedAt: now,
            })
            .where(eq(teamRunsTable.id, runId))
            .run();

          this.adapter.appendConversationNotice?.({
            projectId: snap.projectId,
            conversationId: snap.conversationId,
            runId,
            agentId: leaderMember.agentRef,
            role: "assistant",
            content: directReply,
            metadata: {
              teamRunId: runId,
              teamMemberId: leaderMember.id,
              leaderDirectReply: true,
              ...(res.turnUsage
                ? { turnUsage: res.turnUsage }
                : {
                    ...(typeof res.turnElapsedMs === "number"
                      ? { turnElapsedMs: res.turnElapsedMs }
                      : {}),
                    ...(typeof res.turnDurationMs === "number"
                      ? { turnDurationMs: res.turnDurationMs }
                      : {}),
                  }),
            },
          });

          this.finalizeRun(runId, "succeeded", {
            deliverySummary: directReply,
          });
          return false;
        }
      }

      const parsed = parseLeaderPlanProposal(res.outputText);
      if (!parsed.proposal) {
        lastError = parsed.error ?? "计划格式无效";
        continue;
      }

      if (temporaryTeam) {
        const assigned = new Set(parsed.proposal.tasks.filter(t => t.executorKind === "agent").map(t => t.memberId));
        const missing = snap.teamSnapshot.members.filter(member => !assigned.has(member.id));
        const unbound = parsed.proposal.tasks.some(t => t.executorKind === "agent" && (!t.memberId || t.binding !== "required"));
        if (missing.length || unbound) {
          lastError = `每个被点名的成员都需要明确绑定的任务。未分配：${missing.map(m => m.name).join("、") || "无"}。`;
          continue;
        }
        if (!snap.authorizedScope.allowExternalCommands) {
          for (const task of parsed.proposal.tasks) delete task.verificationCommand;
        }
      }

      const check = validatePlanProposal({
        proposal: parsed.proposal,
        team: snap.teamSnapshot,
        authorizedScope: snap.authorizedScope,
        existingArtifactIds: new Set(snap.artifacts.map((a) => a.ref.id)),
      });
      if (!check.valid) {
        lastError = check.errors.join("；");
        continue;
      }

      const now = new Date().toISOString();
      this.runTx(() => {
        this.insertTasksFromProposal(runId, parsed.proposal!, now);
        const curSnap = this.getState(runId);
        this.storage.db
          .update(teamRunsTable)
          .set({
            state: "running",
            planVersion: nextVersion,
            goalContractJson: parsed.proposal!.goalContract
              ? JSON.stringify({
                  ...parsed.proposal!.goalContract,
                  version: nextVersion,
                })
              : curSnap.goalContract
                ? JSON.stringify(curSnap.goalContract)
                : null,
            usageJson: JSON.stringify({
              ...curSnap.usage,
              totalTasks: curSnap.usage.totalTasks + parsed.proposal!.tasks.length,
              planRevisions: replanReason
                ? curSnap.usage.planRevisions + 1
                : curSnap.usage.planRevisions,
            }),
            updatedAt: now,
          })
          .where(eq(teamRunsTable.id, runId))
          .run();
      });

      this.emitTeamEvent(
        snap.projectId,
        snap.conversationId,
        runId,
        "team.plan.applied",
        {
          planVersion: nextVersion,
          taskCount: parsed.proposal.tasks.length,
          replan: Boolean(replanReason),
        }
      );
      return true;
    }

    // Invalid plan after bounded retries -> pause / fail honestly, NEVER execute guessed plan (Section 7)
    this.finalizeRun(runId, replanReason ? "partial" : "paused", {
      errorCode: "INVALID_PLAN_PROPOSAL",
      errorMessage: `Leader 提议的计划未通过程序校验（${lastError}），已暂停等待人工处理。`,
    });
    return false;
  }

  private async executeSingleTask(
    runId: string,
    taskId: string,
    ctrl: ActiveTeamRunControl,
    opts: { isolateInWorktree: boolean }
  ): Promise<void> {
    const claimed = this.claimTaskAttempt(runId, taskId);
    if (!claimed) return;

    const { task, attempt, member } = claimed;
    const snap = this.getState(runId);
    const mainCwd = this.adapter.getProjectPath(snap.projectId);

    this.emitTeamEvent(
      snap.projectId,
      snap.conversationId,
      runId,
      "team.attempt.claimed",
      {
        taskId: task.id,
        attemptId: attempt.id,
        memberId: member.id,
        fencingToken: attempt.fencingToken,
      }
    );

    // System deterministic task (e.g. Integrator / trusted verification runner)
    if (task.executorKind === "system") {
      await this.executeSystemTask(runId, task, attempt, ctrl, mainCwd);
      return;
    }

    // Prepare workspace (isolated Git worktree when parallel writers exist)
    let effectiveCwd = mainCwd;
    if (opts.isolateInWorktree && task.permission === "write") {
      const wt = this.workspace.createIsolatedWorktree(
        mainCwd,
        `${runId}-${attempt.attemptNumber}`,
        task.id
      );
      if (wt) {
        effectiveCwd = wt.worktreePath;
        ctrl.worktreesByTask.set(task.id, {
          gitRoot: wt.gitRoot,
          worktreePath: wt.worktreePath,
          writeScope: task.writeScope,
          baseline: captureWorkspaceManifest(wt.worktreePath),
        });
        const info = ctrl.worktreesByTask.get(task.id)!;
        this.storage.sqlite.query("INSERT INTO team_workspaces(worktree_path,run_id,task_id,git_root,manifest_json,write_scope_json) VALUES (?,?,?,?,?,?)")
          .run(wt.worktreePath, runId, task.id, wt.gitRoot, JSON.stringify(info.baseline), JSON.stringify(task.writeScope));
        this.storage.db
          .update(teamAttemptsTable)
          .set({ workspaceRef: wt.worktreePath })
          .where(eq(teamAttemptsTable.id, attempt.id))
          .run();
      } else {
        throw new Error("Isolated worktree could not be prepared; parallel writes were stopped.");
      }
    }

    // Lock concrete input ArtifactRefs before starting Attempt (Section 11.2)
    const taskArtifactIds = [...task.consumesArtifactIds];
    if (!snap.workflowId && snap.intent.strategy === "chain" && snap.intent.needsPlanning) {
      for (const artifact of snap.artifacts) {
        if (task.dependencies.includes(artifact.taskId) && !taskArtifactIds.includes(artifact.ref.id)) taskArtifactIds.push(artifact.ref.id);
      }
    }
    const { refs: lockedRefs } = this.artifacts.resolveLockedInputs(
      runId,
      taskArtifactIds
    );
    const inputArtifacts: TeamArtifact[] = [];
    for (const ref of lockedRefs) {
      const art = this.artifacts.read(runId, ref.id, ref.version);
      if (art) inputArtifacts.push(art);
    }
    if (lockedRefs.length > 0) {
      this.storage.db
        .update(teamTasksTable)
        .set({
          inputsJson: JSON.stringify(lockedRefs),
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
        )
        .run();
    }

    // Snapshot files before attempt to detect real changes & writeScope violations
    const beforeManifest = captureWorkspaceManifest(effectiveCwd);

    // Fetch unread inbox messages bound to this member & mark read
    const boundCtx = {
      runId,
      memberId: member.id,
      role: member.role,
      taskId: task.id,
    };
    const pendingMsgs = this.bus.getInbox(boundCtx, { unreadOnly: true });
    if (pendingMsgs.length > 0) {
      this.bus.markRead(
        runId,
        pendingMsgs.map((m) => m.id)
      );
    }

    const currentSnapshotRef =
      snap.candidateSnapshotRef ?? snap.baselineSnapshotRef ?? "snap-init";
    const promptText = buildTaskContextPackage({
      runId,
      team: snap.teamSnapshot,
      member,
      task,
      goalContract: snap.goalContract,
      snapshotRef: currentSnapshotRef,
      inputArtifacts,
      decisions: snap.decisions,
      pendingMessages: pendingMsgs,
      openIssues: snap.issues.filter(
        (i) =>
          i.state !== "resolved" &&
          (!i.suspectedOwnerMemberId || i.suspectedOwnerMemberId === member.id)
      ),
    });

    const ac = new AbortController();
    ctrl.abortControllers.set(task.id, ac);
    this.storage.db
      .update(teamAttemptsTable)
      .set({ state: "running", startedAt: new Date().toISOString() })
      .where(eq(teamAttemptsTable.id, attempt.id))
      .run();
    this.incrementUsage(runId, { totalTurns: 1 });

    this.emitTeamEvent(
      snap.projectId,
      snap.conversationId,
      runId,
      "team.attempt.started",
      {
        taskId: task.id,
        attemptId: attempt.id,
        memberId: member.id,
        agentId: member.agentRef,
      }
    );

    let result: TeamAgentExecutionResult;
    try {
      result = await this.adapter.execute({
        projectId: snap.projectId,
        conversationId: snap.conversationId,
        workingStateVersion: snap.workingStateVersion ?? 0,
        contextMessageSeq: snap.contextMessageSeq ?? 0,
        runId,
        taskId: task.id,
        attemptId: attempt.id,
        agentId: member.agentRef,
        memberId: member.id,
        role: task.role,
        cwd: effectiveCwd,
        permission: task.permission,
        promptText,
        signal: ac.signal,
      });
    } catch (err) {
      result = {
        ok: false,
        outputText: "",
        failureClass: "transient",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    } finally {
      ctrl.abortControllers.delete(task.id);
    }

    if (ctrl.cancelled) return;

    // Fencing check before committing ANY side effects from this Attempt (A13)
    const latestTaskRow = this.storage.db
      .select()
      .from(teamTasksTable)
      .where(
        and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
      )
      .limit(1)
      .get();
    if (!latestTaskRow || latestTaskRow.fencingToken !== attempt.fencingToken) {
      this.storage.db
        .update(teamAttemptsTable)
        .set({
          state: "stale_rejected",
          errorMessage: "fencingToken 已失效，结果被丢弃。",
          finishedAt: new Date().toISOString(),
        })
        .where(eq(teamAttemptsTable.id, attempt.id))
        .run();
      return;
    }

    this.storage.db.update(teamAttemptsTable).set({ sessionRef: result.sessionRef ?? null, contextPacketRef: result.contextPacketRef ?? null })
      .where(eq(teamAttemptsTable.id, attempt.id)).run();

    // Handle execution failure (only retry explicit transient errors, A12)
    if (!result.ok) {
      const fClass: TeamFailureClass = result.failureClass ?? "unknown";
      const now = new Date().toISOString();
      this.storage.db
        .update(teamAttemptsTable)
        .set({
          state: "failed",
          failureClass: fClass,
          stopReason: result.stopReason ?? null,
          errorMessage: result.errorMessage ?? "Agent 执行失败",
          finishedAt: now,
        })
        .where(eq(teamAttemptsTable.id, attempt.id))
        .run();

      const canRetry =
        fClass === "transient" && task.attemptCount < task.maxAttempts;
      this.storage.db
        .update(teamTasksTable)
        .set({
          state: canRetry ? "ready" : "failed",
          blockedReason: canRetry
            ? undefined
            : `${fClass}: ${result.errorMessage ?? "执行失败"}`,
          updatedAt: now,
        })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
        )
        .run();
      return;
    }

    // Parse & execute validated structured collaboration actions (A14, A15, A16, A21)
    const actions = parseStructuredTeamActions(result.outputText);
    const producedArtifacts: TeamArtifact[] = [];
    let askedQuestionId: string | null = null;

    for (const act of actions) {
      if (act.tool === "artifact_publish") {
        const pub = this.artifacts.publish({
          projectId: snap.projectId,
          runId,
          taskId: task.id,
          attemptId: attempt.id,
          producerMemberId: member.id,
          artifactId: act.artifactId,
          kind: act.kind,
          summary: act.summary,
          contentText: act.content,
          inputRefs: lockedRefs,
          snapshotRef: currentSnapshotRef,
        });
        producedArtifacts.push(pub.artifact);
        this.emitTeamEvent(
          snap.projectId,
          snap.conversationId,
          runId,
          "team.artifact.published",
          {
            artifactId: pub.artifact.ref.id,
            version: pub.artifact.ref.version,
            taskId: task.id,
            supersededTaskIds: pub.supersededTaskIds,
          }
        );
      } else if (act.tool === "team_send") {
        this.bus.send({
          sender: boundCtx,
          team: snap.teamSnapshot,
          to: {
            memberId: act.toMemberId,
            role: act.toRole,
            channel: act.channel,
          },
          kind: "message",
          body: act.body,
        });
      } else if (act.tool === "team_ask") {
        const sent = this.bus.send({
          sender: boundCtx,
          team: snap.teamSnapshot,
          to: { memberId: act.toMemberId, role: act.toRole },
          kind: "question",
          body: act.body,
        });
        this.emitTeamEvent(
          snap.projectId,
          snap.conversationId,
          runId,
          "team.message.sent",
          {
            messageId: sent.message.id,
            kind: "question",
            from: member.id,
            to: sent.message.to,
          }
        );

        // If asking member blocks current task -> suspend & release slot + spawn lightweight consult task (A15)
        // Guard: if the target member is a pending downstream task waiting on THIS task, do NOT self-block
        // (the handoff happens automatically once this task finishes; the message is already in their inbox!).
        const targetIsWaitingDownstream =
          Boolean(sent.message.to.memberId) &&
          snap.tasks.some(
            (t) =>
              t.assignment.memberId === sent.message.to.memberId &&
              t.dependencies.includes(task.id) &&
              (t.state === "pending" || t.state === "ready")
          );
        if (
          act.blockCurrentTask &&
          sent.message.to.memberId &&
          !targetIsWaitingDownstream &&
          task.role !== "consult"
        ) {
          askedQuestionId = sent.message.id;
          this.handleConsultSuspend(runId, task, attempt, sent.message.id, sent.message.to.memberId, act.body);
        }
      } else if (act.tool === "team_reply") {
        let replyArtRef: TeamArtifactRef[] = [];
        if (act.artifactId && act.artifactContent) {
          const pub = this.artifacts.publish({
            projectId: snap.projectId,
            runId,
            taskId: task.id,
            attemptId: attempt.id,
            producerMemberId: member.id,
            artifactId: act.artifactId,
            kind: "contract",
            summary: `答复咨询并发布 ${act.artifactId}`,
            contentText: act.artifactContent,
            snapshotRef: currentSnapshotRef,
          });
          producedArtifacts.push(pub.artifact);
          replyArtRef = [pub.artifact.ref];
        }
        const origQ = this.bus
          .listMessages(runId)
          .find((m) => m.id === act.questionId);
        this.bus.send({
          sender: boundCtx,
          team: snap.teamSnapshot,
          to: { memberId: origQ?.fromMemberId },
          kind: "answer",
          body: act.body,
          replyTo: act.questionId,
          correlationId: origQ?.correlationId ?? act.questionId,
          artifactRefs: replyArtRef,
        });
        this.wakeTasksWaitingOnQuestion(runId, act.questionId);
      } else if (act.tool === "issue_create") {
        const created = this.bus.createIssue({
          runId,
          taskId: task.id,
          severity: act.severity,
          foundBy: member.id,
          snapshotRef: currentSnapshotRef,
          criterion: act.criterion,
          expected: act.expected,
          actual: act.actual,
          suspectedOwnerMemberId: act.suspectedOwnerMemberId,
        });
        this.emitTeamEvent(
          snap.projectId,
          snap.conversationId,
          runId,
          "team.issue.created",
          {
            issueId: created.issue.id,
            severity: created.issue.severity,
            deduplicated: created.deduplicated,
          }
        );
      }
    }

    // If this task suspended waiting for a consult reply, stop here cleanly (slot released!)
    if (askedQuestionId) {
      return;
    }

    // Clean visible output text (strip all internal protocol tags)
    const cleanOutput = stripAllTeamProtocolTags(result.outputText);

    // Auto-publish declared output contracts when agent delivered substantial content without explicit tool tag
    if (cleanOutput.length >= 10) {
      for (const contract of task.outputContracts) {
        if (!producedArtifacts.some((a) => a.ref.id === contract.artifactId)) {
          const pub = this.artifacts.publish({
            projectId: snap.projectId,
            runId,
            taskId: task.id,
            attemptId: attempt.id,
            producerMemberId: member.id,
            artifactId: contract.artifactId,
            kind: contract.kind,
            summary: `${task.title} 交付成果`,
            contentText: cleanOutput,
            inputRefs: lockedRefs,
            snapshotRef: currentSnapshotRef,
          });
          producedArtifacts.push(pub.artifact);
        }
      }
      if (producedArtifacts.length === 0) {
        const defaultKind: TeamArtifact["kind"] =
          task.role === "reviewer" || task.role === "verifier"
            ? "review-report"
            : task.role === "writer"
              ? "document"
              : task.permission === "readonly"
                ? "answer"
                : "patch";
        const pub = this.artifacts.publish({
          projectId: snap.projectId,
          runId,
          taskId: task.id,
          attemptId: attempt.id,
          producerMemberId: member.id,
          artifactId: `${task.id}-output`,
          kind: defaultKind,
          summary: `${task.title} 输出`,
          contentText: cleanOutput,
          inputRefs: lockedRefs,
          snapshotRef: currentSnapshotRef,
        });
        producedArtifacts.push(pub.artifact);
      }
    }

    // Audit real workspace edits & writeScope violations (A20)
    const changedFilesInAttempt = changedManifestPaths(beforeManifest, captureWorkspaceManifest(effectiveCwd));
    const writeScopeViolations =
      task.permission === "readonly"
        ? changedFilesInAttempt
        : auditWriteScope(changedFilesInAttempt, task.writeScope);

    // Submit Attempt through fencing-checked boundary (Running -> Submitted)
    const sub = this.submitAttemptResult({
      runId,
      taskId: task.id,
      attemptId: attempt.id,
      fencingToken: attempt.fencingToken,
      outputText: result.outputText,
    });
    if (!sub.accepted) return;

    this.emitTeamEvent(
      snap.projectId,
      snap.conversationId,
      runId,
      "team.task.submitted",
      {
        taskId: task.id,
        attemptId: attempt.id,
        changedFiles: changedFilesInAttempt,
        artifacts: producedArtifacts.map((a) => `${a.ref.id}@v${a.ref.version}`),
      }
    );

    // Move to Verifying state & run Quality Gate (Submitted -> Verifying -> Succeeded / NeedsRevision)
    const verifyNow = new Date().toISOString();
    this.storage.db
      .update(teamTasksTable)
      .set({ state: "verifying", updatedAt: verifyNow })
      .where(and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id)))
      .run();

    // Update candidateSnapshotRef if this non-isolated write task modified files directly
    let postTaskSnapshotRef = currentSnapshotRef;
    if (!opts.isolateInWorktree && changedFilesInAttempt.length > 0) {
      postTaskSnapshotRef = this.integrator.captureSnapshot(
        snap.projectId,
        mainCwd
      ).snapshotRef;
      this.storage.db
        .update(teamRunsTable)
        .set({
          candidateSnapshotRef: postTaskSnapshotRef,
          updatedAt: verifyNow,
        })
        .where(eq(teamRunsTable.id, runId))
        .run();
    }

    const evidenceCheck = this.qualityGate.verifyTaskSubmission({
      task,
      outputText: cleanOutput,
      producedArtifacts,
      changedFilesInAttempt,
      writeScopeViolations,
    });

    if (!evidenceCheck.accepted) {
      this.markTaskVerificationFailed(
        runId,
        task,
        attempt,
        evidenceCheck.reasons.join("；"),
        writeScopeViolations.length > 0 ? "permission_denied" : "invalid_output"
      );
      return;
    }

    // Optional trusted system verification command bound to this task
    if (task.verificationCommand) {
      const sysVer = this.qualityGate.runSystemCommandVerification({
        runId,
        taskId: task.id,
        cwd: effectiveCwd,
        command: task.verificationCommand,
        snapshotRef: captureWorkspaceManifest(effectiveCwd).snapshotRef,
        goalVersion: snap.goalContract?.version ?? 1,
      });
      this.emitTeamEvent(
        snap.projectId,
        snap.conversationId,
        runId,
        "team.verification.completed",
        {
          verificationId: sysVer.id,
          verdict: sysVer.verdict,
          snapshotRef: sysVer.snapshotRef,
        }
      );
      if (sysVer.verdict !== "pass") {
        this.markTaskVerificationFailed(
          runId,
          task,
          attempt,
          sysVer.summary,
          "verification_failed"
        );
        return;
      }
    }

    // If this task IS a reviewer / verifier task, record bound verification & handle REWORK attribution (A09, A24)
    if (task.role === "reviewer" || task.role === "verifier") {
      const parsedVerdict = parseReviewVerdict(cleanOutput);
      const hasNaturalReworkCue =
        parsedVerdict !== "rework" &&
        !/VERDICT\s*:\s*PASS/i.test(cleanOutput) &&
        /(再改一下|修改一下|改一下|补充一下|修复一下|有出入|需要修改|请.+修改|让.+改)/i.test(
          cleanOutput
        );
      const verdict = hasNaturalReworkCue ? "rework" : parsedVerdict;
      const verRec = this.qualityGate.recordVerification({
        runId,
        taskId: task.id,
        executor: "agent_reviewer",
        verifierMemberId: member.id,
        snapshotRef: postTaskSnapshotRef,
        goalVersion: snap.goalContract?.version ?? 1,
        verdict: verdict === "pass" ? "pass" : "fail",
        summary: cleanOutput.slice(0, 1200),
        artifactId: producedArtifacts[0]?.ref.id,
      });
      this.emitTeamEvent(
        snap.projectId,
        snap.conversationId,
        runId,
        "team.verification.completed",
        {
          verificationId: verRec.id,
          verdict: verRec.verdict,
          snapshotRef: verRec.snapshotRef,
          verifierMemberId: member.id,
        }
      );

      if (verdict === "rework") {
        // Persist the reviewer's natural review feedback in the chat transcript BEFORE triggering rework!
        this.adapter.appendConversationNotice?.({
          projectId: snap.projectId,
          conversationId: snap.conversationId,
          runId,
          nodeRunId: attempt.id,
          agentId: member.agentRef,
          role: "assistant",
          content:
            cleanOutput
              .replace(/\n?\s*VERDICT\s*:\s*(?:PASS|REWORK|FAIL)\s*$/i, "")
              .trim() || `审核发现需要修订的问题。`,
          metadata: {
            teamRunId: runId,
            teamTaskId: task.id,
            teamMemberId: member.id,
            ...(Array.isArray(result.segments) && result.segments.length > 0
              ? { segments: result.segments }
              : {}),
            ...(result.turnUsage
              ? { turnUsage: result.turnUsage }
              : {
                  ...(typeof result.turnElapsedMs === "number"
                    ? { turnElapsedMs: result.turnElapsedMs }
                    : {}),
                  ...(typeof result.turnDurationMs === "number"
                    ? { turnDurationMs: result.turnDurationMs }
                    : {}),
                }),
          },
        });
        this.handleReviewerRework(runId, task, attempt, member, cleanOutput, postTaskSnapshotRef);
        return;
      } else {
        this.bus.resolveIssuesForSnapshot(runId);
      }
    }

    // If this was a consult task answering a waiting question, wake blocked parent task cleanly
    if (task.role === "consult" && task.waitingQuestionId) {
      const alreadyAnswered = this.bus
        .listMessages(runId)
        .some((m) => m.replyTo === task.waitingQuestionId);
      if (!alreadyAnswered) {
        const origQ = this.bus
          .listMessages(runId)
          .find((m) => m.id === task.waitingQuestionId);
        this.bus.send({
          sender: boundCtx,
          team: snap.teamSnapshot,
          to: { memberId: origQ?.fromMemberId },
          kind: "answer",
          body: cleanOutput || "已答复咨询问题。",
          replyTo: task.waitingQuestionId,
          correlationId: origQ?.correlationId ?? task.waitingQuestionId,
          artifactRefs: producedArtifacts.map((a) => a.ref),
        });
        this.wakeTasksWaitingOnQuestion(runId, task.waitingQuestionId);
      }
    }

    // Mark Attempt & Task Succeeded!
    const doneNow = new Date().toISOString();
    this.runTx(() => {
      this.storage.db
        .update(teamAttemptsTable)
        .set({ state: "succeeded", finishedAt: doneNow })
        .where(eq(teamAttemptsTable.id, attempt.id))
        .run();
      this.storage.db
        .update(teamTasksTable)
        .set({ state: "succeeded", updatedAt: doneNow })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
        )
        .run();
    });

    this.emitTeamEvent(
      snap.projectId,
      snap.conversationId,
      runId,
      "team.task.succeeded",
      {
        taskId: task.id,
        memberId: member.id,
        artifacts: producedArtifacts.map((a) => `${a.ref.id}@v${a.ref.version}`),
      }
    );

    this.adapter.appendConversationNotice?.({
      projectId: snap.projectId,
      conversationId: snap.conversationId,
      runId,
      nodeRunId: attempt.id,
      agentId: member.agentRef,
      role: "assistant",
      content:
        cleanOutput
          .replace(/\n?\s*VERDICT\s*:\s*(?:PASS|REWORK|FAIL)\s*$/i, "")
          .trim() || `已完成任务「${task.title}」。`,
      metadata: {
        teamRunId: runId,
        teamTaskId: task.id,
        teamMemberId: member.id,
        ...(Array.isArray(result.segments) && result.segments.length > 0
          ? { segments: result.segments }
          : {}),
        ...(result.turnUsage
          ? { turnUsage: result.turnUsage }
          : {
              ...(typeof result.turnElapsedMs === "number"
                ? { turnElapsedMs: result.turnElapsedMs }
                : {}),
              ...(typeof result.turnDurationMs === "number"
                ? { turnDurationMs: result.turnDurationMs }
                : {}),
            }),
      },
    });
  }

  private async executeSystemTask(
    runId: string,
    task: TeamTask,
    attempt: TeamAttempt,
    ctrl: ActiveTeamRunControl,
    mainCwd: string
  ): Promise<void> {
    const snap = this.getState(runId);
    const now = new Date().toISOString();

    if (task.role === "integrator") {
      const contribs = [...ctrl.worktreesByTask.entries()].map(
        ([tid, info]) => ({
          taskId: tid,
          worktreePath: info.worktreePath,
          writeScope: info.writeScope,
          baseline: info.baseline,
        })
      );

      const integRes = this.integrator.integrateWorktrees({
        projectId: snap.projectId,
        mainCwd,
        preExistingDirtyFiles: ctrl.preExistingDirtyFiles,
        baseline: ctrl.baseline,
        contributions: contribs,
      });

      this.artifacts.publish({
        projectId: snap.projectId,
        runId,
        taskId: task.id,
        attemptId: attempt.id,
        producerMemberId: "system",
        artifactId: "candidate-snapshot",
        kind: "commit",
        summary: integRes.summary,
        contentText: JSON.stringify(integRes, null, 2),
        snapshotRef: integRes.candidateSnapshotRef,
      });

      if (!integRes.ok) {
        this.bus.createIssue({
          runId,
          taskId: task.id,
          severity: "blocker",
          foundBy: "system-integrator",
          snapshotRef: integRes.candidateSnapshotRef,
          criterion: "无冲突集成与写入范围合规",
          expected: "全部并行改动无冲突且在 writeScope 内",
          actual: integRes.summary,
        });
        this.markTaskVerificationFailed(
          runId,
          task,
          attempt,
          integRes.summary,
          integRes.scopeViolations.length > 0 ? "permission_denied" : "conflict"
        );
        return;
      }

      // Member checks belong to their isolated candidates. Run them again against the assembled main candidate.
      for (const command of new Set(snap.tasks.filter(t => t.state === "succeeded" && t.verificationCommand).map(t => t.verificationCommand!))) {
        const verification = this.qualityGate.runSystemCommandVerification({
          runId, taskId: task.id, cwd: mainCwd, command,
          snapshotRef: integRes.candidateSnapshotRef, goalVersion: snap.goalContract?.version ?? 1,
        });
        if (verification.verdict !== "pass") {
          this.markTaskVerificationFailed(runId, task, attempt, verification.summary, "verification_failed");
          return;
        }
      }
      this.cleanupRunWorktrees(ctrl, true);

      this.runTx(() => {
        this.storage.db
          .update(teamRunsTable)
          .set({
            candidateSnapshotRef: integRes.candidateSnapshotRef,
            updatedAt: now,
          })
          .where(eq(teamRunsTable.id, runId))
          .run();
        this.storage.db
          .update(teamAttemptsTable)
          .set({
            state: "succeeded",
            outputSummary: integRes.summary,
            finishedAt: now,
          })
          .where(eq(teamAttemptsTable.id, attempt.id))
          .run();
        this.storage.db
          .update(teamTasksTable)
          .set({ state: "succeeded", updatedAt: now })
          .where(
            and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
          )
          .run();
      });

      this.emitTeamEvent(
        snap.projectId,
        snap.conversationId,
        runId,
        "team.task.succeeded",
        {
          taskId: task.id,
          candidateSnapshotRef: integRes.candidateSnapshotRef,
          appliedFiles: integRes.appliedFiles,
        }
      );
      return;
    }

    // Generic system verification command task
    if (task.verificationCommand) {
      const curSnapRef = captureWorkspaceManifest(mainCwd).snapshotRef;
      this.storage.db.update(teamRunsTable).set({ candidateSnapshotRef: curSnapRef }).where(eq(teamRunsTable.id, runId)).run();
      const ver = this.qualityGate.runSystemCommandVerification({
        runId,
        taskId: task.id,
        cwd: mainCwd,
        command: task.verificationCommand,
        snapshotRef: curSnapRef,
        goalVersion: snap.goalContract?.version ?? 1,
      });
      if (ver.verdict !== "pass") {
        this.markTaskVerificationFailed(
          runId,
          task,
          attempt,
          ver.summary,
          "verification_failed"
        );
        return;
      }
    }

    this.runTx(() => {
      this.storage.db
        .update(teamAttemptsTable)
        .set({ state: "succeeded", finishedAt: now })
        .where(eq(teamAttemptsTable.id, attempt.id))
        .run();
      this.storage.db
        .update(teamTasksTable)
        .set({ state: "succeeded", updatedAt: now })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
        )
        .run();
    });
  }

  private handleConsultSuspend(
    runId: string,
    task: TeamTask,
    attempt: TeamAttempt,
    questionId: string,
    targetMemberId: string,
    questionBody: string
  ): void {
    const snap = this.getState(runId);
    const now = new Date().toISOString();

    // Check consult round budget (A23)
    if (snap.usage.consultRounds >= snap.teamSnapshot.policy.maxConsultRounds) {
      this.storage.db
        .update(teamTasksTable)
        .set({
          state: "failed",
          blockedReason: `已达到最大咨询轮次限制（maxConsultRounds=${snap.teamSnapshot.policy.maxConsultRounds}）。`,
          updatedAt: now,
        })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
        )
        .run();
      return;
    }

    const consultTaskId = `consult-${questionId.slice(-6)}`;
    this.runTx(() => {
      // Suspend asking Attempt so execution slot is immediately freed (A15)
      this.storage.db
        .update(teamAttemptsTable)
        .set({
          state: "suspended",
          outputSummary: `已提交咨询问题（${questionId}），挂起等待回复并释放执行槽。`,
          finishedAt: now,
        })
        .where(eq(teamAttemptsTable.id, attempt.id))
        .run();

      this.storage.db
        .update(teamTasksTable)
        .set({
          state: "blocked",
          blockedReason: `等待 ${targetMemberId} 答复咨询（${questionId}）`,
          waitingQuestionId: questionId,
          updatedAt: now,
        })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
        )
        .run();

      // Create lightweight read-only consult task for targetMemberId
      this.storage.db
        .insert(teamTasksTable)
        .values({
          id: consultTaskId,
          runId,
          revision: 1,
          title: `咨询回复：${questionBody.slice(0, 26)}`,
          objective: `成员 ${attempt.memberId} 向你发起咨询（questionId="${questionId}"）：\n${questionBody}\n\n请直接给出明确答复（如需修订契约，可附带 <codeteams_action>{"tool":"team_reply","questionId":"${questionId}","body":"...","artifactId":"...","artifactContent":"..."}</codeteams_action>）。`,
          role: "consult",
          executorKind: "agent",
          assignmentJson: JSON.stringify({
            memberId: targetMemberId,
            binding: "required",
          }),
          dependenciesJson: "[]",
          inputsJson: "[]",
          consumesArtifactIdsJson: "[]",
          outputContractsJson: "[]",
          acceptanceCriteriaJson: JSON.stringify(["明确回答提问并附依据"]),
          readScopeJson: JSON.stringify(["*"]),
          writeScopeJson: "[]",
          permission: "readonly",
          state: "ready",
          fencingToken: 0,
          maxAttempts: 1,
          attemptCount: 0,
          reworkCount: 0,
          maxRework: 0,
          priority: 100, // High priority so blocked parent unblocks fast
          waitingQuestionId: questionId,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    });

    this.incrementUsage(runId, { consultRounds: 1, totalTasks: 1 });
    this.emitTeamEvent(
      snap.projectId,
      snap.conversationId,
      runId,
      "team.task.blocked",
      {
        taskId: task.id,
        questionId,
        waitingOn: targetMemberId,
        consultTaskId,
      }
    );
  }

  private wakeTasksWaitingOnQuestion(runId: string, questionId: string): void {
    const now = new Date().toISOString();
    const blocked = this.storage.db
      .select()
      .from(teamTasksTable)
      .where(
        and(
          eq(teamTasksTable.runId, runId),
          eq(teamTasksTable.state, "blocked"),
          eq(teamTasksTable.waitingQuestionId, questionId)
        )
      )
      .all();

    for (const t of blocked) {
      this.storage.db
        .update(teamTasksTable)
        .set({
          state: "ready",
          revision: t.revision + 1,
          blockedReason: null,
          waitingQuestionId: null,
          updatedAt: now,
        })
        .where(and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, t.id)))
        .run();
    }
  }

  private handleReviewerRework(
    runId: string,
    reviewTask: TeamTask,
    reviewAttempt: TeamAttempt,
    reviewer: TeamMemberIdentity,
    feedback: string,
    snapshotRef: string
  ): void {
    const snap = this.getState(runId);
    const now = new Date().toISOString();

    // Find the upstream write/dev task to attribute rework (A09):
    // 1. Respect explicit suspectedOwnerMemberId on open issue if present
    // 2. Trace through system integrator dependencies to find the actual developer/implementer task
    // 3. Fallback to any non-writer write task, then any write task
    const existingOpen = this.bus
      .listIssues(runId)
      .filter((i) => i.taskId === reviewTask.id && i.state === "open");
    const suspectedOwner = existingOpen.find(
      (i) => i.suspectedOwnerMemberId
    )?.suspectedOwnerMemberId;

    const expandedDeps = new Set<string>(reviewTask.dependencies);
    for (const depId of reviewTask.dependencies) {
      const depTask = snap.tasks.find((t) => t.id === depId);
      if (depTask && depTask.executorKind === "system") {
        for (const sub of depTask.dependencies) expandedDeps.add(sub);
      }
    }

    const isDevRole = (role: string) =>
      [
        "developer",
        "backend",
        "frontend",
        "implement",
        "implementer",
        "coder",
        "engineer",
        "builder",
        "executor",
      ].includes(role.toLowerCase());

    const findBestTaskForMember = (memberId: string): TeamTask | undefined => {
      const memberTasks = snap.tasks.filter(
        (t) =>
          t.assignment.memberId === memberId &&
          t.executorKind === "agent" &&
          t.role !== "reviewer" &&
          t.role !== "verifier"
      );
      if (memberTasks.length === 0) return undefined;
      return (
        memberTasks.find(
          (t) =>
            expandedDeps.has(t.id) &&
            t.permission === "write" &&
            isDevRole(t.role)
        ) ??
        memberTasks.find(
          (t) => expandedDeps.has(t.id) && t.permission === "write"
        ) ??
        [...memberTasks]
          .reverse()
          .find((t) => t.permission === "write" && isDevRole(t.role)) ??
        [...memberTasks].reverse().find((t) => t.permission === "write") ??
        memberTasks.find((t) => expandedDeps.has(t.id)) ??
        memberTasks[memberTasks.length - 1]
      );
    };

    // Detect if the reviewer explicitly asked a specific colleague by name/alias to revise
    // (e.g., "我觉得这个项目文档有一点出入啊，codex再改一下吧")
    const feedbackLower = feedback.toLowerCase();
    const explicitlyCalledOutMember = snap.teamSnapshot.members.find((m) => {
      if (m.id === reviewer.id) return false;
      const aliases = new Set<string>([
        m.agentRef.toLowerCase(),
        m.name.toLowerCase(),
      ]);
      if (m.agentRef.includes("antigravity")) aliases.add("agy");
      if (m.agentRef.includes("claude")) aliases.add("cc");
      if (m.agentRef.includes("codebuddy") || m.agentRef.includes("workbuddy")) {
        aliases.add("workbuddy");
        aliases.add("codebuddy");
        aliases.add("wkbuddy");
      }
      for (const al of aliases) {
        if (al.length >= 2 && feedbackLower.includes(al)) {
          // Confirm the mention is near a revision/action word, not merely referencing "看到 codex 的计划书"
          const escaped = al.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (
            new RegExp(
              `(${escaped}[^。！？\\n]{0,16}(改|修|调整|补充|完善|更新|重做|处理))|((请|让|需要)[^。！？\\n]{0,10}${escaped})`,
              "i"
            ).test(feedback)
          ) {
            return true;
          }
        }
      }
      return false;
    });

    const ownerTask =
      (suspectedOwner ? findBestTaskForMember(suspectedOwner) : undefined) ??
      (explicitlyCalledOutMember
        ? findBestTaskForMember(explicitlyCalledOutMember.id)
        : undefined) ??
      snap.tasks.find(
        (t) =>
          expandedDeps.has(t.id) &&
          t.executorKind === "agent" &&
          t.permission === "write" &&
          isDevRole(t.role)
      ) ??
      snap.tasks.find(
        (t) =>
          t.executorKind === "agent" &&
          t.permission === "write" &&
          isDevRole(t.role)
      ) ??
      snap.tasks.find(
        (t) =>
          expandedDeps.has(t.id) &&
          t.executorKind === "agent" &&
          t.permission === "write"
      ) ??
      snap.tasks.find(
        (t) =>
          t.executorKind === "agent" &&
          t.permission === "write" &&
          t.role !== "reviewer" &&
          t.role !== "verifier"
      ) ??
      (!snap.workflowId && snap.intent.strategy === "chain" && snap.intent.needsPlanning
        ? snap.tasks.find(t => expandedDeps.has(t.id) && t.executorKind === "agent" && t.role !== "reviewer" && t.role !== "verifier")
        : undefined);

    // Record defect issue if reviewer didn't already emit structured issue_create
    if (existingOpen.length === 0) {
      this.bus.createIssue({
        runId,
        taskId: reviewTask.id,
        severity: "high",
        foundBy: reviewer.id,
        snapshotRef,
        criterion: reviewTask.acceptanceCriteria[0] || "独立验收通过",
        expected: "全部验收标准通过",
        actual: feedback.slice(0, 500),
        suspectedOwnerMemberId: ownerTask?.assignment.memberId,
      });
    }

    const canRework =
      Boolean(ownerTask) &&
      reviewTask.reworkCount < (!snap.workflowId && snap.intent.strategy === "chain" && snap.intent.needsPlanning ? 1 : reviewTask.maxRework) &&
      snap.usage.totalTasks + 2 <= snap.teamSnapshot.policy.maxTotalTasks;

    if (!canRework || !ownerTask) {
      this.runTx(() => {
        this.storage.db
          .update(teamAttemptsTable)
          .set({
            state: "failed",
            failureClass: "verification_failed",
            errorMessage: "独立验收未通过且返工预算已耗尽。",
            finishedAt: now,
          })
          .where(eq(teamAttemptsTable.id, reviewAttempt.id))
          .run();
        this.storage.db
          .update(teamTasksTable)
          .set({
            state: "failed",
            blockedReason: "独立验收未通过且达到最多返工次数上限。",
            updatedAt: now,
          })
          .where(
            and(
              eq(teamTasksTable.runId, runId),
              eq(teamTasksTable.id, reviewTask.id)
            )
          )
          .run();
      });
      return;
    }

    // Create explicit acyclic fix task + re-verify task (keeps DAG strictly acyclic, Section 6.3!)
    const nextRound = reviewTask.reworkCount + 1;
    const fixTaskId = `rework-${ownerTask.id}-r${nextRound}`;
    const reverifyTaskId = `reverify-${reviewTask.id}-r${nextRound}`;

    this.runTx(() => {
      // Mark current review task as succeeded-with-issues / superseded by reverify
      this.storage.db
        .update(teamAttemptsTable)
        .set({ state: "succeeded", finishedAt: now })
        .where(eq(teamAttemptsTable.id, reviewAttempt.id))
        .run();
      this.storage.db
        .update(teamTasksTable)
        .set({
          state: "succeeded",
          reworkCount: nextRound,
          updatedAt: now,
        })
        .where(
          and(
            eq(teamTasksTable.runId, runId),
            eq(teamTasksTable.id, reviewTask.id)
          )
        )
        .run();

      // Insert Fix Task
      this.storage.db
        .insert(teamTasksTable)
        .values({
          id: fixTaskId,
          runId,
          revision: 1,
          title: ownerTask.permission === "readonly" ? `补充分析：${ownerTask.title}` : `修复缺陷（第 ${nextRound} 轮）：${ownerTask.title}`,
          objective: `请根据独立审查反馈${ownerTask.permission === "readonly" ? "补充原有分析并给出依据" : "修复所有指出的问题并提交验证依据"}：\n${feedback.slice(0, 2000)}`,
          role: ownerTask.role,
          executorKind: "agent",
          assignmentJson: JSON.stringify(ownerTask.assignment),
          dependenciesJson: JSON.stringify([reviewTask.id]),
          inputsJson: "[]",
          consumesArtifactIdsJson: JSON.stringify(ownerTask.consumesArtifactIds),
          outputContractsJson: JSON.stringify(ownerTask.outputContracts),
          acceptanceCriteriaJson: JSON.stringify([
            ownerTask.permission === "readonly" ? "回应审查指出的遗漏" : "修复审查指出的全部缺陷",
            ...ownerTask.acceptanceCriteria,
          ]),
          readScopeJson: JSON.stringify(ownerTask.readScope),
          writeScopeJson: JSON.stringify(ownerTask.writeScope),
          permission: ownerTask.permission,
          verificationCommand: ownerTask.verificationCommand ?? null,
          state: "pending",
          fencingToken: 0,
          maxAttempts: ownerTask.maxAttempts,
          attemptCount: 0,
          reworkCount: nextRound,
          maxRework: ownerTask.maxRework,
          priority: 50,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      // Insert Re-Verification Task depending on Fix Task
      this.storage.db
        .insert(teamTasksTable)
        .values({
          id: reverifyTaskId,
          runId,
          revision: 1,
          title: `复审验收（第 ${nextRound} 轮）：${reviewTask.title}`,
          objective: `${reviewTask.objective}\n\n请复核补充后的成果，并给出 VERDICT: PASS 或 VERDICT: REWORK。`,
          role: reviewTask.role,
          executorKind: "agent",
          assignmentJson: JSON.stringify(reviewTask.assignment),
          dependenciesJson: JSON.stringify([fixTaskId]),
          inputsJson: "[]",
          consumesArtifactIdsJson: "[]",
          outputContractsJson: JSON.stringify(reviewTask.outputContracts),
          acceptanceCriteriaJson: JSON.stringify(reviewTask.acceptanceCriteria),
          readScopeJson: JSON.stringify(reviewTask.readScope),
          writeScopeJson: "[]",
          permission: "readonly",
          verificationCommand: reviewTask.verificationCommand ?? null,
          state: "pending",
          fencingToken: 0,
          maxAttempts: reviewTask.maxAttempts,
          attemptCount: 0,
          reworkCount: nextRound,
          maxRework: reviewTask.maxRework,
          priority: 40,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      for (const dependent of snap.tasks.filter(t => t.dependencies.includes(reviewTask.id) && (t.state === "pending" || t.state === "ready"))) {
        this.storage.db.update(teamTasksTable)
          .set({
            state: "pending",
            dependenciesJson: JSON.stringify(dependent.dependencies.map(dep => dep === reviewTask.id ? reverifyTaskId : dep)),
            updatedAt: now,
          })
          .where(and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, dependent.id)))
          .run();
      }
    });

    this.incrementUsage(runId, { reworkCount: 1, totalTasks: 2 });
  }

  private markTaskVerificationFailed(
    runId: string,
    task: TeamTask,
    attempt: TeamAttempt,
    reason: string,
    failureClass: TeamFailureClass
  ): void {
    const now = new Date().toISOString();
    this.runTx(() => {
      this.storage.db
        .update(teamAttemptsTable)
        .set({
          state: "failed",
          failureClass,
          errorMessage: reason,
          finishedAt: now,
        })
        .where(eq(teamAttemptsTable.id, attempt.id))
        .run();
      this.storage.db
        .update(teamTasksTable)
        .set({
          state: "failed",
          blockedReason: reason,
          updatedAt: now,
        })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, task.id))
        )
        .run();
    });
  }

  /**
   * Atomically claims a `ready` task inside a SQLite transaction:
   * - Enforces Invariant 1 (max 1 active Attempt per Task revision)
   * - Bumps monotonically increasing `fencingToken`
   */
  private claimTaskAttempt(
    runId: string,
    taskId: string
  ): {
    task: TeamTask;
    attempt: TeamAttempt;
    member: TeamMemberIdentity;
  } | null {
    const snap = this.getState(runId);
    const task = snap.tasks.find((t) => t.id === taskId);
    if (!task || task.state !== "ready") return null;

    const member: TeamMemberIdentity =
      task.executorKind === "system"
        ? {
            id: "system",
            name: "系统执行器",
            agentRef: "system",
            role: task.role,
            instructions: "",
            skills: [],
            permission: "write",
            maxConcurrency: 4,
          }
        : this.resolveMemberForTask(snap.teamSnapshot, task);

    const now = new Date().toISOString();
    const nextToken = task.fencingToken + 1;
    const nextAttemptNum = task.attemptCount + 1;
    const attemptId = `att-${randomUUID().slice(0, 10)}`;
    const leaseUntil = Date.now() + 10 * 60_000;

    let claimedOk = false;
    this.runTx(() => {
      const fresh = this.storage.db
        .select({ state: teamTasksTable.state })
        .from(teamTasksTable)
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, taskId))
        )
        .limit(1)
        .get();
      if (!fresh || fresh.state !== "ready") return;

      this.storage.db
        .update(teamTasksTable)
        .set({
          state: "running",
          fencingToken: nextToken,
          attemptCount: nextAttemptNum,
          updatedAt: now,
        })
        .where(
          and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, taskId))
        )
        .run();

      this.storage.db
        .insert(teamAttemptsTable)
        .values({
          id: attemptId,
          runId,
          taskId,
          taskRevision: task.revision,
          attemptNumber: nextAttemptNum,
          memberId: member.id,
          agentId: member.agentRef,
          fencingToken: nextToken,
          leaseUntil,
          state: "claimed",
          createdAt: now,
        })
        .run();

      claimedOk = true;
    });

    if (!claimedOk) return null;

    const updatedSnap = this.getState(runId);
    const updatedTask = updatedSnap.tasks.find((t) => t.id === taskId)!;
    const attempt = updatedSnap.attempts.find((a) => a.id === attemptId)!;
    return { task: updatedTask, attempt, member };
  }

  private resolveMemberForTask(
    team: TeamSnapshot,
    task: TeamTask
  ): TeamMemberIdentity {
    if (task.assignment.memberId) {
      const hit = team.members.find((m) => m.id === task.assignment.memberId);
      if (hit) return hit;
    }
    if (task.assignment.candidateMemberIds) {
      for (const cid of task.assignment.candidateMemberIds) {
        const hit = team.members.find((m) => m.id === cid);
        if (hit) return hit;
      }
    }
    const byRole = team.members.find(
      (m) => m.role.toLowerCase() === task.role.toLowerCase()
    );
    if (byRole) return byRole;
    return team.members[0]!;
  }

  private reconcileTaskDependencies(runId: string): void {
    const snap = this.getState(runId);
    const taskById = new Map(snap.tasks.map((t) => [t.id, t]));
    const now = new Date().toISOString();

    for (const t of snap.tasks) {
      if (t.state !== "pending") continue;
      const deps = t.dependencies
        .map((id) => taskById.get(id))
        .filter((x): x is TeamTask => Boolean(x));

      // Invariant A06: If any upstream dependency permanently failed/cancelled, block downstream task!
      const failedDep = deps.find(
        (d) => d.state === "failed" || d.state === "cancelled"
      );
      if (failedDep) {
        this.storage.db
          .update(teamTasksTable)
          .set({
            state: "blocked",
            blockedReason: `前置任务「${failedDep.title}」未能成功（${failedDep.state}），已阻止下游调度。`,
            updatedAt: now,
          })
          .where(
            and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, t.id))
          )
          .run();
        continue;
      }

      const allDepsSucceeded = deps.every((d) => d.state === "succeeded");
      if (allDepsSucceeded) {
        this.storage.db
          .update(teamTasksTable)
          .set({ state: "ready", updatedAt: now })
          .where(
            and(eq(teamTasksTable.runId, runId), eq(teamTasksTable.id, t.id))
          )
          .run();
      }
    }
  }

  private insertTasksFromProposal(
    runId: string,
    proposal: PlanProposal,
    now: string
  ): void {
    const baseMs = Date.parse(now) || Date.now();
    proposal.tasks.forEach((t, idx) => {
      const taskCreatedAt = new Date(baseMs + idx).toISOString();
      const initialState: TeamTaskState =
        t.dependsOn.length === 0 ? "ready" : "pending";
      this.storage.db
        .insert(teamTasksTable)
        .values({
          id: t.id,
          runId,
          revision: 1,
          title: t.title,
          objective: t.objective,
          role: t.role,
          executorKind: t.executorKind,
          assignmentJson: JSON.stringify({
            memberId: t.memberId,
            candidateMemberIds: t.candidateMemberIds,
            binding: t.binding,
          }),
          dependenciesJson: JSON.stringify(t.dependsOn),
          inputsJson: "[]",
          consumesArtifactIdsJson: JSON.stringify(t.consumes),
          outputContractsJson: JSON.stringify(t.produces),
          acceptanceCriteriaJson: JSON.stringify(t.acceptance),
          readScopeJson: JSON.stringify(t.readScope),
          writeScopeJson: JSON.stringify(t.writeScope),
          permission: t.permission,
          verificationCommand: t.verificationCommand ?? null,
          state: initialState,
          fencingToken: 0,
          maxAttempts: 2,
          attemptCount: 0,
          reworkCount: 0,
          maxRework: 2,
          priority: t.priority,
          createdAt: taskCreatedAt,
          updatedAt: taskCreatedAt,
        })
        .run();
    });
  }

  private previewToPlanProposal(
    preview: ExecutionPreview,
    team: TeamSnapshot
  ): PlanProposal {
    const memberByAgent = new Map(team.members.map((m) => [m.agentRef, m.id]));
    const tasks: PlanTaskProposal[] = preview.tasks.map((pt) => ({
      id: pt.id,
      title: pt.title,
      objective: pt.objective,
      role: pt.role,
      executorKind: pt.executorKind,
      memberId:
        pt.executorKind === "system"
          ? undefined
          : pt.memberId && team.members.some((m) => m.id === pt.memberId)
            ? pt.memberId
            : pt.agentRef
              ? memberByAgent.get(pt.agentRef) ?? team.members[0]?.id
              : team.members[0]?.id,
      binding: pt.binding,
      dependsOn: pt.dependencies,
      consumes: [],
      produces: [],
      acceptance: pt.acceptanceCriteria,
      readScope: ["*"],
      writeScope: pt.writeScope,
      permission: pt.permission,
      priority: 0,
    }));
    return {
      objective: preview.intent.objective,
      planVersion: 1,
      tasks,
    };
  }

  private buildSnapshotForRun(
    workflow: WorkflowRecord | null,
    agents: AgentWithStatus[],
    preview: ExecutionPreview | undefined,
    intent: CollaborationIntent
  ): TeamSnapshot {
    const base = buildTeamSnapshotFromWorkflow(
      workflow,
      agents,
      preview?.teamName ?? "临时协作团队"
    );
    if (!workflow && intent.strategy === "chain" && intent.needsPlanning) {
      const members = intent.memberConstraints.map(constraint => {
        const member = base.members.find(m => m.agentRef === constraint.agentRef)!;
        return { ...member, permission: constraint.permission };
      });
      return { ...base, members, leaderMemberId: members[0]?.id, policy: { ...base.policy, maxPlanRevisions: 0 } };
    }
    const members = [...base.members];
    const hasMemberId = new Set(members.map((m) => m.id));

    for (const c of intent.memberConstraints) {
      const desiredId = c.memberId || `member-${c.agentRef}`;
      if (!hasMemberId.has(desiredId)) {
        const ag = agents.find((a) => a.id === c.agentRef);
        members.push({
          id: desiredId,
          name: ag?.name ?? c.agentRef,
          agentRef: c.agentRef,
          role: c.roleHint ?? "developer",
          instructions: c.taskSummary ?? "",
          skills: [],
          permission: c.permission,
          maxConcurrency: 1,
        });
        hasMemberId.add(desiredId);
      }
    }

    return {
      ...base,
      members,
    };
  }

  private findActiveRunForConversation(
    conversationId: string
  ): string | undefined {
    const rows = this.storage.db
      .select({ id: teamRunsTable.id, state: teamRunsTable.state })
      .from(teamRunsTable)
      .where(eq(teamRunsTable.conversationId, conversationId))
      .orderBy(desc(teamRunsTable.createdAt))
      .limit(5)
      .all();
    return rows.find(
      (r) =>
        ACTIVE_RUN_STATES.has(r.state as TeamRunState) || r.state === "paused"
    )?.id;
  }

  private enqueueOutbox(
    runId: string,
    actionType: string,
    payload: Record<string, unknown>,
    idempotencyKey: string
  ): void {
    this.storage.db
      .insert(teamOutboxTable)
      .values({
        id: `out-${randomUUID().slice(0, 10)}`,
        runId,
        actionType,
        payloadJson: JSON.stringify(payload),
        idempotencyKey,
        status: "pending",
        attempts: 0,
        createdAt: new Date().toISOString(),
      })
      .run();
  }

  private incrementUsage(
    runId: string,
    delta: Partial<TeamRunUsage>
  ): void {
    const row = this.storage.db
      .select({ usageJson: teamRunsTable.usageJson })
      .from(teamRunsTable)
      .where(eq(teamRunsTable.id, runId))
      .limit(1)
      .get();
    if (!row) return;
    const cur = JSON.parse(row.usageJson) as TeamRunUsage;
    const next: TeamRunUsage = {
      totalTurns: cur.totalTurns + (delta.totalTurns ?? 0),
      totalTasks: cur.totalTasks + (delta.totalTasks ?? 0),
      planRevisions: cur.planRevisions + (delta.planRevisions ?? 0),
      consultRounds: cur.consultRounds + (delta.consultRounds ?? 0),
      reworkCount: cur.reworkCount + (delta.reworkCount ?? 0),
    };
    this.storage.db
      .update(teamRunsTable)
      .set({
        usageJson: JSON.stringify(next),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(teamRunsTable.id, runId))
      .run();
  }

  private updateRunState(runId: string, state: TeamRunState): void {
    this.storage.db
      .update(teamRunsTable)
      .set({ state, updatedAt: new Date().toISOString() })
      .where(eq(teamRunsTable.id, runId))
      .run();
  }

  private finalizeRun(
    runId: string,
    state: TeamRunState,
    details?: {
      errorCode?: string;
      errorMessage?: string;
      deliverySummary?: string;
    }
  ): void {
    const now = new Date().toISOString();
    const row = this.storage.db
      .select()
      .from(teamRunsTable)
      .where(eq(teamRunsTable.id, runId))
      .limit(1)
      .get();
    if (!row) return;

    this.storage.db
      .update(teamRunsTable)
      .set({
        state,
        errorCode: details?.errorCode ?? null,
        errorMessage: details?.errorMessage ?? null,
        deliverySummary: details?.deliverySummary ?? null,
        updatedAt: now,
        finishedAt: now,
      })
      .where(eq(teamRunsTable.id, runId))
      .run();

    const completed = this.getState(runId);
    this.adapter.appendConversationNotice?.({ projectId: row.projectId, conversationId: row.conversationId, runId, role: "system",
      content: this.buildDeliverySummary(completed, state, details?.errorMessage),
      metadata: { teamDelivery: true, teamRunId: runId, deliveryState: state, snapshotRef: completed.candidateSnapshotRef,
        goalVersion: completed.goalContract?.version ?? 0, artifacts: completed.artifacts.map(a => a.ref),
        verifications: completed.verifications.map(v => ({ id: v.id, verdict: v.verdict, snapshotRef: v.snapshotRef, goalVersion: v.goalVersion })) } });

    this.emitTeamEvent(
      row.projectId,
      row.conversationId,
      runId,
      "team.run.completed",
      {
        runId,
        state,
        errorCode: details?.errorCode,
        errorMessage: details?.errorMessage,
      }
    );
  }

  private cleanupRunWorktrees(ctrl: ActiveTeamRunControl, integrated = false): void {
    for (const [tid, wt] of ctrl.worktreesByTask.entries()) {
      // Never remove a contribution while its process may still be running.
      if (!integrated && ctrl.abortControllers.size > 0) continue;
      let changed: string[];
      try { changed = changedManifestPaths(wt.baseline, captureWorkspaceManifest(wt.worktreePath)); }
      catch { continue; } // Keep missing/inaccessible paths recorded for recovery; cleanup must not strand the run.
      if (!integrated && changed.length > 0) continue;
      this.workspace.removeIsolatedWorktree(wt.gitRoot, wt.worktreePath, true);
      this.storage.sqlite.query("UPDATE team_workspaces SET status=? WHERE worktree_path=?").run(integrated ? "integrated" : "unchanged", wt.worktreePath);
      ctrl.worktreesByTask.delete(tid);
    }
  }

  private buildDeliverySummary(
    snap: TeamRunSnapshot,
    state: TeamRunState,
    extraReason?: string
  ): string {
    const header =
      state === "succeeded"
        ? `团队「${snap.teamSnapshot.name}」已完成协作交付`
        : state === "partial"
          ? `团队「${snap.teamSnapshot.name}」部分完成（请查看未达成项）`
          : `团队「${snap.teamSnapshot.name}」未能完成`;
    const parts = [
      header,
      `里程碑：${snap.milestones.succeeded}/${snap.milestones.total} 项任务已验收通过`,
      snap.artifacts.length > 0
        ? `版本化成果：${snap.artifacts.map((a) => `${a.ref.id}@v${a.ref.version}`).join("、")}`
        : "",
      extraReason ? `说明：${extraReason}` : "",
    ].filter(Boolean);
    return parts.join(" · ");
  }

  private emitTeamEvent(
    projectId: string,
    conversationId: string,
    runId: string,
    type: string,
    payload: Record<string, unknown>
  ): void {
    this.eventBus.emit({
      projectId,
      conversationId,
      runId,
      type,
      payload,
    });
  }

  private hydrateRunSnapshot(
    row: typeof teamRunsTable.$inferSelect
  ): TeamRunSnapshot {
    const taskRows = this.storage.db
      .select()
      .from(teamTasksTable)
      .where(eq(teamTasksTable.runId, row.id))
      .orderBy(asc(teamTasksTable.createdAt))
      .all();

    const tasks: TeamTask[] = taskRows.map((t) => ({
      id: t.id,
      runId: t.runId,
      revision: t.revision,
      title: t.title,
      objective: t.objective,
      role: t.role,
      executorKind: t.executorKind as "agent" | "system",
      assignment: JSON.parse(t.assignmentJson),
      dependencies: JSON.parse(t.dependenciesJson),
      inputs: JSON.parse(t.inputsJson),
      consumesArtifactIds: JSON.parse(t.consumesArtifactIdsJson),
      outputContracts: JSON.parse(t.outputContractsJson),
      acceptanceCriteria: JSON.parse(t.acceptanceCriteriaJson),
      readScope: JSON.parse(t.readScopeJson),
      writeScope: JSON.parse(t.writeScopeJson),
      permission: t.permission as "write" | "readonly",
      verificationCommand: t.verificationCommand ?? undefined,
      state: t.state as TeamTaskState,
      fencingToken: t.fencingToken,
      maxAttempts: t.maxAttempts,
      attemptCount: t.attemptCount,
      reworkCount: t.reworkCount,
      maxRework: t.maxRework,
      priority: t.priority,
      blockedReason: t.blockedReason ?? undefined,
      waitingQuestionId: t.waitingQuestionId ?? undefined,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    }));

    const attemptRows = this.storage.db
      .select()
      .from(teamAttemptsTable)
      .where(eq(teamAttemptsTable.runId, row.id))
      .orderBy(asc(teamAttemptsTable.createdAt))
      .all();

    const attempts: TeamAttempt[] = attemptRows.map((a) => ({
      id: a.id,
      runId: a.runId,
      taskId: a.taskId,
      taskRevision: a.taskRevision,
      attemptNumber: a.attemptNumber,
      memberId: a.memberId,
      agentId: a.agentId,
      sessionRef: a.sessionRef ?? undefined,
      contextPacketRef: a.contextPacketRef ?? undefined,
      workspaceRef: a.workspaceRef ?? undefined,
      fencingToken: a.fencingToken,
      leaseUntil: a.leaseUntil ?? undefined,
      state: a.state as TeamAttempt["state"],
      failureClass: (a.failureClass as TeamFailureClass | null) ?? undefined,
      stopReason: a.stopReason ?? undefined,
      errorMessage: a.errorMessage ?? undefined,
      outputSummary: a.outputSummary ?? undefined,
      createdAt: a.createdAt,
      startedAt: a.startedAt ?? undefined,
      finishedAt: a.finishedAt ?? undefined,
    }));

    const artifacts = this.artifacts.listByRun(row.id);
    const messages = this.bus.listMessages(row.id);
    const decisions = this.bus.listDecisions(row.id);
    const issues = this.bus.listIssues(row.id);
    const verifications = this.qualityGate.listVerifications(row.id);

    const activeTasks = tasks.filter((t) => t.state !== "cancelled");
    const milestones = {
      total: activeTasks.length,
      succeeded: activeTasks.filter((t) => t.state === "succeeded").length,
      running: activeTasks.filter((t) => t.state === "running").length,
      verifying: activeTasks.filter((t) => t.state === "verifying").length,
      blocked: activeTasks.filter((t) => t.state === "blocked").length,
      failed: activeTasks.filter(
        (t) => t.state === "failed" || t.state === "needs_revision"
      ).length,
    };

    return {
      id: row.id,
      conversationId: row.conversationId,
      projectId: row.projectId,
      workflowId: row.workflowId ?? undefined,
      teamSnapshot: JSON.parse(row.teamSnapshotJson),
      objective: row.objective,
      intent: JSON.parse(row.intentJson),
      goalContract: row.goalContractJson
        ? JSON.parse(row.goalContractJson)
        : undefined,
      planVersion: row.planVersion,
      workingStateVersion: row.workingStateVersion,
      contextMessageSeq: row.contextMessageSeq,
      state: row.state as TeamRunState,
      authorizedScope: JSON.parse(row.authorizedScopeJson),
      baselineSnapshotRef: row.baselineSnapshotRef ?? undefined,
      candidateSnapshotRef: row.candidateSnapshotRef ?? undefined,
      retainedWorktrees: this.storage.sqlite.query<{task_id: string; worktree_path: string}, [string]>("SELECT task_id,worktree_path FROM team_workspaces WHERE run_id=? AND status='retained'").all(row.id)
        .map(w => ({ taskId: w.task_id, path: w.worktree_path })),
      usage: JSON.parse(row.usageJson),
      pauseRequested: Boolean(row.pauseRequested),
      errorCode: row.errorCode ?? undefined,
      errorMessage: row.errorMessage ?? undefined,
      deliverySummary: row.deliverySummary ?? undefined,
      tasks,
      attempts,
      artifacts,
      messages,
      decisions,
      issues,
      verifications,
      milestones,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      finishedAt: row.finishedAt ?? undefined,
    };
  }
}
