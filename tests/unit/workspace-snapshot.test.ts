import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureWorkspaceManifest, changedManifestPaths } from "../../packages/engine/src/workspace-snapshot";
import { TeamIntegrator, WorkspaceManager } from "@codeteams/engine";

function repo() {
  const cwd = mkdtempSync(join(tmpdir(), "ct-manifest-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "main");
  writeFileSync(join(cwd, "base.txt"), "base");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "base");
  return { cwd, git };
}

test("clean commits on the same branch produce different snapshots and report the true SHA", () => {
  const { cwd, git } = repo();
  const before = captureWorkspaceManifest(cwd);
  writeFileSync(join(cwd, "base.txt"), "next commit"); git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "next");
  const after = captureWorkspaceManifest(cwd);
  expect(before.snapshotRef).not.toBe(after.snapshotRef);
  expect(before.branch).toBe(after.branch);
  expect(new TeamIntegrator(new WorkspaceManager()).captureSnapshot("p", cwd).headCommit).toBe(git("rev-parse", "HEAD"));
});

test("untracked binary changes beyond the old 64KB limit invalidate the snapshot", () => {
  const { cwd } = repo();
  writeFileSync(join(cwd, "large.bin"), Buffer.alloc(200_000, 17));
  const before = captureWorkspaceManifest(cwd);
  const buffer = readFileSync(join(cwd, "large.bin")); buffer[190_000] = 23;
  writeFileSync(join(cwd, "large.bin"), buffer);
  const after = captureWorkspaceManifest(cwd);
  expect(before.snapshotRef).not.toBe(after.snapshotRef);
  expect(changedManifestPaths(before, after)).toEqual(["large.bin"]);
});

test("renames, deletions and ignored build files have deterministic manifest semantics", () => {
  const { cwd } = repo();
  writeFileSync(join(cwd, ".gitignore"), "ignored.tmp\n");
  const before = captureWorkspaceManifest(cwd);
  renameSync(join(cwd, "base.txt"), join(cwd, "renamed.txt"));
  const renamed = captureWorkspaceManifest(cwd);
  expect(changedManifestPaths(before, renamed)).toEqual(["base.txt", "renamed.txt"]);
  writeFileSync(join(cwd, "ignored.tmp"), "ignored");
  expect(captureWorkspaceManifest(cwd).snapshotRef).toBe(renamed.snapshotRef);
  unlinkSync(join(cwd, "renamed.txt"));
  expect(changedManifestPaths(renamed, captureWorkspaceManifest(cwd))).toEqual(["renamed.txt"]);
});

test("non-git workspace files are hashed too", () => {
  const cwd = mkdtempSync(join(tmpdir(), "ct-manifest-no-git-"));
  writeFileSync(join(cwd, "note.txt"), "one");
  const before = captureWorkspaceManifest(cwd);
  writeFileSync(join(cwd, "note.txt"), "two");
  expect(captureWorkspaceManifest(cwd).snapshotRef).not.toBe(before.snapshotRef);
});

function isolatedFixture() {
  const { cwd, git } = repo();
  const workspace = new WorkspaceManager();
  const baseline = captureWorkspaceManifest(cwd);
  const wt = workspace.createIsolatedWorktree(cwd, `test-${Date.now()}`, "contribution")!;
  expect(wt).not.toBeNull();
  const worktreeBaseline = captureWorkspaceManifest(wt.worktreePath);
  const integrate = () => new TeamIntegrator(workspace).integrateWorktrees({
    projectId: "p", mainCwd: cwd, baseline, preExistingDirtyFiles: new Set(),
    contributions: [{ taskId: "dev", ...wt, baseline: worktreeBaseline, writeScope: ["*"] }],
  });
  return { cwd, git, wt, workspace, integrate, baseline, worktreeBaseline };
}

test("integration preserves deletes, renames, binary files and committed worktree changes", () => {
  const f = isolatedFixture();
  renameSync(join(f.wt.worktreePath, "base.txt"), join(f.wt.worktreePath, "renamed.txt"));
  writeFileSync(join(f.wt.worktreePath, "binary.bin"), Buffer.alloc(190_000, 240));
  execFileSync("git", ["-C", f.wt.worktreePath, "add", "."], { stdio: "pipe" });
  execFileSync("git", ["-C", f.wt.worktreePath, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "contribution"], { stdio: "pipe" });
  const result = f.integrate();
  expect(result.ok).toBe(true);
  expect(result.appliedFiles).toEqual(["base.txt", "binary.bin", "renamed.txt"]);
  expect(existsSync(join(f.cwd, "base.txt"))).toBe(false);
  expect(readFileSync(join(f.cwd, "binary.bin"))).toEqual(Buffer.alloc(190_000, 240));
  expect(readFileSync(join(f.cwd, "renamed.txt"), "utf8")).toBe("base");
  expect(JSON.parse(readFileSync(result.recoveryJournal!, "utf8")).state).toBe("complete");
  f.workspace.removeIsolatedWorktree(f.wt.gitRoot, f.wt.worktreePath, true);
});

test("concurrent user edits and a new clean HEAD stop integration before any file is written", () => {
  const f = isolatedFixture();
  writeFileSync(join(f.wt.worktreePath, "base.txt"), "agent");
  writeFileSync(join(f.wt.worktreePath, "new.txt"), "new agent file");
  writeFileSync(join(f.cwd, "base.txt"), "user edit after run start");
  expect(f.integrate().ok).toBe(false);
  expect(readFileSync(join(f.cwd, "base.txt"), "utf8")).toBe("user edit after run start");
  expect(existsSync(join(f.cwd, "new.txt"))).toBe(false);
  f.git("add", ".");
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "user commit");
  expect(f.integrate().conflicts.some(c => c.path === "HEAD")).toBe(true);
  f.workspace.removeIsolatedWorktree(f.wt.gitRoot, f.wt.worktreePath);
  expect(existsSync(f.wt.worktreePath)).toBe(true);
  f.workspace.removeIsolatedWorktree(f.wt.gitRoot, f.wt.worktreePath, true);
});

test("worktrees include uncommitted user baselines without attributing those files to the contribution", () => {
  const { cwd } = repo();
  writeFileSync(join(cwd, "draft.txt"), "user draft");
  writeFileSync(join(cwd, "base.txt"), "user uncommitted edit");
  const workspace = new WorkspaceManager();
  const wt = workspace.createIsolatedWorktree(cwd, "seed-test", "dev")!;
  expect(readFileSync(join(wt.worktreePath, "draft.txt"), "utf8")).toBe("user draft");
  expect(readFileSync(join(wt.worktreePath, "base.txt"), "utf8")).toBe("user uncommitted edit");
  const baseline = captureWorkspaceManifest(wt.worktreePath);
  writeFileSync(join(wt.worktreePath, "new.txt"), "agent file");
  const result = new TeamIntegrator(workspace).integrateWorktrees({
    projectId: "p", mainCwd: cwd, baseline: captureWorkspaceManifest(cwd), preExistingDirtyFiles: new Set(["base.txt", "draft.txt"]),
    contributions: [{ taskId: "dev", ...wt, baseline, writeScope: ["new.txt"] }],
  });
  expect(result.ok).toBe(true);
  expect(result.appliedFiles).toEqual(["new.txt"]);
  expect(readFileSync(join(cwd, "base.txt"), "utf8")).toBe("user uncommitted edit");
  workspace.removeIsolatedWorktree(wt.gitRoot, wt.worktreePath, true);
});

test("parallel delete versus edit is a conflict and applies neither contribution", () => {
  const f = isolatedFixture();
  const wt2 = f.workspace.createIsolatedWorktree(f.cwd, "parallel-conflict", "other")!;
  const baseline2 = captureWorkspaceManifest(wt2.worktreePath);
  unlinkSync(join(f.wt.worktreePath, "base.txt"));
  writeFileSync(join(wt2.worktreePath, "base.txt"), "other edit");
  const result = new TeamIntegrator(f.workspace).integrateWorktrees({
    projectId: "p", mainCwd: f.cwd, baseline: f.baseline, preExistingDirtyFiles: new Set(),
    contributions: [
      { taskId: "delete", ...f.wt, baseline: f.worktreeBaseline, writeScope: ["*"] },
      { taskId: "edit", ...wt2, baseline: baseline2, writeScope: ["*"] },
    ],
  });
  expect(result.ok).toBe(false);
  expect(result.appliedFiles).toEqual([]);
  expect(readFileSync(join(f.cwd, "base.txt"), "utf8")).toBe("base");
  f.workspace.removeIsolatedWorktree(f.wt.gitRoot, f.wt.worktreePath, true);
  f.workspace.removeIsolatedWorktree(wt2.gitRoot, wt2.worktreePath, true);
});
