import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WorkspaceManager } from "../workspace-manager";

// ============================================================================
// Workspace Isolation, WriteScope Audit & Candidate Integrator (Section 12.1)
// - Respects uncommitted user code (A22): NEVER overwrites, discards, or auto-stashes.
// - Audits actual changed files against declared writeScope (A20).
// - Collects verified parallel worktree changes into a deterministic candidate snapshot,
//   surfacing explicit merge conflicts instead of silently dropping either side (A04).
// ============================================================================

export interface WorkspaceSnapshotInfo {
  snapshotRef: string;
  isGitRepo: boolean;
  headCommit?: string;
  changedFiles: string[];
  dirtyCount: number;
}

export interface IntegrationResult {
  ok: boolean;
  candidateSnapshotRef: string;
  appliedFiles: string[];
  conflicts: Array<{ path: string; reason: string }>;
  scopeViolations: Array<{ taskId: string; files: string[] }>;
  summary: string;
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function matchesScopePattern(filePath: string, pattern: string): boolean {
  const normFile = normalizeRelPath(filePath);
  const normPat = normalizeRelPath(pattern);
  if (normPat === "*" || normPat === "**") return true;
  if (normPat.endsWith("/**")) {
    const prefix = normPat.slice(0, -3);
    return normFile === prefix || normFile.startsWith(`${prefix}/`);
  }
  if (normPat.startsWith("*.")) {
    const ext = normPat.slice(1);
    return normFile.endsWith(ext);
  }
  if (normPat.endsWith("/*")) {
    const prefix = normPat.slice(0, -2);
    return normFile.startsWith(`${prefix}/`);
  }
  return normFile === normPat || normFile.startsWith(`${normPat}/`);
}

export function auditWriteScope(
  changedFiles: string[],
  writeScope: string[]
): string[] {
  if (changedFiles.length === 0) return [];
  if (writeScope.includes("*") || writeScope.includes("**")) return [];
  const violations: string[] = [];
  for (const f of changedFiles) {
    const allowed = writeScope.some((pat) => matchesScopePattern(f, pat));
    if (!allowed) violations.push(normalizeRelPath(f));
  }
  return violations;
}

export class TeamIntegrator {
  constructor(private readonly workspace: WorkspaceManager) {}

  captureSnapshot(projectId: string, cwd: string): WorkspaceSnapshotInfo {
    const status = this.workspace.getStatus(projectId, cwd);
    const diff = status.isGitRepo ? this.workspace.getGitDiff(cwd).diff : "";
    const changedFiles = status.changedFiles
      .map((f) => normalizeRelPath(f.path))
      .sort();

    // Hash changed file paths + contents/diff so every real modification yields a fresh snapshotRef
    const hash = createHash("sha256");
    hash.update(status.branch ?? "nogit");
    hash.update("\n");
    hash.update(changedFiles.join("\n"));
    hash.update("\n");
    hash.update(diff);
    for (const rel of changedFiles) {
      const abs = join(cwd, rel);
      if (existsSync(abs)) {
        try {
          const buf = readFileSync(abs);
          hash.update(rel);
          hash.update(buf.subarray(0, 65_536));
        } catch {
          // Ignore unreadable transient entries
        }
      }
    }

    const digest = hash.digest("hex").slice(0, 12);
    return {
      snapshotRef: `snap-${digest}`,
      isGitRepo: status.isGitRepo,
      headCommit: status.branch ?? undefined,
      changedFiles,
      dirtyCount: changedFiles.length,
    };
  }

  /**
   * Computes newly changed or modified files relative to a pre-attempt file content snapshot.
   */
  captureFileDigests(cwd: string, files: string[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const rel of files) {
      const abs = join(cwd, rel);
      if (!existsSync(abs)) continue;
      try {
        const digest = createHash("sha256")
          .update(readFileSync(abs))
          .digest("hex")
          .slice(0, 16);
        map.set(normalizeRelPath(rel), digest);
      } catch {
        // Ignore directories or transient files
      }
    }
    return map;
  }

  computeAttemptChangedFiles(
    projectId: string,
    cwd: string,
    beforeFiles: Map<string, string>
  ): string[] {
    const status = this.workspace.getStatus(projectId, cwd);
    const currentFiles = status.changedFiles.map((f) => normalizeRelPath(f.path));
    const afterDigests = this.captureFileDigests(cwd, currentFiles);
    const delta: string[] = [];
    for (const [rel, digest] of afterDigests.entries()) {
      if (beforeFiles.get(rel) !== digest) {
        delta.push(rel);
      }
    }
    return delta.sort();
  }

  /**
   * Integrates multiple isolated developer worktrees cleanly into `mainCwd` while:
   * 1. Auditing every worktree against its task `writeScope` (A20).
   * 2. Checking if two parallel worktrees edited the same file with divergent contents (conflict detection).
   * 3. Never overwriting pre-existing uncommitted user files in `mainCwd` (A22).
   */
  integrateWorktrees(params: {
    projectId: string;
    mainCwd: string;
    preExistingDirtyFiles: Set<string>;
    contributions: Array<{
      taskId: string;
      worktreePath: string;
      writeScope: string[];
    }>;
  }): IntegrationResult {
    const { projectId, mainCwd, preExistingDirtyFiles, contributions } = params;
    const conflicts: IntegrationResult["conflicts"] = [];
    const scopeViolations: IntegrationResult["scopeViolations"] = [];
    const plannedWrites = new Map<
      string,
      { taskId: string; content: Buffer }
    >();

    for (const contrib of contributions) {
      if (!existsSync(contrib.worktreePath)) continue;
      const wtStatus = this.workspace.getStatus(projectId, contrib.worktreePath);
      const changedInWt = wtStatus.changedFiles.map((f) =>
        normalizeRelPath(f.path)
      );

      // 1. Audit writeScope strictly before integrating
      const violations = auditWriteScope(changedInWt, contrib.writeScope);
      if (violations.length > 0) {
        scopeViolations.push({ taskId: contrib.taskId, files: violations });
        continue;
      }

      for (const rel of changedInWt) {
        const srcAbs = join(contrib.worktreePath, rel);
        if (!existsSync(srcAbs)) continue;

        // 2. Respect pre-existing uncommitted user modifications in mainCwd (A22)
        if (preExistingDirtyFiles.has(rel)) {
          conflicts.push({
            path: rel,
            reason: `主工作区存在用户未提交修改（${rel}），为防止覆盖用户代码已暂停自动写入。`,
          });
          continue;
        }

        const content = readFileSync(srcAbs);
        const existing = plannedWrites.get(rel);
        if (existing && !existing.content.equals(content)) {
          conflicts.push({
            path: rel,
            reason: `并行任务 "${existing.taskId}" 与 "${contrib.taskId}" 同时修改了 ${rel} 且内容冲突，需显式合并修复。`,
          });
          continue;
        }
        plannedWrites.set(rel, { taskId: contrib.taskId, content });
      }
    }

    if (conflicts.length > 0 || scopeViolations.length > 0) {
      const snap = this.captureSnapshot(projectId, mainCwd);
      const parts: string[] = [];
      if (scopeViolations.length > 0) {
        parts.push(
          `发现写入越界：${scopeViolations.map((v) => `${v.taskId}(${v.files.join(",")})`).join("; ")}`
        );
      }
      if (conflicts.length > 0) {
        parts.push(
          `发现集成冲突：${conflicts.map((c) => `${c.path}: ${c.reason}`).join("; ")}`
        );
      }
      return {
        ok: false,
        candidateSnapshotRef: snap.snapshotRef,
        appliedFiles: [],
        conflicts,
        scopeViolations,
        summary: parts.join("；"),
      };
    }

    // Apply all verified non-conflicting files deterministically
    const appliedFiles: string[] = [];
    for (const [rel, { content }] of plannedWrites.entries()) {
      const dstAbs = join(mainCwd, rel);
      mkdirSync(dirname(dstAbs), { recursive: true });
      writeFileSync(dstAbs, content);
      appliedFiles.push(rel);
    }

    const snap = this.captureSnapshot(projectId, mainCwd);
    return {
      ok: true,
      candidateSnapshotRef: snap.snapshotRef,
      appliedFiles: appliedFiles.sort(),
      conflicts: [],
      scopeViolations: [],
      summary:
        appliedFiles.length > 0
          ? `已成功集成 ${appliedFiles.length} 个变更文件到候选快照 ${snap.snapshotRef}：${appliedFiles.join(", ")}`
          : `候选快照 ${snap.snapshotRef} 已就绪（无额外跨工作区文件合并）。`,
    };
  }
}
