import { createHash } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import type {
  TeamArtifact,
  TeamArtifactKind,
  TeamArtifactRef,
} from "@codeteams/shared";
import {
  teamArtifactsTable,
  teamTasksTable,
  type CodeTeamsStorage,
} from "@codeteams/storage";

// ============================================================================
// Immutable Versioned Artifact Store (Section 11.2)
// - Artifacts are immutable once published; updates create a new version.
// - Downstream tasks lock exact `ArtifactRef` (id + version + digest).
// - Updating an upstream contract propagates invalidation along real lineage.
// ============================================================================

export class TeamArtifactStore {
  constructor(private readonly storage: CodeTeamsStorage) {}

  publish(params: {
    projectId: string;
    runId: string;
    taskId: string;
    attemptId: string;
    producerMemberId: string;
    artifactId: string;
    kind: TeamArtifactKind;
    summary: string;
    contentText: string;
    inputRefs?: TeamArtifactRef[];
    snapshotRef?: string;
  }): { artifact: TeamArtifact; supersededTaskIds: string[] } {
    const cleanId = params.artifactId
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, "-")
      .slice(0, 80);
    if (!cleanId) {
      throw new Error("Artifact ID cannot be empty.");
    }

    // Determine next monotonically increasing immutable version for (runId, id)
    const latest = this.storage.db
      .select({ version: teamArtifactsTable.version })
      .from(teamArtifactsTable)
      .where(
        and(
          eq(teamArtifactsTable.runId, params.runId),
          eq(teamArtifactsTable.id, cleanId)
        )
      )
      .orderBy(desc(teamArtifactsTable.version))
      .limit(1)
      .get();

    const version = (latest?.version ?? 0) + 1;
    const digest = createHash("sha256")
      .update(params.contentText)
      .digest("hex");

    // Persist immutable artifact file under run artifacts directory
    const fileRes = this.storage.writeArtifactFile(
      params.projectId,
      params.runId,
      `team-${cleanId}-v${version}.md`,
      params.contentText
    );

    const now = new Date().toISOString();
    const inputRefs = params.inputRefs ?? [];

    this.storage.db
      .insert(teamArtifactsTable)
      .values({
        id: cleanId,
        version,
        digest,
        runId: params.runId,
        taskId: params.taskId,
        attemptId: params.attemptId,
        producerMemberId: params.producerMemberId,
        kind: params.kind,
        location: fileRes.relativePath,
        inputRefsJson: JSON.stringify(inputRefs),
        snapshotRef: params.snapshotRef ?? null,
        summary: params.summary.trim() || `${cleanId} v${version}`,
        contentText: params.contentText.slice(0, 64_000),
        createdAt: now,
      })
      .run();

    const artifact: TeamArtifact = {
      ref: { id: cleanId, version, digest },
      runId: params.runId,
      taskId: params.taskId,
      attemptId: params.attemptId,
      producerMemberId: params.producerMemberId,
      kind: params.kind,
      location: fileRes.relativePath,
      inputRefs,
      snapshotRef: params.snapshotRef,
      summary: params.summary.trim() || `${cleanId} v${version}`,
      contentText: params.contentText.slice(0, 64_000),
      createdAt: now,
    };

    // If this is a new revision (v >= 2), mark downstream tasks that consumed an older version as superseded
    const supersededTaskIds =
      version >= 2
        ? this.propagateUpstreamArtifactChange(params.runId, artifact.ref)
        : [];

    return { artifact, supersededTaskIds };
  }

  read(
    runId: string,
    artifactId: string,
    version?: number
  ): TeamArtifact | null {
    const query = version
      ? this.storage.db
          .select()
          .from(teamArtifactsTable)
          .where(
            and(
              eq(teamArtifactsTable.runId, runId),
              eq(teamArtifactsTable.id, artifactId),
              eq(teamArtifactsTable.version, version)
            )
          )
          .limit(1)
          .get()
      : this.storage.db
          .select()
          .from(teamArtifactsTable)
          .where(
            and(
              eq(teamArtifactsTable.runId, runId),
              eq(teamArtifactsTable.id, artifactId)
            )
          )
          .orderBy(desc(teamArtifactsTable.version))
          .limit(1)
          .get();

    if (!query) return null;
    return this.mapRow(query);
  }

  listByRun(runId: string): TeamArtifact[] {
    const rows = this.storage.db
      .select()
      .from(teamArtifactsTable)
      .where(eq(teamArtifactsTable.runId, runId))
      .orderBy(asc(teamArtifactsTable.createdAt))
      .all();
    return rows.map((r) => this.mapRow(r));
  }

  /**
   * Resolves concrete latest ArtifactRefs for a task's declared `consumesArtifactIds`
   * so the Attempt locks exact immutable versions instead of ambiguous "latest".
   */
  resolveLockedInputs(
    runId: string,
    consumesArtifactIds: string[]
  ): { refs: TeamArtifactRef[]; missing: string[] } {
    const refs: TeamArtifactRef[] = [];
    const missing: string[] = [];
    for (const aid of consumesArtifactIds) {
      const art = this.read(runId, aid);
      if (!art) {
        missing.push(aid);
      } else {
        refs.push(art.ref);
      }
    }
    return { refs, missing };
  }

  /**
   * Marks succeeded tasks that consumed an older version of `newRef.id` as `superseded`
   * so downstream verification knows those results must be re-validated against the new contract.
   */
  private propagateUpstreamArtifactChange(
    runId: string,
    newRef: TeamArtifactRef
  ): string[] {
    const tasks = this.storage.db
      .select()
      .from(teamTasksTable)
      .where(eq(teamTasksTable.runId, runId))
      .all();

    const affected: string[] = [];
    const now = new Date().toISOString();

    for (const row of tasks) {
      let inputs: TeamArtifactRef[] = [];
      let consumes: string[] = [];
      try {
        inputs = JSON.parse(row.inputsJson) as TeamArtifactRef[];
      } catch {
        inputs = [];
      }
      try {
        consumes = JSON.parse(row.consumesArtifactIdsJson) as string[];
      } catch {
        consumes = [];
      }

      const usedOlder = inputs.some(
        (ref) => ref.id === newRef.id && ref.version < newRef.version
      );
      const consumesIt = consumes.includes(newRef.id);

      if (usedOlder || (consumesIt && row.state === "succeeded")) {
        const nextInputs = [
          ...inputs.filter((r) => r.id !== newRef.id),
          newRef,
        ];
        const nextState =
          row.state === "succeeded" ? "superseded" : row.state;
        this.storage.db
          .update(teamTasksTable)
          .set({
            inputsJson: JSON.stringify(nextInputs),
            state: nextState,
            updatedAt: now,
          })
          .where(
            and(
              eq(teamTasksTable.runId, runId),
              eq(teamTasksTable.id, row.id)
            )
          )
          .run();
        affected.push(row.id);
      }
    }
    return affected;
  }

  private mapRow(row: typeof teamArtifactsTable.$inferSelect): TeamArtifact {
    let inputRefs: TeamArtifactRef[] = [];
    try {
      inputRefs = JSON.parse(row.inputRefsJson) as TeamArtifactRef[];
    } catch {
      inputRefs = [];
    }
    return {
      ref: {
        id: row.id,
        version: row.version,
        digest: row.digest,
      },
      runId: row.runId,
      taskId: row.taskId,
      attemptId: row.attemptId,
      producerMemberId: row.producerMemberId,
      kind: row.kind as TeamArtifactKind,
      location: row.location,
      inputRefs,
      snapshotRef: row.snapshotRef ?? undefined,
      summary: row.summary,
      contentText: row.contentText ?? undefined,
      createdAt: row.createdAt,
    };
  }
}
