import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readdirSync, readlinkSync, readSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { assertPathInsideWorkspace } from "@codeteams/acp";

export interface WorkspaceFileDigest { kind: "file" | "symlink" | "missing"; digest: string; mode: number }
export interface WorkspaceManifest { head: string | null; branch: string | null; files: Record<string, WorkspaceFileDigest>; snapshotRef: string }

export function safeWorkspacePath(cwd: string, path: string): string {
  const target = resolve(cwd, path);
  const rel = relative(resolve(cwd), target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || resolve(path) === path) throw new Error(`Invalid workspace-relative path: ${path}`);
  assertPathInsideWorkspace(cwd, dirname(target));
  return target;
}

export function digestWorkspaceFile(cwd: string, path: string): WorkspaceFileDigest {
  const target = safeWorkspacePath(cwd, path);
  let stat;
  try { stat = lstatSync(target); } catch (error: any) {
    if (error.code === "ENOENT") return { kind: "missing", digest: "", mode: 0 };
    throw error;
  }
  if (stat.isSymbolicLink()) return { kind: "symlink", digest: createHash("sha256").update(readlinkSync(target)).digest("hex"), mode: stat.mode & 0o777 };
  if (!stat.isFile()) throw new Error(`Unsupported workspace entry: ${path}`);
  const hash = createHash("sha256");
  const fd = openSync(target, "r");
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
  } finally { closeSync(fd); }
  const after = lstatSync(target);
  if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ino !== after.ino)
    throw new Error(`Workspace changed during snapshot: ${path}`);
  return { kind: "file", digest: hash.digest("hex"), mode: stat.mode & 0o777 };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

export function captureWorkspaceManifest(cwd: string): WorkspaceManifest {
  let gitRepo = false;
  try { gitRepo = git(cwd, ["rev-parse", "--is-inside-work-tree"]).trim() === "true"; } catch {}
  let head: string | null = null;
  let branch: string | null = null;
  let paths: string[] = [];
  if (gitRepo) {
    try { head = git(cwd, ["rev-parse", "--verify", "HEAD"]).trim(); } catch {}
    try { branch = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]).trim(); } catch {}
    paths = git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean);
  } else {
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(cwd, dir), { withFileTypes: true })) {
        if ([".git", "node_modules", ".codeteams"].includes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path); else paths.push(path);
        if (paths.length > 100_000) throw new Error("Workspace snapshot exceeds the supported file count.");
      }
    };
    walk("");
  }
  if (paths.length > 100_000) throw new Error("Workspace snapshot exceeds the supported file count.");
  const files: WorkspaceManifest["files"] = Object.create(null);
  for (const path of [...new Set(paths)].sort()) files[path.replace(/\\/g, "/")] = digestWorkspaceFile(cwd, path);
  const snapshotRef = `snap-${createHash("sha256").update(JSON.stringify({ head, branch, files })).digest("hex")}`;
  return { head, branch, files, snapshotRef };
}

export function sameFile(a?: WorkspaceFileDigest, b?: WorkspaceFileDigest): boolean {
  const missing = (entry?: WorkspaceFileDigest) => !entry || entry.kind === "missing";
  return missing(a) && missing(b) || !!a && !!b && a.kind === b.kind && a.digest === b.digest && a.mode === b.mode;
}

export function changedManifestPaths(before: WorkspaceManifest, after: WorkspaceManifest): string[] {
  return [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter(path => !sameFile(before.files[path], after.files[path])).sort();
}
