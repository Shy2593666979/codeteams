import { existsSync, readdirSync, rmSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { homedir } from "node:os";

const SECRET_ENV_PATTERN =
  /(KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH|BEARER)/i;

/**
 * Redacts potential secrets from text/log output.
 */
export function redactSecrets(
  text: string,
  knownSecrets: Iterable<string> = []
): string {
  let out = text;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  // Common API key prefixes (sk-..., ghp_..., AIza..., xai-...)
  out = out.replace(
    /\b(sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|xai-[a-zA-Z0-9_-]{16,})\b/g,
    "[REDACTED]"
  );
  return out;
}

export function sanitizeEnvForLogs(
  env: Record<string, string | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    result[k] = SECRET_ENV_PATTERN.test(k) ? "[REDACTED]" : v;
  }
  return result;
}

const EXECUTABLE_CACHE_TTL_MS = 5 * 60_000;
const executableCache = new Map<string, { ts: number; path: string | null }>();
let windowsPathIndex: { ts: number; byLowerName: Map<string, string> } | null = null;

export function clearExecutableCache(): void {
  executableCache.clear();
  windowsPathIndex = null;
}

/**
 * Cleans up partial/broken `_npx/<hash>` directories missing `package.json` (which can occur
 * if a previous `npx` download was interrupted on Windows and otherwise causes permanent ENOENT).
 */
export function cleanupBrokenNpxCacheDirs(): void {
  try {
    const candidates =
      process.platform === "win32"
        ? [
            process.env.LOCALAPPDATA
              ? join(process.env.LOCALAPPDATA, "npm-cache", "_npx")
              : "",
            join(homedir(), "AppData", "Local", "npm-cache", "_npx"),
          ]
        : [join(homedir(), ".npm", "_npx")];
    const visited = new Set<string>();
    for (const npxRoot of candidates) {
      if (!npxRoot || visited.has(npxRoot) || !existsSync(npxRoot)) continue;
      visited.add(npxRoot);
      for (const name of readdirSync(npxRoot)) {
        const dir = join(npxRoot, name);
        if (!existsSync(join(dir, "package.json"))) {
          try {
            rmSync(dir, { recursive: true, force: true });
          } catch {
            // Skip if locked by another running npx process
          }
        }
      }
    }
  } catch {
    // Non-fatal
  }
}

function getWindowsPathIndex(expandedPath: string): Map<string, string> {
  const now = Date.now();
  if (windowsPathIndex && now - windowsPathIndex.ts < EXECUTABLE_CACHE_TTL_MS) {
    return windowsPathIndex.byLowerName;
  }
  const byLowerName = new Map<string, string>();
  const dirs = expandedPath
    .split(";")
    .map((d) => d.trim().replace(/^"+|"+$/g, ""))
    .filter(Boolean);
  for (const dir of dirs) {
    try {
      const entries = readdirSync(dir);
      for (const name of entries) {
        const lower = name.toLowerCase();
        if (!byLowerName.has(lower)) {
          byLowerName.set(lower, join(dir, name));
        }
      }
    } catch {
      // Skip non-existent or inaccessible PATH directory
    }
  }
  windowsPathIndex = { ts: now, byLowerName };
  return byLowerName;
}

/**
 * On Windows, PATH entries stored as REG_SZ (instead of REG_EXPAND_SZ) may contain
 * unexpanded placeholders such as `%LOCALAPPDATA%\agy\bin`. Expand them so `Bun.which`
 * can locate user-installed CLI tools reliably.
 */
function getExpandedWindowsPath(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const raw = process.env.PATH ?? process.env.Path ?? "";
  if (!raw || !raw.includes("%")) return raw || undefined;
  return raw.replace(/%([^%]+)%/g, (full, varName: string) => {
    const direct = process.env[varName];
    if (direct !== undefined) return direct;
    const upper = varName.toUpperCase();
    for (const [k, v] of Object.entries(process.env)) {
      if (k.toUpperCase() === upper && v !== undefined) {
        return v;
      }
    }
    return full;
  });
}

/**
 * Safely resolves an executable on PATH or absolute path across Windows/macOS/Linux.
 * Uses a short TTL cache to avoid repeated synchronous PATH directory scans;
 * call `clearExecutableCache()` on explicit re-detect.
 */
export function resolveExecutable(command: string): string | null {
  if (!command || /[\r\n\0]/.test(command)) return null;
  if (isAbsolute(command)) {
    return existsSync(command) ? command : null;
  }

  const now = Date.now();
  const cached = executableCache.get(command);
  if (cached && now - cached.ts < EXECUTABLE_CACHE_TTL_MS) {
    return cached.path;
  }

  const expandedWinPath = getExpandedWindowsPath();
  let resolved: string | null = null;

  if (process.platform === "win32" && expandedWinPath) {
    const idx = getWindowsPathIndex(expandedWinPath);
    const lowerCmd = command.toLowerCase();
    const hasExt = /\.[a-z0-9]+$/i.test(lowerCmd);
    if (hasExt) {
      resolved = idx.get(lowerCmd) ?? null;
    } else {
      for (const ext of [".exe", ".cmd", ".bat", ".com", ""]) {
        const hit = idx.get(`${lowerCmd}${ext}`);
        if (hit) {
          resolved = hit;
          break;
        }
      }
    }
  } else {
    const whichOpts = expandedWinPath ? { PATH: expandedWinPath } : undefined;
    resolved = Bun.which(command, whichOpts) ?? null;
  }

  executableCache.set(command, { ts: now, path: resolved });
  return resolved;
}

/**
 * Prepares safe argv for `Bun.spawn` without shell string interpolation.
 * On Windows, `.cmd`/`.bat` shims cannot be executed directly by CreateProcess
 * without `cmd.exe /d /c`; arguments are passed as separate array elements and validated.
 */
export function buildSpawnArgv(
  command: string,
  args: string[]
): { argv: string[]; resolvedPath: string | null } {
  const resolved = resolveExecutable(command);
  const exe = resolved ?? command;

  // Reject control characters in arguments
  for (const arg of args) {
    if (/[\r\n\0]/.test(arg)) {
      throw new Error("Invalid control character in spawn argument");
    }
  }

  if (process.platform === "win32") {
    const ext = extname(exe).toLowerCase();
    if (ext === ".cmd" || ext === ".bat") {
      return {
        argv: ["cmd.exe", "/d", "/c", exe, ...args],
        resolvedPath: resolved,
      };
    }
  }

  return {
    argv: [exe, ...args],
    resolvedPath: resolved,
  };
}

/**
 * Resolves the OS system proxy into HTTP_PROXY/HTTPS_PROXY env vars when no
 * explicit proxy env var is already configured. On Windows, CLI agents (Go/Node/Rust)
 * do not read WinINET / Clash Verge registry settings unless exported via env vars.
 */
let cachedSystemProxy: { ts: number; env: Record<string, string> } | null = null;

function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function resolveSystemProxyEnv(
  existingEnv: Record<string, string | undefined>
): Record<string, string> {
  const hasExplicit = Boolean(
    existingEnv.HTTP_PROXY ||
      existingEnv.HTTPS_PROXY ||
      existingEnv.http_proxy ||
      existingEnv.https_proxy ||
      existingEnv.ALL_PROXY ||
      existingEnv.all_proxy
  );
  if (hasExplicit) return {};
  if (process.platform !== "win32") return {};

  const now = Date.now();
  if (cachedSystemProxy && now - cachedSystemProxy.ts < 5_000) {
    return cachedSystemProxy.env;
  }

  let resolved: Record<string, string> = {};
  try {
    const proc = Bun.spawnSync(
      [
        "reg.exe",
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ],
      { stdout: "pipe", stderr: "ignore" }
    );
    if (proc.exitCode === 0) {
      const out = new TextDecoder().decode(proc.stdout);
      const enableMatch = out.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i);
      const enabled = enableMatch && Number.parseInt(enableMatch[1]!, 16) === 1;
      const serverMatch = out.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
      const rawServer = serverMatch?.[1]?.trim() ?? "";

      if (enabled && rawServer) {
        let httpProxy = "";
        let httpsProxy = "";
        if (rawServer.includes("=")) {
          for (const part of rawServer.split(";")) {
            const [k, v] = part.split("=", 2);
            if (!k || !v) continue;
            const key = k.trim().toLowerCase();
            if (key === "http") httpProxy = normalizeProxyUrl(v);
            if (key === "https") httpsProxy = normalizeProxyUrl(v);
          }
          if (!httpsProxy) httpsProxy = httpProxy;
          if (!httpProxy) httpProxy = httpsProxy;
        } else {
          httpProxy = normalizeProxyUrl(rawServer);
          httpsProxy = httpProxy;
        }

        if (httpProxy || httpsProxy) {
          const noProxy =
            existingEnv.NO_PROXY ||
            existingEnv.no_proxy ||
            "localhost,127.0.0.1,::1";
          resolved = {
            ...(httpProxy ? { HTTP_PROXY: httpProxy, http_proxy: httpProxy } : {}),
            ...(httpsProxy ? { HTTPS_PROXY: httpsProxy, https_proxy: httpsProxy } : {}),
            NO_PROXY: noProxy,
            no_proxy: noProxy,
          };
        }
      }
    }
  } catch {
    // Registry unavailable; proceed without proxy
  }

  cachedSystemProxy = { ts: now, env: resolved };
  return resolved;
}

/**
 * Kills a process and its entire child tree across platforms.
 */
export async function killProcessTree(pid: number): Promise<void> {
  if (!pid || pid <= 0) return;

  if (process.platform === "win32") {
    try {
      const killer = Bun.spawn(
        ["taskkill", "/pid", String(pid), "/t", "/f"],
        { stdout: "ignore", stderr: "ignore" }
      );
      await killer.exited;
    } catch {
      // Process may already have exited
    }
    return;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }

  await new Promise((r) => setTimeout(r, 300));
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already exited
  }
}

function escapePowerShellSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function escapePosixSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Launches a visible, interactive OS terminal window running a validated command + args
 * (e.g., `codebuddy login`, `claude login`, `codex login`, or ACP `type: "terminal"` auth).
 * Uses safe encoded/escaped invocation to avoid shell metacharacter injection.
 */
export function launchInteractiveTerminal(params: {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  title?: string;
}): { commandDisplay: string } {
  const { command, args, cwd, env, title } = params;
  if (!command || /[\r\n\0]/.test(command)) {
    throw new Error("Invalid command for terminal launch");
  }
  for (const arg of args) {
    if (/[\r\n\0]/.test(arg)) {
      throw new Error("Invalid control character in terminal argument");
    }
  }

  const resolved = resolveExecutable(command) ?? command;
  const commandDisplay = [command, ...args].join(" ").trim();
  const safeTitle = (title ?? `CodeTeams Login — ${command}`).replace(/[\r\n\0"]/g, " ");

  const mergedEnv: Record<string, string | undefined> = {
    ...process.env,
    ...env,
  };
  const systemProxy = resolveSystemProxyEnv(mergedEnv);
  const childEnv: Record<string, string | undefined> = {
    ...systemProxy,
    ...mergedEnv,
  };

  if (process.platform === "win32") {
    const argArray =
      args.length > 0
        ? `@(${args.map(escapePowerShellSingleQuoted).join(", ")})`
        : "@()";
    const psLines = [
      `$Host.UI.RawUI.WindowTitle = ${escapePowerShellSingleQuoted(safeTitle)}`,
      `Set-Location -LiteralPath ${escapePowerShellSingleQuoted(cwd)}`,
      `Write-Host ${escapePowerShellSingleQuoted(`> ${commandDisplay}`)} -ForegroundColor Cyan`,
      `& ${escapePowerShellSingleQuoted(resolved)} ${argArray}`,
      `Write-Host ""`,
      `Write-Host "登录或配置完成后可关闭此窗口，返回 CodeTeams 点击「测试连接」。" -ForegroundColor Green`,
    ];
    const encoded = Buffer.from(psLines.join("\r\n"), "utf16le").toString("base64");
    const proc = Bun.spawn(
      [
        "cmd.exe",
        "/d",
        "/c",
        "start",
        safeTitle,
        "powershell.exe",
        "-NoExit",
        "-EncodedCommand",
        encoded,
      ],
      {
        cwd,
        env: childEnv,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }
    );
    proc.unref();
    return { commandDisplay };
  }

  if (process.platform === "darwin") {
    const shellCmd = `cd ${escapePosixSingleQuoted(cwd)} && ${[resolved, ...args]
      .map(escapePosixSingleQuoted)
      .join(" ")}`;
    const appleScript = `tell application "Terminal"
  activate
  do script ${JSON.stringify(shellCmd)}
end tell`;
    const proc = Bun.spawn(["osascript", "-e", appleScript], {
      cwd,
      env: childEnv,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    proc.unref();
    return { commandDisplay };
  }

  const shellCmd = `cd ${escapePosixSingleQuoted(cwd)} && ${[resolved, ...args]
    .map(escapePosixSingleQuoted)
    .join(" ")}; exec $SHELL`;
  const candidates: string[][] = [
    ["x-terminal-emulator", "-e", "sh", "-lc", shellCmd],
    ["gnome-terminal", "--", "sh", "-lc", shellCmd],
    ["konsole", "-e", "sh", "-lc", shellCmd],
    ["xterm", "-e", "sh", "-lc", shellCmd],
  ];
  for (const argv of candidates) {
    if (resolveExecutable(argv[0]!)) {
      const proc = Bun.spawn(argv, {
        cwd,
        env: childEnv,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      proc.unref();
      return { commandDisplay };
    }
  }
  throw new Error("No supported desktop terminal emulator found on PATH");
}
