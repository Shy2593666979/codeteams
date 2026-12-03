import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeTeamsRuntime, WorkspaceManager } from "@codeteams/engine";
import { CodeTeamsStorage } from "@codeteams/storage";

const directories: string[] = [];
function temporary(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}
function git(dir: string, ...args: string[]) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function repository() {
  const dir = temporary("ct-branches-");
  git(dir, "init", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  writeFileSync(join(dir, "README.md"), "main\n");
  git(dir, "add", ".");
  git(dir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "main");
  git(dir, "switch", "-c", "feature/demo");
  writeFileSync(join(dir, "README.md"), "feature\n");
  writeFileSync(join(dir, "feature.txt"), "feature file\n");
  git(dir, "add", ".");
  git(dir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "feature");
  git(dir, "switch", "main");
  return dir;
}
afterEach(async () => {
  for (const dir of directories.splice(0)) {
    // SQLite handles can briefly remain open after close on Windows.
    for (let attempt = 0; attempt < 5; attempt++) {
      try { rmSync(dir, { recursive: true, force: true }); break; }
      catch (error) {
        if (attempt === 4) {
          if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EBUSY") break;
          throw error;
        }
        await Bun.sleep(100);
      }
    }
  }
});

test("lists local branches and refreshes real files, status and search after checkout", async () => {
  const dir = repository();
  const workspace = new WorkspaceManager();
  expect(await workspace.listBranches(dir)).toEqual({ currentBranch: "main", detached: false, branches: ["feature/demo", "main"] });
  expect((await workspace.getStatusAsync("project", dir)).branch).toBe("main");
  expect(workspace.searchFiles(dir, "feature.txt")).toHaveLength(0);
  const status = await workspace.switchBranch("project", dir, "feature/demo");
  expect(status.branch).toBe("feature/demo");
  expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("feature\n");
  expect((await workspace.getStatusAsync("project", dir)).branch).toBe("feature/demo");
  expect(workspace.searchFiles(dir, "feature.txt")).toHaveLength(1);
});

test("preserves dirty and untracked files and rejects invalid or missing branches", async () => {
  const dir = repository();
  const workspace = new WorkspaceManager();
  writeFileSync(join(dir, "README.md"), "uncommitted work\n");
  await expect(workspace.switchBranch("project", dir, "feature/demo")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("uncommitted work\n");
  git(dir, "restore", "README.md");
  writeFileSync(join(dir, "untracked.txt"), "keep this\n");
  await expect(workspace.switchBranch("project", dir, "feature/demo")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  expect(readFileSync(join(dir, "untracked.txt"), "utf8")).toBe("keep this\n");
  for (const branch of ["--force", "bad..ref", "main\nfeature"]) {
    await expect(workspace.switchBranch("project", dir, branch)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  }
  await expect(workspace.switchBranch("project", dir, "missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(git(dir, "branch", "--show-current")).toBe("main");
});

test("handles detached HEAD and an unborn branch", async () => {
  const workspace = new WorkspaceManager();
  const dir = repository();
  git(dir, "checkout", "--detach");
  expect(await workspace.listBranches(dir)).toMatchObject({ currentBranch: null, detached: true });
  expect((await workspace.switchBranch("project", dir, "main")).branch).toBe("main");
  const empty = temporary("ct-unborn-");
  git(empty, "init", "-b", "main");
  expect(await workspace.listBranches(empty)).toEqual({ currentBranch: "main", detached: false, branches: ["main"] });
});

test("runtime blocks active tasks, releases checkout locks on failure and emits fresh status", async () => {
  const dir = repository();
  const runtime = new CodeTeamsRuntime(new CodeTeamsStorage(temporary("ct-branch-db-")));
  try {
    const project = runtime.openProject(dir);
    runtime.workspace.acquireLock(project.id, "active-task");
    await expect(runtime.switchWorkspaceBranch(project.id, "feature/demo")).rejects.toMatchObject({ code: "WORKSPACE_BUSY" });
    expect(git(dir, "branch", "--show-current")).toBe("main");
    runtime.workspace.releaseLock(project.id, "active-task");
    await expect(runtime.switchWorkspaceBranch(project.id, "missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(runtime.workspace.getLockOwner(project.id)).toBeNull();
    const result = await runtime.switchWorkspaceBranch(project.id, "feature/demo");
    expect(result.branch).toBe("feature/demo");
    expect(result.lockedByRunId).toBeNull();
    expect((await runtime.getWorkspaceStatusAsync(project.id)).branch).toBe("feature/demo");
  } finally { await runtime.shutdown(); }
});
