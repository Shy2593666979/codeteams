import { captureWorkspaceManifest, changedManifestPaths, digestWorkspaceFile, safeWorkspacePath, sameFile, type WorkspaceManifest, type WorkspaceFileDigest } from "../workspace-snapshot";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { WorkspaceManager } from "../workspace-manager";

// ============================================================================
// Workspace Isolation, WriteScope Audit & Candidate Integrator (Section 12.1)
// - Respects uncommitted user code (A22): NEVER overwrites, discards, or auto-stashes.
// - Audits actual changed files against declared writeScope (A20).
// - Collects verified parallel worktree changes into a deterministic candidate snapshot,
//   surfacing explicit merge conflicts instead of silently dropping either side (A04).
// ============================================================================

export interface WorkspaceSnapshotInfo {
  manifest: WorkspaceManifest;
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
  recoveryJournal?: string;
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function globToRegExp(glob: string): RegExp {
  let re = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (ch === "{") {
      const end = glob.indexOf("}", i + 1);
      if (end !== -1) {
        const alts = glob
          .slice(i + 1, end)
          .split(",")
          .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        re += `(?:${alts.join("|")})`;
        i = end;
      } else {
        re += "\\{";
      }
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  re += "$";
  return new RegExp(re);
}

function matchesScopePattern(filePath: string, pattern: string): boolean {
  const normFile = normalizeRelPath(filePath);
  const normPat = normalizeRelPath(pattern);
  if (!normPat) return false;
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
  if (normPat.includes("*") || normPat.includes("?") || normPat.includes("{")) {
    return globToRegExp(normPat).test(normFile);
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
  constructor(private readonly workspace: WorkspaceManager, private readonly journalDir = join(tmpdir(), "codeteams-integration-journals")) {}

  captureSnapshot(projectId: string, cwd: string): WorkspaceSnapshotInfo {
    const status = this.workspace.getStatus(projectId, cwd);
    const manifest = captureWorkspaceManifest(cwd);
    const changedFiles = status.changedFiles.map(f => normalizeRelPath(f.path)).sort();
    return {
      manifest,
      snapshotRef: manifest.snapshotRef,
      isGitRepo: status.isGitRepo,
      headCommit: manifest.head ?? undefined,
      changedFiles,
      dirtyCount: changedFiles.length,
    };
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
    baseline?: WorkspaceManifest;
    contributions: Array<{ taskId: string; worktreePath: string; writeScope: string[]; baseline?: WorkspaceManifest }>;
  }): IntegrationResult {
    const { projectId, mainCwd, contributions } = params;
    const current = captureWorkspaceManifest(mainCwd);
    const conflicts: IntegrationResult["conflicts"] = [];
    const scopeViolations: IntegrationResult["scopeViolations"] = [];
    const planned = new Map<string, { taskId: string; after: WorkspaceFileDigest; content?: Buffer }>();
    const dirty = new Set([...params.preExistingDirtyFiles, ...this.workspace.getStatus(projectId, mainCwd).changedFiles.map(f => normalizeRelPath(f.path))]);
    if (params.baseline && current.head !== params.baseline.head)
      conflicts.push({ path: "HEAD", reason: "Main workspace HEAD changed after the run baseline." });

    for (const contribution of contributions) {
      if (!existsSync(contribution.worktreePath)) {
        conflicts.push({ path: contribution.worktreePath, reason: "Contribution worktree is missing." });
        continue;
      }
      const after = captureWorkspaceManifest(contribution.worktreePath);
      const paths = contribution.baseline ? changedManifestPaths(contribution.baseline, after)
        : this.workspace.getStatus(projectId, contribution.worktreePath).changedFiles.map(f => normalizeRelPath(f.path));
      const violations = auditWriteScope(paths, contribution.writeScope);
      if (violations.length) scopeViolations.push({ taskId: contribution.taskId, files: violations });
      for (const path of paths) {
        const file = digestWorkspaceFile(contribution.worktreePath, path);
        if (file.kind === "symlink" || current.files[path]?.kind === "symlink") {
          conflicts.push({ path, reason: "Symlink changes require explicit integration." });
          continue;
        }
        if (dirty.has(path) || params.baseline && !sameFile(params.baseline.files[path], current.files[path])) {
          conflicts.push({ path, reason: "User workspace changes must be reconciled before integration." });
          continue;
        }
        const existing = planned.get(path);
        if (existing && !sameFile(existing.after, file)) {
          conflicts.push({ path, reason: `Conflicting contributions from ${existing.taskId} and ${contribution.taskId}.` });
          continue;
        }
        const content = file.kind === "file" ? readFileSync(safeWorkspacePath(contribution.worktreePath, path)) : undefined;
        if (!sameFile(file, digestWorkspaceFile(contribution.worktreePath, path))) throw new Error(`Contribution changed during integration: ${path}`);
        planned.set(path, { taskId: contribution.taskId, after: file, content });
      }
    }
    const result = (ok: boolean, appliedFiles: string[], recoveryJournal?: string): IntegrationResult => ({
      ok, appliedFiles, conflicts, scopeViolations, recoveryJournal,
      candidateSnapshotRef: captureWorkspaceManifest(mainCwd).snapshotRef,
      summary: ok ? `Integrated ${appliedFiles.length} files; final candidate requires verification.`
        : `Integration stopped; contributions retained. ${conflicts.map(c => `${c.path}: ${c.reason}`).join("; ")}${scopeViolations.length ? " Write scope violation." : ""}`,
    });
    if (conflicts.length || scopeViolations.length) return result(false, []);

    // Persist before images outside the repository before the first mutation.
    // A crash leaves an inspectable journal; recovery never blindly replays writes.
    const operations = [...planned.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, value]) => ({
      path, before: current.files[path] ?? { kind: "missing" as const, digest: "", mode: 0 },
      after: value.after,
      backup: current.files[path]?.kind === "file" ? readFileSync(safeWorkspacePath(mainCwd, path)).toString("base64") : null,
      content: value.content?.toString("base64") ?? null,
    }));
    mkdirSync(this.journalDir, { recursive: true });
    const journalPath = join(this.journalDir, `integration-${randomUUID()}.json`);
    const journal = { mainCwd, state: "prepared", applied: [] as string[], operations };
    const save = () => {
      const temporary = `${journalPath}.tmp`;
      writeFileSync(temporary, JSON.stringify(journal));
      renameSync(temporary, journalPath);
    };
    save();
    try {
      // Recheck every target before applying anything; also recheck each target immediately before its write.
      for (const op of operations) if (!sameFile(op.before, digestWorkspaceFile(mainCwd, op.path))) throw new Error(`Concurrent workspace edit: ${op.path}`);
      if (captureWorkspaceManifest(mainCwd).head !== current.head) throw new Error("Concurrent HEAD change.");
      journal.state = "applying"; save();
      for (const op of operations) {
        if (!sameFile(op.before, digestWorkspaceFile(mainCwd, op.path))) throw new Error(`Concurrent workspace edit: ${op.path}`);
        this.applyFile(mainCwd, op.path, op.after, op.content, op.before);
        journal.applied.push(op.path); save();
      }
      journal.state = "complete"; save();
      return result(true, journal.applied, journalPath);
    } catch (error) {
      // Roll back only files still equal to our own writes; preserve any external edits.
      let unresolved = false;
      for (const path of [...journal.applied].reverse()) {
        const op = operations.find(o => o.path === path)!;
        try {
          if (!sameFile(op.after, digestWorkspaceFile(mainCwd, path))) { unresolved = true; continue; }
          this.applyFile(mainCwd, path, op.before, op.backup, op.after);
        } catch { unresolved = true; }
      }
      journal.state = unresolved ? "recovery_required" : "rolled_back"; save();
      conflicts.push({ path: "workspace", reason: error instanceof Error ? error.message : String(error) });
      return result(false, unresolved ? journal.applied : [], journalPath);
    }
  }

  private applyFile(cwd: string, path: string, digest: WorkspaceFileDigest, content: string | null, expected: WorkspaceFileDigest): void {
    const target = safeWorkspacePath(cwd, path);
    if (digest.kind === "missing") {
      if (!sameFile(expected, digestWorkspaceFile(cwd, path))) throw new Error(`Concurrent workspace edit: ${path}`);
      if (existsSync(target)) unlinkSync(target);
      return;
    }
    mkdirSync(dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.ct-tmp`;
    try {
      writeFileSync(temporary, Buffer.from(content!, "base64"));
      chmodSync(temporary, digest.mode);
      if (!sameFile(expected, digestWorkspaceFile(cwd, path))) throw new Error(`Concurrent workspace edit: ${path}`);
      renameSync(temporary, target);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
  }
}
