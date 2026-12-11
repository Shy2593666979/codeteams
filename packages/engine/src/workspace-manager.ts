import { captureWorkspaceManifest, changedManifestPaths, safeWorkspacePath, type WorkspaceManifest } from "./workspace-snapshot";
import { TeamIntegrator } from "./team/integrator";
import { chmodSync, unlinkSync } from "node:fs";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import {
  CoreError,
  type ProjectRuleFile,
  type WorkspaceFilePreview,
  type WorkspaceOutputFile,
  type WorkspaceGitDiff,
  type WorkspaceSearchEntry,
  type WorkspaceStatus,
  type WorkspaceBranchList,
  type WorkspaceTreeEntry,
} from "@codeteams/shared";
import {
  assertPathInsideWorkspace,
  canonicalizeWorkspacePath,
} from "@codeteams/acp";

const IGNORED_TREE_DIRS = new Set([
  ".git",
  "node_modules",
  ".vite",
  ".next",
  ".nuxt",
  "dist",
  "out",
  "build",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  ".turbo",
]);

const MAX_TREE_ENTRIES = 250;
const MAX_FILE_PREVIEW_BYTES = 120_000;
const MAX_DIFF_CHARS = 120_000;

const RULE_FILE_CANDIDATES = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".github/copilot-instructions.md",
];

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      return { ok: false, stdout: "" };
    }
    return { ok: true, stdout: proc.stdout.toString().trimEnd() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

async function runGitAsync(
  cwd: string,
  args: string[],
  timeoutMs = 5_000
): Promise<{ ok: boolean; stdout: string }> {
  try {
    const proc = Bun.spawn(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // Ignore
      }
    }, timeoutMs);
    try {
      const [exitCode, stdout] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
      ]);
      if (exitCode !== 0) {
        return { ok: false, stdout: "" };
      }
      return { ok: true, stdout: stdout.trimEnd() };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { ok: false, stdout: "" };
  }
}

export class WorkspaceManager {
  private readonly isolatedBaselines = new Map<string, { main: WorkspaceManifest; worktree: WorkspaceManifest }>();
  // Independent chats may share a directory. Team execution and workspace operations remain exclusive.
  private readonly activeLocks = new Map<string, Map<string, "chat" | "exclusive">>();
  private readonly statusCache = new Map<
    string,
    { ts: number; value: WorkspaceStatus }
  >();
  private readonly statusInFlight = new Map<string, Promise<WorkspaceStatus>>();
  private readonly fileIndexCache = new Map<
    string,
    { ts: number; entries: WorkspaceSearchEntry[] }
  >();

  canonicalize(projectPath: string): {
    canonicalPath: string;
    name: string;
    gitRoot: string | null;
  } {
    const canonicalPath = canonicalizeWorkspacePath(projectPath);
    const stat = statSync(canonicalPath);
    if (!stat.isDirectory()) {
      throw new CoreError(
        "VALIDATION_ERROR",
        `Project path must be a directory: ${canonicalPath}`
      );
    }
    const gitTop = runGit(canonicalPath, ["rev-parse", "--show-toplevel"]);
    return {
      canonicalPath,
      name: basename(canonicalPath),
      gitRoot: gitTop.ok && gitTop.stdout ? resolve(gitTop.stdout) : null,
    };
  }

  acquireLock(projectId: string, ownerId: string, mode: "chat" | "exclusive" = "exclusive"): void {
    const holders = this.activeLocks.get(projectId) ?? new Map<string, "chat" | "exclusive">();
    const existing = [...holders.entries()].find(([owner, heldMode]) => owner !== ownerId && (mode !== "chat" || heldMode !== "chat"));
    if (existing) {
      throw new CoreError(
        "WORKSPACE_BUSY",
        "该项目已有任务正在运行，请等待结束，或先停止正在运行的任务。",
        { projectId, lockedByRunId: existing[0] }
      );
    }
    holders.set(ownerId, holders.get(ownerId) === "exclusive" ? "exclusive" : mode);
    this.activeLocks.set(projectId, holders);
  }

  releaseLock(projectId: string, ownerId: string): void {
    const holders = this.activeLocks.get(projectId);
    holders?.delete(ownerId);
    if (holders?.size === 0) this.activeLocks.delete(projectId);
  }

  getLockOwner(projectId: string): string | null {
    return this.activeLocks.get(projectId)?.keys().next().value ?? null;
  }

  async listBranches(canonicalPath: string): Promise<WorkspaceBranchList> {
    const repo = await runGitAsync(canonicalPath, ["rev-parse", "--show-toplevel"]);
    if (!repo.ok) throw new CoreError("VALIDATION_ERROR", "当前目录不是 Git 仓库。");
    const [current, refs] = await Promise.all([
      runGitAsync(canonicalPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
      runGitAsync(canonicalPath, ["for-each-ref", "--format=%(refname:lstrip=2)", "--sort=refname", "refs/heads/"]),
    ]);
    if (!refs.ok) throw new CoreError("INTERNAL_ERROR", "无法读取本地分支，请检查 Git 仓库状态。");
    const currentBranch = current.ok && current.stdout ? current.stdout : null;
    const branches = refs.stdout.split(/\r?\n/).filter(Boolean);
    if (currentBranch && !branches.includes(currentBranch)) branches.unshift(currentBranch);
    return { currentBranch, detached: !currentBranch, branches };
  }

  async switchBranch(projectId: string, canonicalPath: string, branch: string): Promise<WorkspaceStatus> {
    if (!branch || branch.length > 255 || branch.startsWith("-") || /[\0\r\n]/.test(branch)) throw new CoreError("VALIDATION_ERROR", "分支名称无效。");
    const valid = await runGitAsync(canonicalPath, ["check-ref-format", "--branch", branch]);
    if (!valid.ok) throw new CoreError("VALIDATION_ERROR", "分支名称无效。");
    const list = await this.listBranches(canonicalPath);
    if (!list.branches.includes(branch)) throw new CoreError("NOT_FOUND", "本地分支不存在，请刷新分支列表后重试。");
    if (list.currentBranch === branch) return this.getStatus(projectId, canonicalPath);
    const dirty = await runGitAsync(canonicalPath, ["status", "--porcelain", "--untracked-files=normal"]);
    if (!dirty.ok) throw new CoreError("INTERNAL_ERROR", "无法检查工作区状态，已取消切换。");
    if (dirty.stdout) throw new CoreError("VALIDATION_ERROR", "工作区存在未提交或未跟踪的改动，请先提交或暂存到 stash 后再切换分支。");
    const result = await runGitAsync(canonicalPath, ["switch", "--no-guess", "--", branch], 15_000);
    if (!result.ok) throw new CoreError("VALIDATION_ERROR", "Git 未能切换分支，可能存在冲突、仓库锁或分支已被其他工作树占用；请检查后重试。");
    // Settle any status query that started before the checkout before caching the
    // new branch, so a stale in-flight result cannot overwrite the fresh status.
    const cacheKey = `${projectId}:${canonicalPath}`;
    await this.statusInFlight.get(cacheKey)?.catch(() => {});
    this.statusCache.delete(cacheKey);
    this.fileIndexCache.delete(canonicalPath);
    const status = this.getStatus(projectId, canonicalPath);
    this.statusCache.set(cacheKey, { ts: Date.now(), value: status });
    return status;
  }

  getStatus(projectId: string, canonicalPath: string): WorkspaceStatus {
    const gitTop = runGit(canonicalPath, ["rev-parse", "--show-toplevel"]);
    const isGitRepo = gitTop.ok && gitTop.stdout.length > 0;
    const gitRoot = isGitRepo ? resolve(gitTop.stdout) : null;

    if (!isGitRepo) {
      return {
        projectId,
        canonicalPath,
        isGitRepo: false,
        gitRoot: null,
        branch: null,
        head: null,
        changedFiles: [],
        diffSummary: "Not a Git repository (diff and branch tracking unavailable).",
        lockedByRunId: this.getLockOwner(projectId),
      };
    }

    const branchRes = runGit(canonicalPath, [
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ]);
    const headRes = runGit(canonicalPath, ["rev-parse", "HEAD"]);
    const statusRes = runGit(canonicalPath, [
      "-c",
      "core.quotePath=false",
      "status",
      "--porcelain",
    ]);
    const diffStatRes = runGit(canonicalPath, [
      "-c",
      "core.quotePath=false",
      "diff",
      "--stat",
    ]);

    const changedFiles: Array<{ path: string; status: string }> = [];
    if (statusRes.ok && statusRes.stdout) {
      for (const line of statusRes.stdout.split(/\r?\n/)) {
        if (line.length < 4) continue;
        const status = line.slice(0, 2).trim() || "M";
        const rawPath = line.slice(3).trim();
        const filePath = rawPath.includes(" -> ")
          ? rawPath.split(" -> ").at(-1)!.trim()
          : rawPath;
        if (filePath) {
          changedFiles.push({ path: filePath, status });
        }
      }
    }

    return {
      projectId,
      canonicalPath,
      isGitRepo: true,
      gitRoot,
      branch: branchRes.ok ? branchRes.stdout : null,
      head: headRes.ok ? headRes.stdout : null,
      changedFiles,
      diffSummary: diffStatRes.ok ? diffStatRes.stdout : "",
      lockedByRunId: this.getLockOwner(projectId),
    };
  }

  /**
   * Non-blocking workspace git status with 15s cache and in-flight deduplication.
   * Never freezes the Bun Core event loop while git scans large folders.
   */
  async getStatusAsync(
    projectId: string,
    canonicalPath: string
  ): Promise<WorkspaceStatus> {
    const cacheKey = `${projectId}:${canonicalPath}`;
    const cached = this.statusCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 15_000) {
      return {
        ...cached.value,
        lockedByRunId: this.getLockOwner(projectId),
      };
    }

    const existing = this.statusInFlight.get(cacheKey);
    if (existing) return await existing;

    const promise = (async (): Promise<WorkspaceStatus> => {
      const gitTop = await runGitAsync(canonicalPath, [
        "rev-parse",
        "--show-toplevel",
      ]);
      const isGitRepo = gitTop.ok && gitTop.stdout.length > 0;
      const gitRoot = isGitRepo ? resolve(gitTop.stdout) : null;

      if (!isGitRepo) {
        const res: WorkspaceStatus = {
          projectId,
          canonicalPath,
          isGitRepo: false,
          gitRoot: null,
          branch: null,
          head: null,
          changedFiles: [],
          diffSummary:
            "Not a Git repository (diff and branch tracking unavailable).",
          lockedByRunId: this.getLockOwner(projectId),
        };
        this.statusCache.set(cacheKey, { ts: Date.now(), value: res });
        return res;
      }

      const [branchRes, headRes, statusRes, diffStatRes] = await Promise.all([
        runGitAsync(canonicalPath, ["rev-parse", "--abbrev-ref", "HEAD"]),
        runGitAsync(canonicalPath, ["rev-parse", "HEAD"]),
        runGitAsync(canonicalPath, [
          "-c",
          "core.quotePath=false",
          "status",
          "--porcelain",
        ]),
        runGitAsync(canonicalPath, [
          "-c",
          "core.quotePath=false",
          "diff",
          "--stat",
        ]),
      ]);

      const changedFiles: Array<{ path: string; status: string }> = [];
      if (statusRes.ok && statusRes.stdout) {
        for (const line of statusRes.stdout.split(/\r?\n/)) {
          if (line.length < 4) continue;
          const status = line.slice(0, 2).trim() || "M";
          const rawPath = line.slice(3).trim();
          const filePath = rawPath.includes(" -> ")
            ? rawPath.split(" -> ").at(-1)!.trim()
            : rawPath;
          if (filePath) {
            changedFiles.push({ path: filePath, status });
          }
        }
      }

      const res: WorkspaceStatus = {
        projectId,
        canonicalPath,
        isGitRepo: true,
        gitRoot,
        branch: branchRes.ok ? branchRes.stdout : null,
        head: headRes.ok ? headRes.stdout : null,
        changedFiles,
        diffSummary: diffStatRes.ok ? diffStatRes.stdout : "",
        lockedByRunId: this.getLockOwner(projectId),
      };
      this.statusCache.set(cacheKey, { ts: Date.now(), value: res });
      return res;
    })();

    this.statusInFlight.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.statusInFlight.delete(cacheKey);
    }
  }

  readProjectRuleFiles(canonicalPath: string): ProjectRuleFile[] {
    const found: ProjectRuleFile[] = [];
    for (const rel of RULE_FILE_CANDIDATES) {
      const full = join(canonicalPath, rel);
      if (!existsSync(full)) continue;
      try {
        const stat = statSync(full);
        if (!stat.isFile()) continue;
        const content = readFileSync(full, "utf8");
        found.push({
          relativePath: rel,
          content: content.slice(0, 12_000),
          modifiedAt: stat.mtime.toISOString(),
          size: stat.size,
        });
      } catch {
        // Skip unreadable rule files
      }
    }
    return found;
  }

  listDirectory(
    projectId: string,
    canonicalPath: string,
    relDir = ""
  ): { entries: WorkspaceTreeEntry[]; truncated: boolean } {
    const cleanRel = relDir.trim().replace(/^[/\\]+/, "");
    const targetDir = cleanRel
      ? assertPathInsideWorkspace(canonicalPath, cleanRel)
      : canonicalPath;

    if (!existsSync(targetDir) || !statSync(targetDir).isDirectory()) {
      throw new CoreError(
        "NOT_FOUND",
        `Directory not found inside workspace: ${cleanRel || "."}`
      );
    }

    // Build quick git status map for badges in the tree
    const gitStatusByPath = new Map<string, string>();
    const dirtyDirs = new Set<string>();
    try {
      const ws = this.getStatus(projectId, canonicalPath);
      for (const cf of ws.changedFiles) {
        const norm = cf.path.replace(/\\/g, "/");
        gitStatusByPath.set(norm, cf.status);
        const parts = norm.split("/");
        for (let i = 1; i < parts.length; i++) {
          dirtyDirs.add(parts.slice(0, i).join("/"));
        }
      }
    } catch {
      // Non-git or unavailable
    }

    const rawEntries = readdirSync(targetDir, { withFileTypes: true });
    const entries: WorkspaceTreeEntry[] = [];

    for (const dirent of rawEntries) {
      const name = dirent.name;
      if (dirent.isDirectory() && IGNORED_TREE_DIRS.has(name)) {
        continue;
      }
      const fullPath = join(targetDir, name);
      const relPath = relative(canonicalPath, fullPath).replace(/\\/g, "/");
      if (dirent.isDirectory()) {
        entries.push({
          name,
          relativePath: relPath,
          kind: "dir",
          gitStatus: dirtyDirs.has(relPath) ? "M" : null,
        });
      } else if (dirent.isFile()) {
        let size: number | undefined;
        try {
          size = statSync(fullPath).size;
        } catch {
          // Ignore stat failure
        }
        entries.push({
          name,
          relativePath: relPath,
          kind: "file",
          size,
          gitStatus: gitStatusByPath.get(relPath) ?? null,
        });
      }
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    const truncated = entries.length > MAX_TREE_ENTRIES;
    return {
      entries: truncated ? entries.slice(0, MAX_TREE_ENTRIES) : entries,
      truncated,
    };
  }

  readOutputFile(canonicalPath: string, relPath: string, preview = false): WorkspaceOutputFile {
    const path = assertPathInsideWorkspace(canonicalPath, relPath);
    if (!existsSync(path)) throw new CoreError("NOT_FOUND", "文件不存在，可能已移动或删除。");
    const info = statSync(path);
    if (!info.isFile()) throw new CoreError("VALIDATION_ERROR", "该路径不是文件。");
    const mime = ({ ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac", ".aac": "audio/aac", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif" } as Record<string, string>)[extname(path).toLowerCase()] ?? null;
    if (preview && mime && info.size > 8 * 1024 * 1024) throw new CoreError("VALIDATION_ERROR", "文件超过 8 MB 预览限制，请在文件夹中查看。");
    return { relativePath: relative(canonicalPath, path).replace(/\\/g, "/"), size: info.size, mime, dataUri: preview && mime ? `data:${mime};base64,${readFileSync(path).toString("base64")}` : null };
  }

  readWorkspaceFile(
    canonicalPath: string,
    relPath: string
  ): WorkspaceFilePreview {
    const cleanRel = relPath.trim().replace(/^[/\\]+/, "");
    const fullPath = assertPathInsideWorkspace(canonicalPath, cleanRel);
    if (!existsSync(fullPath)) {
      throw new CoreError("NOT_FOUND", `File not found: ${cleanRel}`);
    }
    const st = statSync(fullPath);
    if (!st.isFile()) {
      throw new CoreError("VALIDATION_ERROR", `Path is not a file: ${cleanRel}`);
    }

    const rawBuf = readFileSync(fullPath);
    const truncated = rawBuf.byteLength > MAX_FILE_PREVIEW_BYTES;
    const slice = truncated ? rawBuf.subarray(0, MAX_FILE_PREVIEW_BYTES) : rawBuf;

    // Detect binary content via NUL byte check in initial bytes
    const sampleLen = Math.min(slice.byteLength, 4096);
    let binary = false;
    for (let i = 0; i < sampleLen; i++) {
      if (slice[i] === 0) {
        binary = true;
        break;
      }
    }

    return {
      relativePath: cleanRel.replace(/\\/g, "/"),
      content: binary ? "" : slice.toString("utf8"),
      size: st.size,
      truncated,
      binary,
    };
  }

  getGitDiff(canonicalPath: string, relPath?: string): WorkspaceGitDiff {
    const gitTop = runGit(canonicalPath, ["rev-parse", "--show-toplevel"]);
    if (!gitTop.ok || !gitTop.stdout) {
      return {
        isGitRepo: false,
        relativePath: relPath ?? null,
        diff: "",
        truncated: false,
      };
    }

    const cleanRel = relPath?.trim().replace(/^[/\\]+/, "") || null;
    if (cleanRel) {
      // Validate path remains inside workspace
      assertPathInsideWorkspace(canonicalPath, cleanRel);
    }

    const args = cleanRel
      ? ["-c", "core.quotePath=false", "diff", "HEAD", "--", cleanRel]
      : ["-c", "core.quotePath=false", "diff", "HEAD"];

    let diffRes = runGit(canonicalPath, args);
    // Fallback for repos without an initial commit (no HEAD yet)
    if (!diffRes.ok) {
      const fallbackArgs = cleanRel
        ? ["-c", "core.quotePath=false", "diff", "--", cleanRel]
        : ["-c", "core.quotePath=false", "diff"];
      diffRes = runGit(canonicalPath, fallbackArgs);
    }

    let diffText = diffRes.ok ? diffRes.stdout : "";

    const buildUntrackedDiffBlock = (rel: string): string => {
      const normalized = rel.replace(/\\/g, "/");
      try {
        const fullPath = assertPathInsideWorkspace(canonicalPath, normalized);
        if (!existsSync(fullPath) || !statSync(fullPath).isFile()) return "";
        const preview = this.readWorkspaceFile(canonicalPath, normalized);
        if (preview.binary) {
          return [
            `diff --git a/${normalized} b/${normalized}`,
            `new file mode 100644`,
            `Binary files /dev/null and b/${normalized} differ`,
          ].join("\n");
        }
        const lines = preview.content.split(/\r?\n/);
        return [
          `diff --git a/${normalized} b/${normalized}`,
          `new file mode 100644`,
          `--- /dev/null`,
          `+++ b/${normalized}`,
          `@@ -0,0 +1,${lines.length} @@`,
          ...lines.map((l) => `+${l}`),
        ].join("\n");
      } catch {
        return "";
      }
    };

    // If querying a specific untracked file, synthesize a clean unified diff preview
    if (cleanRel && !diffText) {
      diffText = buildUntrackedDiffBlock(cleanRel);
    }

    // When querying ALL changes, also append untracked new files so they render cleanly in Diff review
    if (!cleanRel) {
      const untrackedRes = runGit(canonicalPath, [
        "-c",
        "core.quotePath=false",
        "ls-files",
        "--others",
        "--exclude-standard",
      ]);
      if (untrackedRes.ok && untrackedRes.stdout) {
        const untrackedPaths = untrackedRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 25);
        const blocks: string[] = [];
        let accLen = diffText.length;
        for (const rel of untrackedPaths) {
          if (accLen >= MAX_DIFF_CHARS) break;
          const block = buildUntrackedDiffBlock(rel);
          if (!block) continue;
          blocks.push(block);
          accLen += block.length + 2;
        }
        if (blocks.length > 0) {
          diffText = diffText
            ? `${diffText}\n${blocks.join("\n")}`
            : blocks.join("\n");
        }
      }
    }

    const truncated = diffText.length > MAX_DIFF_CHARS;
    return {
      isGitRepo: true,
      relativePath: cleanRel,
      diff: truncated
        ? `${diffText.slice(0, MAX_DIFF_CHARS)}\n… (diff truncated)`
        : diffText,
      truncated,
    };
  }

  revertFile(
    canonicalPath: string,
    relPath: string
  ): { ok: true; relativePath: string; action: "deleted_untracked" | "reverted_tracked" } {
    const cleanRel = relPath.trim().replace(/^[/\\]+/, "").replace(/\\/g, "/");
    if (!cleanRel) {
      throw new CoreError("VALIDATION_ERROR", "relativePath is required");
    }
    const fullPath = assertPathInsideWorkspace(canonicalPath, cleanRel);

    const gitTop = runGit(canonicalPath, ["rev-parse", "--show-toplevel"]);
    if (!gitTop.ok || !gitTop.stdout) {
      throw new CoreError("VALIDATION_ERROR", "Directory is not a Git repository");
    }

    const statusRes = runGit(canonicalPath, [
      "-c",
      "core.quotePath=false",
      "status",
      "--porcelain",
      "--",
      cleanRel,
    ]);
    const statusLine = statusRes.ok ? statusRes.stdout.split(/\r?\n/)[0] ?? "" : "";
    const isUntracked = statusLine.startsWith("??");

    let action: "deleted_untracked" | "reverted_tracked" = "reverted_tracked";
    if (isUntracked) {
      if (existsSync(fullPath)) {
        if (!statSync(fullPath).isFile()) {
          throw new CoreError(
            "VALIDATION_ERROR",
            `Refusing to delete non-file path: ${cleanRel}`
          );
        }
        rmSync(fullPath, { force: true });
      }
      action = "deleted_untracked";
    } else {
      // Unstage if staged, then restore working tree file from HEAD
      runGit(canonicalPath, ["reset", "HEAD", "--", cleanRel]);
      const checkoutRes = runGit(canonicalPath, ["checkout", "--", cleanRel]);
      if (!checkoutRes.ok) {
        // Fallback for newly staged file with no HEAD version: remove it after unstaging
        const recheck = runGit(canonicalPath, [
          "-c",
          "core.quotePath=false",
          "status",
          "--porcelain",
          "--",
          cleanRel,
        ]);
        if (recheck.ok && recheck.stdout.startsWith("??") && existsSync(fullPath) && statSync(fullPath).isFile()) {
          rmSync(fullPath, { force: true });
          action = "deleted_untracked";
        } else {
          throw new CoreError("INTERNAL_ERROR", `Failed to revert file: ${cleanRel}`);
        }
      }
    }

    // Invalidate caches so next status/list query is fresh
    for (const key of Array.from(this.statusCache.keys())) {
      if (key.endsWith(`:${canonicalPath}`)) {
        this.statusCache.delete(key);
      }
    }
    this.fileIndexCache.delete(canonicalPath);

    return { ok: true, relativePath: cleanRel, action };
  }

  private getOrBuildFileIndex(canonicalPath: string): WorkspaceSearchEntry[] {
    const cached = this.fileIndexCache.get(canonicalPath);
    if (cached && Date.now() - cached.ts < 15_000) {
      return cached.entries;
    }

    const entries: WorkspaceSearchEntry[] = [];
    const MAX_INDEX_ENTRIES = 4_000;
    const MAX_DEPTH = 8;

    const queue: Array<{ absDir: string; relPrefix: string; depth: number }> = [
      { absDir: canonicalPath, relPrefix: "", depth: 0 },
    ];

    while (queue.length > 0 && entries.length < MAX_INDEX_ENTRIES) {
      const current = queue.shift()!;
      let dirents;
      try {
        dirents = readdirSync(current.absDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const d of dirents) {
        if (entries.length >= MAX_INDEX_ENTRIES) break;
        const name = d.name;
        if (d.isDirectory() && IGNORED_TREE_DIRS.has(name)) continue;
        if (name === ".DS_Store" || name === "Thumbs.db") continue;

        const relPath = current.relPrefix ? `${current.relPrefix}/${name}` : name;
        const absPath = join(current.absDir, name);

        if (d.isDirectory()) {
          entries.push({ name, relativePath: relPath, kind: "directory" });
          if (current.depth + 1 < MAX_DEPTH) {
            queue.push({
              absDir: absPath,
              relPrefix: relPath,
              depth: current.depth + 1,
            });
          }
        } else if (d.isFile()) {
          let size: number | undefined;
          try {
            size = statSync(absPath).size;
          } catch {
            // Ignore unreadable stat
          }
          entries.push({
            name,
            relativePath: relPath,
            kind: "file",
            ...(size !== undefined ? { size } : {}),
          });
        }
      }
    }

    this.fileIndexCache.set(canonicalPath, { ts: Date.now(), entries });
    return entries;
  }

  searchFiles(
    canonicalPath: string,
    rawQuery?: string,
    limit = 30
  ): WorkspaceSearchEntry[] {
    const all = this.getOrBuildFileIndex(canonicalPath);
    const q = (rawQuery ?? "").trim().toLowerCase().replace(/\\/g, "/");
    if (!q) {
      // Surface files ahead of directories at shallowest depth for instant `@` ergonomics
      return [...all]
        .sort((a, b) => {
          const da = a.relativePath.split("/").length;
          const db = b.relativePath.split("/").length;
          if (da !== db) return da - db;
          if (a.kind !== b.kind) return a.kind === "file" ? -1 : 1;
          return a.relativePath.localeCompare(b.relativePath);
        })
        .slice(0, limit);
    }

    const scored: Array<{ entry: WorkspaceSearchEntry; score: number }> = [];
    for (const entry of all) {
      const nameL = entry.name.toLowerCase();
      const pathL = entry.relativePath.toLowerCase();
      let score = 0;

      if (nameL === q) {
        score = 1000;
      } else if (nameL.startsWith(q)) {
        score = 800 - Math.min(100, nameL.length);
      } else if (nameL.includes(q)) {
        score = 620 - nameL.indexOf(q) * 2;
      } else if (pathL.includes(q)) {
        score = 450 - pathL.indexOf(q);
      } else {
        // Ordered subsequence fuzzy match (e.g. "aptsx" -> "AgentsPage.tsx")
        let qi = 0;
        let streak = 0;
        let maxStreak = 0;
        for (let i = 0; i < pathL.length && qi < q.length; i++) {
          if (pathL[i] === q[qi]) {
            qi++;
            streak++;
            if (streak > maxStreak) maxStreak = streak;
          } else {
            streak = 0;
          }
        }
        if (qi === q.length) {
          score = 220 + maxStreak * 15 - Math.min(100, pathL.length);
        }
      }

      if (score > 0) {
        if (entry.kind === "file") score += 25;
        scored.push({ entry, score });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.relativePath.length - b.entry.relativePath.length;
    });

    return scored.slice(0, limit).map((s) => s.entry);
  }

  /**
   * Creates an isolated detached Git worktree outside the user's repository (under os.tmpdir())
   * for multi-member isolated development without polluting the main working tree.
   */
  createIsolatedWorktree(
    canonicalPath: string,
    runId: string,
    label: string
  ): { worktreePath: string; gitRoot: string } | null {
    const status = this.getStatus(runId, canonicalPath);
    if (!status.isGitRepo || !status.gitRoot || !status.head) {
      return null;
    }
    // Subdirectory projects need a separate mapping; do not silently run at repository root.
    if (resolve(status.gitRoot) !== resolve(canonicalPath)) return null;
    const mainBaseline = captureWorkspaceManifest(canonicalPath);
    if (!mainBaseline.head) return null;
    const safeRun = runId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) || "run";
    const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 24) || "member";
    const baseDir = join(tmpdir(), "codeteams-worktrees", safeRun);
    const worktreePath = join(baseDir, `${safeLabel}-${Date.now().toString(36)}`);
    try {
      mkdirSync(baseDir, { recursive: true });
      const res = runGit(
        status.gitRoot,
        ["worktree", "add", "--detach", worktreePath, mainBaseline.head!]
      );
      if (!res.ok) return null;
      const clean = captureWorkspaceManifest(worktreePath);
      for (const path of changedManifestPaths(clean, mainBaseline)) {
        const entry = mainBaseline.files[path];
        const target = safeWorkspacePath(worktreePath, path);
        if (!entry || entry.kind === "missing") { if (existsSync(target)) unlinkSync(target); continue; }
        if (entry.kind !== "file") throw new Error(`Cannot seed symlink change: ${path}`);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(safeWorkspacePath(canonicalPath, path)));
        chmodSync(target, entry.mode);
      }
      if (captureWorkspaceManifest(canonicalPath).snapshotRef !== mainBaseline.snapshotRef)
        throw new Error("Main workspace changed while preparing the worktree.");
      this.isolatedBaselines.set(worktreePath, { main: mainBaseline, worktree: captureWorkspaceManifest(worktreePath) });
      return { worktreePath, gitRoot: status.gitRoot };
    } catch {
      return null;
    }
  }

  /**
   * Captures a unified diff of tracked + untracked edits inside an isolated worktree
   * and optionally applies it cleanly onto the main repository when there are no conflicts.
   */
  syncIsolatedWorktreeToMain(
    worktreePath: string,
    mainCanonicalPath: string
  ): { changedFiles: string[]; diffPreview: string; applied: boolean; note: string } {
    const baseline = this.isolatedBaselines.get(worktreePath);
    if (!baseline) return { changedFiles: [], diffPreview: "", applied: false, note: "Missing worktree baseline; contributions retained." };
    const result = new TeamIntegrator(this).integrateWorktrees({
      projectId: "legacy", mainCwd: mainCanonicalPath, baseline: baseline.main,
      preExistingDirtyFiles: new Set(),
      contributions: [{ taskId: "legacy", worktreePath, writeScope: ["*"], baseline: baseline.worktree }],
    });
    if (result.ok) baseline.worktree = captureWorkspaceManifest(worktreePath);
    return { changedFiles: result.appliedFiles, diffPreview: result.summary, applied: result.ok, note: result.summary };
  }

  removeIsolatedWorktree(gitRoot: string, worktreePath: string, integrated = false): void {
    const target = resolve(worktreePath);
    const root = resolve(tmpdir(), "codeteams-worktrees");
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith("..\\") || rel.startsWith("../") || resolve(gitRoot) === target) return;
    // Failed/cancelled work must survive cleanup, including committed contributions.
    const baseline = this.isolatedBaselines.get(worktreePath);
    if (!integrated) {
      if (!baseline) return;
      try { if (changedManifestPaths(baseline.worktree, captureWorkspaceManifest(worktreePath)).length > 0) return; }
      catch { return; }
    }
    try { assertPathInsideWorkspace(root, target); } catch { return; }
    this.isolatedBaselines.delete(worktreePath);
    try {
      runGit(gitRoot, ["worktree", "remove", "--force", worktreePath]);
    } catch {
      // Ignore
    }
    try {
      rmSync(worktreePath, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  }
}
