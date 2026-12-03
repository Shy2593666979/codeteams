import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type {
  TeamArtifactRef,
  TeamBusMessage,
  TeamBusMessageKind,
  TeamDecision,
  TeamIssue,
  TeamSnapshot,
} from "@codeteams/shared";
import {
  teamDecisionsTable,
  teamIssuesTable,
  teamMessagesTable,
  type CodeTeamsStorage,
} from "@codeteams/storage";

// ============================================================================
// TeamBus: Mailbox + Decision Log + Issue Tracker + Deadlock Detection
// (Section 9 & Invariants A15, A16, A21)
// - Sender identity (`fromMemberId`) and `runId` are ALWAYS bound server-side.
// - Never allows privilege escalation or cross-run reads via messages.
// - Detects circular wait (A waits on B, B waits on A) across questions + DAG.
// ============================================================================

export interface BoundAttemptContext {
  runId: string;
  memberId: string;
  role: string;
  taskId?: string;
}

const PRIVILEGE_ESCALATION_PATTERN =
  /(grant\s+admin|bypass\s+permission|override\s+auth|elevate\s+scope|allowWrite\s*[:=]\s*true|disable\s+readonly|修改系统权限|提升权限|跳过审批|越权写入)/i;

export class TeamBus {
  constructor(private readonly storage: CodeTeamsStorage) {}

  /**
   * Resolves a message target `{ memberId?, role?, channel? }` against the Run's Team snapshot.
   */
  resolveTargetMemberId(
    team: TeamSnapshot,
    to: { memberId?: string; role?: string; channel?: "team" }
  ): string | undefined {
    if (to.memberId) {
      const hit = team.members.find((m) => m.id === to.memberId);
      if (hit) return hit.id;
    }
    if (to.role) {
      const hit = team.members.find(
        (m) => m.role.toLowerCase() === to.role!.toLowerCase()
      );
      if (hit) return hit.id;
    }
    return undefined;
  }

  /**
   * Sends a message strictly bound to the server-side `sender` identity (A21).
   */
  send(params: {
    sender: BoundAttemptContext;
    team: TeamSnapshot;
    to: { memberId?: string; role?: string; channel?: "team" };
    kind: TeamBusMessageKind;
    body: string;
    artifactRefs?: TeamArtifactRef[];
    correlationId?: string;
    replyTo?: string;
  }): { message: TeamBusMessage; securityBlocked: boolean; warning?: string } {
    const trimmedBody = params.body.trim().slice(0, 8000);
    if (!trimmedBody) {
      throw new Error("Message body cannot be empty.");
    }

    // Security check (A21): Messages from members can NEVER alter authorization or leak secrets
    const securityBlocked =
      params.sender.role !== "user" &&
      PRIVILEGE_ESCALATION_PATTERN.test(trimmedBody);

    const resolvedMemberId =
      params.to.channel === "team"
        ? undefined
        : this.resolveTargetMemberId(params.team, params.to);

    const normalizedTo =
      params.to.channel === "team"
        ? { channel: "team" as const }
        : {
            ...(resolvedMemberId
              ? { memberId: resolvedMemberId }
              : params.to.memberId
                ? { memberId: params.to.memberId }
                : {}),
            ...(params.to.role ? { role: params.to.role } : {}),
          };

    const now = new Date().toISOString();
    const id = `msg-${randomUUID().slice(0, 12)}`;
    const safeBody = securityBlocked
      ? `[安全提示：消息包含未授权的权限提升请求，已按策略拦截，未修改任何授权边界] ${trimmedBody.slice(0, 400)}`
      : trimmedBody;

    this.storage.db
      .insert(teamMessagesTable)
      .values({
        id,
        runId: params.sender.runId,
        fromMemberId: params.sender.memberId,
        toJson: JSON.stringify(normalizedTo),
        taskId: params.sender.taskId ?? null,
        kind: params.kind,
        body: safeBody,
        artifactRefsJson: JSON.stringify(params.artifactRefs ?? []),
        correlationId: params.correlationId ?? (params.kind === "question" ? id : null),
        replyTo: params.replyTo ?? null,
        deliveryState: "unread",
        createdAt: now,
        updatedAt: now,
      })
      .run();

    // If this is an answer replying to a question, mark the original question as answered
    if (params.kind === "answer" && params.replyTo) {
      this.storage.db
        .update(teamMessagesTable)
        .set({ deliveryState: "answered", updatedAt: now })
        .where(
          and(
            eq(teamMessagesTable.runId, params.sender.runId),
            eq(teamMessagesTable.id, params.replyTo)
          )
        )
        .run();
    }

    return {
      message: {
        id,
        runId: params.sender.runId,
        fromMemberId: params.sender.memberId,
        to: normalizedTo,
        taskId: params.sender.taskId,
        kind: params.kind,
        body: safeBody,
        artifactRefs: params.artifactRefs ?? [],
        correlationId:
          params.correlationId ?? (params.kind === "question" ? id : undefined),
        replyTo: params.replyTo,
        deliveryState: "unread",
        createdAt: now,
        updatedAt: now,
      },
      securityBlocked,
      ...(securityBlocked
        ? { warning: "已拦截来自成员消息的提权尝试，授权范围未变化。" }
        : {}),
    };
  }

  /**
   * Lists inbox messages strictly scoped to `ctx.runId` and `ctx.memberId` / `ctx.role` / team channel.
   */
  getInbox(
    ctx: BoundAttemptContext,
    opts?: { unreadOnly?: boolean }
  ): TeamBusMessage[] {
    const all = this.listMessages(ctx.runId);
    return all.filter((m) => {
      if (m.fromMemberId === ctx.memberId) return false;
      if (opts?.unreadOnly && m.deliveryState !== "unread") return false;
      return (
        m.to.channel === "team" ||
        m.to.memberId === ctx.memberId ||
        (m.to.role && m.to.role.toLowerCase() === ctx.role.toLowerCase())
      );
    });
  }

  markRead(runId: string, messageIds: string[]): void {
    const now = new Date().toISOString();
    for (const id of messageIds) {
      this.storage.db
        .update(teamMessagesTable)
        .set({ deliveryState: "read", updatedAt: now })
        .where(
          and(
            eq(teamMessagesTable.runId, runId),
            eq(teamMessagesTable.id, id),
            eq(teamMessagesTable.deliveryState, "unread")
          )
        )
        .run();
    }
  }

  listMessages(runId: string): TeamBusMessage[] {
    const rows = this.storage.db
      .select()
      .from(teamMessagesTable)
      .where(eq(teamMessagesTable.runId, runId))
      .orderBy(asc(teamMessagesTable.createdAt))
      .all();
    return rows.map((r) => ({
      id: r.id,
      runId: r.runId,
      fromMemberId: r.fromMemberId,
      to: JSON.parse(r.toJson) as TeamBusMessage["to"],
      taskId: r.taskId ?? undefined,
      kind: r.kind as TeamBusMessageKind,
      body: r.body,
      artifactRefs: JSON.parse(r.artifactRefsJson) as TeamArtifactRef[],
      correlationId: r.correlationId ?? undefined,
      replyTo: r.replyTo ?? undefined,
      deliveryState: r.deliveryState as TeamBusMessage["deliveryState"],
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  /**
   * Detects circular wait cycles across active unanswered questions AND pending task dependencies (A16).
   * Returns the cycle path of memberIds if a deadlock exists, otherwise null.
   */
  detectCircularWait(
    runId: string,
    extraWaitEdges: Array<[string, string]> = []
  ): string[] | null {
    const msgs = this.listMessages(runId);
    const adj = new Map<string, Set<string>>();
    const addEdge = (from: string, to: string) => {
      if (!from || !to) return;
      if (!adj.has(from)) adj.set(from, new Set());
      adj.get(from)!.add(to);
    };

    for (const m of msgs) {
      if (
        m.kind === "question" &&
        (m.deliveryState === "unread" || m.deliveryState === "read") &&
        m.to.memberId
      ) {
        addEdge(m.fromMemberId, m.to.memberId);
      }
    }
    for (const [a, b] of extraWaitEdges) {
      addEdge(a, b);
    }

    const visited = new Set<string>();
    const stack = new Set<string>();
    const path: string[] = [];

    const dfs = (node: string): string[] | null => {
      visited.add(node);
      stack.add(node);
      path.push(node);
      for (const nxt of adj.get(node) ?? []) {
        if (!visited.has(nxt)) {
          const hit = dfs(nxt);
          if (hit) return hit;
        } else if (stack.has(nxt)) {
          const idx = path.indexOf(nxt);
          return [...path.slice(idx), nxt];
        }
      }
      stack.delete(node);
      path.pop();
      return null;
    };

    for (const node of adj.keys()) {
      if (!visited.has(node)) {
        const hit = dfs(node);
        if (hit) return hit;
      }
    }
    return null;
  }

  // --------------------------------------------------------------------------
  // Decision Log (Section 9.3)
  // --------------------------------------------------------------------------

  recordDecision(params: {
    runId: string;
    authority: TeamDecision["authority"];
    title: string;
    rationale: string;
    impactedTaskIds?: string[];
    proposedBy: string;
    approvedBy?: string;
  }): TeamDecision {
    const existing = this.listDecisions(params.runId);
    const version = existing.length + 1;
    const id = `dec-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    this.storage.db
      .insert(teamDecisionsTable)
      .values({
        id,
        runId: params.runId,
        version,
        authority: params.authority,
        title: params.title.trim(),
        rationale: params.rationale.trim(),
        impactedTaskIdsJson: JSON.stringify(params.impactedTaskIds ?? []),
        proposedBy: params.proposedBy,
        approvedBy: params.approvedBy ?? null,
        createdAt: now,
      })
      .run();

    return {
      id,
      runId: params.runId,
      version,
      authority: params.authority,
      title: params.title.trim(),
      rationale: params.rationale.trim(),
      impactedTaskIds: params.impactedTaskIds ?? [],
      proposedBy: params.proposedBy,
      approvedBy: params.approvedBy,
      createdAt: now,
    };
  }

  listDecisions(runId: string): TeamDecision[] {
    const rows = this.storage.db
      .select()
      .from(teamDecisionsTable)
      .where(eq(teamDecisionsTable.runId, runId))
      .orderBy(asc(teamDecisionsTable.version))
      .all();
    return rows.map((r) => ({
      id: r.id,
      runId: r.runId,
      version: r.version,
      authority: r.authority as TeamDecision["authority"],
      title: r.title,
      rationale: r.rationale,
      impactedTaskIds: JSON.parse(r.impactedTaskIdsJson) as string[],
      proposedBy: r.proposedBy,
      approvedBy: r.approvedBy ?? undefined,
      createdAt: r.createdAt,
    }));
  }

  // --------------------------------------------------------------------------
  // Issue Tracker (Section 13.1 — dedup + owner attribution)
  // --------------------------------------------------------------------------

  createIssue(params: {
    runId: string;
    taskId?: string;
    severity: TeamIssue["severity"];
    foundBy: string;
    snapshotRef?: string;
    criterion: string;
    expected: string;
    actual: string;
    evidenceArtifactId?: string;
    suspectedOwnerMemberId?: string;
  }): { issue: TeamIssue; deduplicated: boolean } {
    const dedupeKey = `${params.criterion.trim().toLowerCase()}::${params.actual.trim().toLowerCase().slice(0, 120)}`;
    const existing = this.listIssues(params.runId).find(
      (i) => i.dedupeKey === dedupeKey && i.state !== "resolved"
    );
    if (existing) {
      return { issue: existing, deduplicated: true };
    }

    const id = `ISSUE-${randomUUID().slice(0, 6).toUpperCase()}`;
    const now = new Date().toISOString();

    this.storage.db
      .insert(teamIssuesTable)
      .values({
        id,
        runId: params.runId,
        taskId: params.taskId ?? null,
        severity: params.severity,
        foundBy: params.foundBy,
        snapshotRef: params.snapshotRef ?? null,
        criterion: params.criterion,
        expected: params.expected,
        actual: params.actual,
        evidenceArtifactId: params.evidenceArtifactId ?? null,
        suspectedOwnerMemberId: params.suspectedOwnerMemberId ?? null,
        state: "open",
        dedupeKey,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    return {
      deduplicated: false,
      issue: {
        id,
        runId: params.runId,
        taskId: params.taskId,
        severity: params.severity,
        foundBy: params.foundBy,
        snapshotRef: params.snapshotRef,
        criterion: params.criterion,
        expected: params.expected,
        actual: params.actual,
        evidenceArtifactId: params.evidenceArtifactId,
        suspectedOwnerMemberId: params.suspectedOwnerMemberId,
        state: "open",
        dedupeKey,
        createdAt: now,
        updatedAt: now,
      },
    };
  }

  resolveIssuesForSnapshot(runId: string, newSnapshotRef?: string): void {
    const now = new Date().toISOString();
    const open = this.listIssues(runId).filter((i) => i.state !== "resolved");
    for (const iss of open) {
      if (!newSnapshotRef || iss.snapshotRef !== newSnapshotRef) {
        this.storage.db
          .update(teamIssuesTable)
          .set({ state: "resolved", updatedAt: now })
          .where(
            and(
              eq(teamIssuesTable.runId, runId),
              eq(teamIssuesTable.id, iss.id)
            )
          )
          .run();
      }
    }
  }

  listIssues(runId: string): TeamIssue[] {
    const rows = this.storage.db
      .select()
      .from(teamIssuesTable)
      .where(eq(teamIssuesTable.runId, runId))
      .orderBy(asc(teamIssuesTable.createdAt))
      .all();
    return rows.map((r) => ({
      id: r.id,
      runId: r.runId,
      taskId: r.taskId ?? undefined,
      severity: r.severity as TeamIssue["severity"],
      foundBy: r.foundBy,
      snapshotRef: r.snapshotRef ?? undefined,
      criterion: r.criterion,
      expected: r.expected,
      actual: r.actual,
      evidenceArtifactId: r.evidenceArtifactId ?? undefined,
      suspectedOwnerMemberId: r.suspectedOwnerMemberId ?? undefined,
      state: r.state as TeamIssue["state"],
      dedupeKey: r.dedupeKey ?? undefined,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }
}
