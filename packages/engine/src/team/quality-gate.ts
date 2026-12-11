import { captureWorkspaceManifest } from "../workspace-snapshot";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { asc, eq } from "drizzle-orm";
import type {
  GoalContract,
  TeamArtifact,
  TeamIssue,
  TeamTask,
  TeamVerificationRecord,
} from "@codeteams/shared";
import {
  teamVerificationsTable,
  type CodeTeamsStorage,
} from "@codeteams/storage";

// ============================================================================
// Quality Gate & Goal Evaluator (Section 12.2 & 13)
// - "Evidence first": Agent claiming "done" != Succeeded (A07).
// - Every verification record binds snapshotRef + goalVersion + criteriaVersion
//   + verificationConfigDigest; stale evidence is rejected (A08).
// - Trusted system command runner executes real checks and logs exit codes.
// - GoalContract evaluation distinguishes Succeeded vs Partial vs Failed (A10).
// ============================================================================

export interface SubmissionEvidenceCheck {
  accepted: boolean;
  reasons: string[];
}

export interface GoalEvaluationResult {
  satisfied: boolean;
  unmetCriteria: Array<{ id: string; description: string; reason: string }>;
  openBlockingIssues: TeamIssue[];
  staleVerifications: TeamVerificationRecord[];
}

export class TeamQualityGate {
  constructor(private readonly storage: CodeTeamsStorage) {}

  /**
   * Validates that a submitted task actually produced real verifiable output (A07).
   * Rejects empty/placeholder claims without real artifacts or workspace changes.
   */
  verifyTaskSubmission(params: {
    task: TeamTask;
    outputText: string;
    producedArtifacts: TeamArtifact[];
    changedFilesInAttempt: string[];
    writeScopeViolations: string[];
  }): SubmissionEvidenceCheck {
    const {
      task,
      outputText,
      producedArtifacts,
      changedFilesInAttempt,
      writeScopeViolations,
    } = params;
    const reasons: string[] = [];

    if (writeScopeViolations.length > 0) {
      reasons.push(
        `写入越界：修改了超出 writeScope 的文件（${writeScopeViolations.join(", ")}）。`
      );
    }

    const cleanedText = outputText.trim();
    const isBarePlaceholder = /^(done|ok|finished|已完成|完成|好的)[.!。！]?$/i.test(
      cleanedText
    );
    const isReadonlyNoContractTask =
      task.permission === "readonly" && task.outputContracts.length === 0;
    const hasMeaningfulText = isReadonlyNoContractTask
      ? cleanedText.length > 0 && !isBarePlaceholder
      : cleanedText.length >= 10 && !isBarePlaceholder;

    // Check required outputContracts
    for (const contract of task.outputContracts) {
      if (!contract.required) continue;
      const found = producedArtifacts.find(
        (a) => a.ref.id === contract.artifactId
      );
      if (!found) {
        reasons.push(
          `缺少必需交付产物 "${contract.artifactId}"（${contract.kind}）。`
        );
      } else if (
        (found.contentText ?? "").trim().length === 0 &&
        !found.location
      ) {
        reasons.push(`交付产物 "${contract.artifactId}" 内容为空。`);
      }
    }

    // For write/code tasks with no explicit contract, require either real workspace changes OR substantial artifact
    const isCodeWriteTask =
      task.permission === "write" &&
      ["developer", "backend", "frontend", "implement"].includes(
        task.role.toLowerCase()
      );
    if (
      isCodeWriteTask &&
      changedFilesInAttempt.length === 0 &&
      producedArtifacts.filter((a) => a.kind === "patch" || a.kind === "commit" || a.kind === "document")
        .length === 0 &&
      !hasMeaningfulText
    ) {
      reasons.push("编码任务未检测到任何真实代码改动或有效交付产物，不能标记为成功。");
    }

    if (
      !isCodeWriteTask &&
      producedArtifacts.length === 0 &&
      !hasMeaningfulText
    ) {
      reasons.push("任务提交缺少有效成果内容或证据，不能标记为成功。");
    }

    return { accepted: reasons.length === 0, reasons };
  }

  /**
   * Executes a real trusted verification command via system shell (never trusting Agent self-report)
   * and records an immutable verification record bound to `snapshotRef + goalVersion`.
   */
  runSystemCommandVerification(params: {
    runId: string;
    taskId?: string;
    cwd: string;
    command: string;
    snapshotRef: string;
    goalVersion: number;
    criteriaVersion?: number;
    timeoutMs?: number;
  }): TeamVerificationRecord {
    const configDigest = createHash("sha256")
      .update(`${params.command}::${params.cwd}`)
      .digest("hex")
      .slice(0, 16);

    const isWin = process.platform === "win32";
    const shellBin = isWin ? "cmd.exe" : "/bin/sh";
    const shellArgs = isWin ? ["/d", "/s", "/c", `"${params.command}"`] : ["-lc", params.command];

    const before = captureWorkspaceManifest(params.cwd).snapshotRef;
    if (before !== params.snapshotRef) return this.recordVerification({
      runId: params.runId, taskId: params.taskId, executor: "system_runner", snapshotRef: params.snapshotRef,
      goalVersion: params.goalVersion, criteriaVersion: params.criteriaVersion,
      verificationConfigDigest: configDigest, verdict: "unverified", command: params.command,
      summary: "Workspace changed before verification; the requested candidate is stale.",
    });
    const res = spawnSync(shellBin, shellArgs, {
      cwd: params.cwd,
      encoding: "utf8",
      timeout: params.timeoutMs ?? 60_000,
      maxBuffer: 1024 * 1024,
      windowsVerbatimArguments: isWin,
      windowsHide: true,
    });

    const exitCode = typeof res.status === "number" ? res.status : 1;
    let verdict: TeamVerificationRecord["verdict"] =
      res.error ? "unverified" : exitCode === 0 ? "pass" : "fail";
    const combinedOut = `${res.stdout ?? ""}\n${res.stderr ?? ""}`
      .trim()
      .slice(-2000);

    let summary = res.error
      ? `验证命令无法执行：${res.error.message}`
      : exitCode === 0
        ? `系统验证命令通过（exit 0）：${params.command}${combinedOut ? `\n${combinedOut.slice(0, 600)}` : ""}`
        : `系统验证命令失败（exit ${exitCode}）：${params.command}${combinedOut ? `\n${combinedOut.slice(0, 800)}` : ""}`;

    try {
      if (captureWorkspaceManifest(params.cwd).snapshotRef !== before) {
        verdict = "unverified";
        summary = `Workspace changed during verification; rerun checks against the new candidate.\n${summary}`;
      }
    } catch (error) {
      verdict = "unverified";
      summary = `Could not confirm candidate after verification: ${String(error)}`;
    }
    return this.recordVerification({
      runId: params.runId,
      taskId: params.taskId,
      executor: "system_runner",
      snapshotRef: params.snapshotRef,
      goalVersion: params.goalVersion,
      criteriaVersion: params.criteriaVersion ?? params.goalVersion,
      verificationConfigDigest: configDigest,
      verdict,
      command: params.command,
      exitCode,
      summary,
    });
  }

  recordVerification(params: {
    runId: string;
    taskId?: string;
    executor: "system_runner" | "agent_reviewer";
    verifierMemberId?: string;
    snapshotRef: string;
    goalVersion: number;
    criteriaVersion?: number;
    verificationConfigDigest?: string;
    verdict: "pass" | "fail" | "unverified";
    command?: string;
    exitCode?: number;
    summary: string;
    artifactId?: string;
  }): TeamVerificationRecord {
    const id = `ver-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const record: TeamVerificationRecord = {
      id,
      runId: params.runId,
      taskId: params.taskId,
      executor: params.executor,
      verifierMemberId: params.verifierMemberId,
      snapshotRef: params.snapshotRef,
      goalVersion: params.goalVersion,
      criteriaVersion: params.criteriaVersion ?? params.goalVersion,
      verificationConfigDigest: params.verificationConfigDigest ?? "default",
      verdict: params.verdict,
      command: params.command,
      exitCode: params.exitCode,
      summary: params.summary,
      artifactId: params.artifactId,
      createdAt: now,
    };

    this.storage.db
      .insert(teamVerificationsTable)
      .values({
        id: record.id,
        runId: record.runId,
        taskId: record.taskId ?? null,
        executor: record.executor,
        verifierMemberId: record.verifierMemberId ?? null,
        snapshotRef: record.snapshotRef,
        goalVersion: record.goalVersion,
        criteriaVersion: record.criteriaVersion,
        verificationConfigDigest: record.verificationConfigDigest,
        verdict: record.verdict,
        command: record.command ?? null,
        exitCode: record.exitCode ?? null,
        summary: record.summary,
        artifactId: record.artifactId ?? null,
        createdAt: record.createdAt,
      })
      .run();

    return record;
  }

  listVerifications(runId: string): TeamVerificationRecord[] {
    const rows = this.storage.db
      .select()
      .from(teamVerificationsTable)
      .where(eq(teamVerificationsTable.runId, runId))
      .orderBy(asc(teamVerificationsTable.createdAt))
      .all();
    return rows.map((r) => ({
      id: r.id,
      runId: r.runId,
      taskId: r.taskId ?? undefined,
      executor: r.executor as TeamVerificationRecord["executor"],
      verifierMemberId: r.verifierMemberId ?? undefined,
      snapshotRef: r.snapshotRef,
      goalVersion: r.goalVersion,
      criteriaVersion: r.criteriaVersion,
      verificationConfigDigest: r.verificationConfigDigest,
      verdict: r.verdict as TeamVerificationRecord["verdict"],
      command: r.command ?? undefined,
      exitCode: r.exitCode ?? undefined,
      summary: r.summary,
      artifactId: r.artifactId ?? undefined,
      createdAt: r.createdAt,
    }));
  }

  /**
   * Checks whether a verification record is fresh and valid for the current candidate snapshot & goal version (A08).
   */
  isVerificationFresh(
    record: TeamVerificationRecord,
    currentSnapshotRef: string,
    currentGoalVersion: number
  ): boolean {
    return (
      record.snapshotRef === currentSnapshotRef &&
      record.goalVersion === currentGoalVersion
    );
  }

  /**
   * Evaluates Mission completion against GoalContract, fresh verification evidence, and open issues (A08, A10).
   */
  evaluateGoalContract(params: {
    goalContract?: GoalContract;
    currentSnapshotRef: string;
    verifications: TeamVerificationRecord[];
    artifacts: TeamArtifact[];
    issues: TeamIssue[];
    tasks: TeamTask[];
  }): GoalEvaluationResult {
    const {
      goalContract,
      currentSnapshotRef,
      verifications,
      artifacts,
      issues,
      tasks,
    } = params;

    const goalVersion = goalContract?.version ?? 1;
    const staleVerifications = verifications.filter(
      (v) => !this.isVerificationFresh(v, currentSnapshotRef, goalVersion)
    );
    const freshPassVerifications = verifications.filter(
      (v) =>
        v.verdict === "pass" &&
        this.isVerificationFresh(v, currentSnapshotRef, goalVersion)
    );
    const openBlockingIssues = issues.filter(
      (i) =>
        i.state !== "resolved" &&
        i.state !== "wontfix" &&
        (i.severity === "blocker" || i.severity === "high")
    );

    const unmetCriteria: GoalEvaluationResult["unmetCriteria"] = [];

    if (goalContract && goalContract.successCriteria.length > 0) {
      const artifactIds = new Set(artifacts.map((a) => a.ref.id));
      const declaredOutputArtifactIds = new Set(
        tasks.flatMap((t) => t.outputContracts.map((c) => c.artifactId))
      );
      const isArtifactIdLike = (ev: string): boolean =>
        declaredOutputArtifactIds.has(ev) ||
        /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,63}$/.test(ev.trim());
      const hasFreshSystemPass = freshPassVerifications.some(
        (v) => v.executor === "system_runner"
      );
      const hasFreshReviewPass = freshPassVerifications.some(
        (v) => v.executor === "agent_reviewer"
      );

      for (const crit of goalContract.successCriteria) {
        if (!crit.mandatory) continue;
        // Check required evidence items:
        // - Explicit artifact IDs (declared in outputContracts or ASCII slug) must match
        //   an actual artifact, direct verification match, or a fresh system_runner pass.
        // - Free-form descriptive prose emitted by LLM planners is satisfied when the
        //   criterion's verification method has a fresh passing record for the current snapshot.
        const descriptiveEvidenceCovered =
          crit.verificationMethod === "system_runner"
            ? hasFreshSystemPass
            : crit.verificationMethod === "independent_review"
              ? hasFreshReviewPass || hasFreshSystemPass
              : freshPassVerifications.length > 0;

        const missingEvidence = crit.evidenceRequired.filter((ev) => {
          const trimmed = ev.trim();
          if (!trimmed) return false;
          if (artifactIds.has(trimmed)) return false;
          if (
            freshPassVerifications.some(
              (v) =>
                v.artifactId === trimmed ||
                v.summary.toLowerCase().includes(trimmed.toLowerCase()) ||
                v.executor === "system_runner"
            )
          ) {
            return false;
          }
          if (!isArtifactIdLike(trimmed) && descriptiveEvidenceCovered) {
            return false;
          }
          return true;
        });
        if (missingEvidence.length > 0) {
          unmetCriteria.push({
            id: crit.id,
            description: crit.description,
            reason: `缺少对应当前快照（${currentSnapshotRef}）的有效证据：${missingEvidence.join(", ")}`,
          });
          continue;
        }
        if (
          crit.verificationMethod === "system_runner" &&
          !hasFreshSystemPass
        ) {
          unmetCriteria.push({
            id: crit.id,
            description: crit.description,
            reason: "缺少针对当前候选快照的系统级测试通过记录。",
          });
        } else if (
          crit.verificationMethod === "independent_review" &&
          !hasFreshReviewPass
        ) {
          unmetCriteria.push({
            id: crit.id,
            description: crit.description,
            reason: "缺少针对当前候选快照的独立审查通过记录。",
          });
        }
      }
    }

    // Any active verification task that failed or was superseded blocks completion
    const hasFailedOrSuperseded = tasks.some(
      (t) =>
        t.state === "failed" ||
        t.state === "needs_revision" ||
        t.state === "superseded"
    );
    if (hasFailedOrSuperseded && unmetCriteria.length === 0) {
      unmetCriteria.push({
        id: "tasks-health",
        description: "全部必需任务处于有效通过状态",
        reason: "存在失败、待修订或已过期（superseded）的任务尚未重新验收。",
      });
    }

    const satisfied =
      unmetCriteria.length === 0 && openBlockingIssues.length === 0;

    return {
      satisfied,
      unmetCriteria,
      openBlockingIssues,
      staleVerifications,
    };
  }
}
