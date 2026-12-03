import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, isAbsolute } from "node:path";
import { ToolkitError } from "../errors";

const execute = promisify(execFile);

// A fixed, read-only probe. No user-supplied values are interpolated into PowerShell.
const WINDOWS_PROBE = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'SilentlyContinue'
$paths = @()
$paths += Get-Process -Name WorkBuddy,WorkBuddy-app | ForEach-Object { $_.Path }
$roots = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')
foreach ($root in $roots) {
  Get-ItemProperty -Path $root | Where-Object { $_.DisplayName -match '(?i)WorkBuddy' } | ForEach-Object {
    if ($_.InstallLocation) { $paths += Join-Path $_.InstallLocation 'WorkBuddy.exe' }
    if ($_.DisplayIcon) { $paths += $_.DisplayIcon }
  }
}
foreach ($root in @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WorkBuddy.exe', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WorkBuddy.exe')) {
  $entry = Get-ItemProperty -LiteralPath $root
  if ($entry) { $paths += $entry.'(default)' }
}
ConvertTo-Json -InputObject @($paths | Where-Object { $_ } | Select-Object -Unique) -Compress
`;

export function parseWindowsWorkBuddyPaths(output: string): string[] {
  try {
    const parsed: unknown = JSON.parse(output.replace(/^\uFEFF/, "").trim());
    const values = Array.isArray(parsed) ? parsed : [parsed];
    return [...new Set(values.filter((v): v is string => typeof v === "string").map(value => {
      const quoted = value.trim().match(/^"([^"]+)"(?:\s*,\s*-?\d+)?$/);
      return quoted ? quoted[1]! : value.trim().replace(/,\s*-?\d+$/, "");
    }).filter(value => isAbsolute(value) && ["workbuddy.exe", "workbuddy-app.exe"].includes(basename(value).toLowerCase())))];
  } catch { return []; }
}

/** New Windows versions use a small update launcher at the install root.
 * ELECTRON_RUN_AS_NODE must target the active version's real Electron binary. */
export async function resolveWorkBuddyRuntime(configured: string, deps: { resolve?: typeof resolveWorkBuddyExecutable } = {}): Promise<string> {
  const executable = await (deps.resolve ?? resolveWorkBuddyExecutable)(configured);
  const root = dirname(executable);
  try { if ((await stat(join(root, "icudtl.dat"))).isFile()) return executable; } catch { /* Possibly a versioned launcher. */ }
  let activated: string | undefined;
  try {
    const record = (await readFile(join(root, "activation.record"), "utf8")).trim().split(/\r?\n/);
    if (record[0] === "WB-ACTIVATION-1" && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(record[3] ?? "")) activated = record[3];
  } catch { /* Older installers have no activation record. */ }
  let versions: string[] = activated ? [activated] : [];
  if (!activated) {
    try { versions = (await readdir(join(root, "versions"))).filter(v => /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(v)).sort((a, b) => b.localeCompare(a, "en", { numeric: true })).slice(0, 20); } catch { /* Not a versioned install. */ }
  }
  for (const version of versions) {
    for (const name of ["WorkBuddy-app.exe", "WorkBuddy.exe"]) {
      const candidate = join(root, "versions", version, name);
      try { if ((await stat(candidate)).isFile() && (await stat(join(dirname(candidate), "icudtl.dat"))).isFile()) return candidate; } catch { /* Try next layout. */ }
    }
  }
  if (activated || versions.length) throw new ToolkitError("未找到当前版本的 WorkBuddy 运行时，客户端可能正在更新，请更新完成后重试。");
  // Non-Windows/macOS layouts can omit icudtl.dat next to the binary.
  return executable;
}

export async function probeWindowsWorkBuddy(): Promise<string[]> {
  try {
    const result = await execute("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_PROBE], { encoding: "utf8", timeout: 5000, maxBuffer: 256 * 1024, windowsHide: true });
    return parseWindowsWorkBuddyPaths(result.stdout);
  } catch { return []; }
}

export async function resolveWorkBuddyExecutable(configured: string, deps: { platform?: NodeJS.Platform; defaults?: string[]; probe?: () => Promise<string[]> } = {}): Promise<string> {
  const platform = deps.platform ?? process.platform;
  const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  const defaults = deps.defaults ?? (platform === "win32"
    ? [join(local, "Programs", "WorkBuddy", "WorkBuddy.exe"), join(local, "WorkBuddy", "WorkBuddy.exe"), ...[process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((p): p is string => !!p).map(p => join(p, "WorkBuddy", "WorkBuddy.exe"))]
    : platform === "darwin" ? ["/Applications/WorkBuddy.app/Contents/MacOS/WorkBuddy"] : ["/usr/bin/workbuddy", "/opt/WorkBuddy/workbuddy"]);
  const find = async (candidates: string[]) => {
    for (const candidate of candidates) {
      if (!isAbsolute(candidate)) continue;
      try { if ((await stat(candidate)).isFile()) return candidate; } catch { /* Try next installation. */ }
    }
    return undefined;
  };
  const explicitOrDefault = await find(configured ? [configured] : defaults);
  if (explicitOrDefault) return explicitOrDefault;
  if (!configured && platform === "win32") {
    const detected = await find(await (deps.probe ?? probeWindowsWorkBuddy)());
    if (detected) return detected;
  }
  throw new ToolkitError(configured ? "配置的 WorkBuddy 客户端路径无效，请重新选择可执行文件。" : "未找到 WorkBuddy 客户端，请在配置中选择客户端可执行文件。");
}
