import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildSpawnArgv,
  resolveExecutable,
  resolveSystemProxyEnv,
} from "@codeteams/acp";
import {
  CoreError,
  type AgentDefinition,
} from "@codeteams/shared";

export interface ManagedAgentSpec {
  agentId: string;
  canAutoInstall: boolean;
  npmPackage?: string;
  binName?: string;
  acpArgs?: string[];
  registryId?: string;
  githubRepo?: string;
}

export interface ManagedInstallInfo {
  agentId: string;
  dir: string;
  executablePath: string;
  /** Extra leading args when executing via `node <script>` fallback */
  prefixArgs: string[];
  acpArgs: string[];
  version: string | null;
  npmPackage: string;
}

const ACP_REGISTRY_URL =
  "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

export const MANAGED_AGENT_SPECS: Record<string, ManagedAgentSpec> = {
  antigravity: {
    agentId: "antigravity",
    canAutoInstall: false,
    registryId: "antigravity-acp",
  },
  codex: {
    agentId: "codex",
    canAutoInstall: true,
    npmPackage: "@agentclientprotocol/codex-acp",
    binName: "codex-acp",
    acpArgs: [],
    registryId: "codex-acp",
  },
  "claude-code": {
    agentId: "claude-code",
    canAutoInstall: true,
    npmPackage: "@agentclientprotocol/claude-agent-acp",
    binName: "claude-agent-acp",
    acpArgs: [],
    registryId: "claude-acp",
  },
  "gemini-cli": {
    agentId: "gemini-cli",
    canAutoInstall: true,
    npmPackage: "@google/gemini-cli",
    binName: "gemini",
    acpArgs: ["--acp"],
    registryId: "gemini",
  },
  "cursor-agent": {
    agentId: "cursor-agent",
    canAutoInstall: false,
    registryId: "cursor",
  },
  "github-copilot-cli": {
    agentId: "github-copilot-cli",
    canAutoInstall: true,
    npmPackage: "@github/copilot",
    binName: "copilot",
    acpArgs: ["--acp"],
    registryId: "github-copilot-cli",
  },
  "grok-build": {
    agentId: "grok-build",
    canAutoInstall: true,
    npmPackage: "@xai-official/grok",
    binName: "grok",
    acpArgs: ["agent", "stdio"],
    registryId: "grok-build",
  },
  "kiro-cli": {
    agentId: "kiro-cli",
    canAutoInstall: false,
    registryId: "kiro",
  },
  "qwen-code": {
    agentId: "qwen-code",
    canAutoInstall: true,
    npmPackage: "@qwen-code/qwen-code",
    binName: "qwen",
    acpArgs: ["--acp", "--experimental-skills"],
    registryId: "qwen-code",
  },
  "kimi-code": {
    agentId: "kimi-code",
    canAutoInstall: true,
    npmPackage: "@moonshot-ai/kimi-code",
    binName: "kimi",
    acpArgs: ["acp"],
    registryId: "kimi-code",
  },
  "qoder-cli": {
    agentId: "qoder-cli",
    canAutoInstall: true,
    npmPackage: "@qoder-ai/qodercli",
    binName: "qodercli",
    acpArgs: ["--acp"],
    registryId: "qoder",
  },
  "codebuddy-code": {
    agentId: "codebuddy-code",
    canAutoInstall: true,
    npmPackage: "@tencent-ai/codebuddy-code",
    binName: "codebuddy",
    acpArgs: ["--acp"],
    registryId: "codebuddy-code",
  },
  "trae-cli": {
    agentId: "trae-cli",
    canAutoInstall: false,
  },
  "minimax-code": {
    agentId: "minimax-code",
    canAutoInstall: true,
    npmPackage: "@minimax-ai/code-acp",
    binName: "minimax-code-acp",
    acpArgs: ["acp"],
    registryId: "minimax-code",
  },
  "iflow-cli": {
    agentId: "iflow-cli",
    canAutoInstall: true,
    npmPackage: "@iflow-ai/iflow-cli",
    binName: "iflow",
    acpArgs: ["--experimental-acp"],
  },
  "deepseek-harness": {
    agentId: "deepseek-harness",
    canAutoInstall: false,
    githubRepo: "deepseek-ai/deepseek-harness",
  },
  "glm-agent": {
    agentId: "glm-agent",
    canAutoInstall: true,
    npmPackage: "glm-acp-agent",
    binName: "glm-acp-agent",
    acpArgs: [],
    registryId: "glm-acp-agent",
  },
  opencode: {
    agentId: "opencode",
    canAutoInstall: true,
    npmPackage: "opencode-ai",
    binName: "opencode",
    acpArgs: ["acp"],
    registryId: "opencode",
  },
  cline: {
    agentId: "cline",
    canAutoInstall: true,
    npmPackage: "cline",
    binName: "cline",
    acpArgs: ["--acp"],
    registryId: "cline",
  },
  goose: {
    agentId: "goose",
    canAutoInstall: false,
    registryId: "goose",
  },
};

export function getManagedAgentSpec(agentId: string): ManagedAgentSpec | null {
  return MANAGED_AGENT_SPECS[agentId] ?? null;
}

export function canAutoInstallAgent(agentId: string): boolean {
  const spec = MANAGED_AGENT_SPECS[agentId];
  return Boolean(spec?.canAutoInstall && spec.npmPackage);
}

export function getManagedAgentDir(userDataDir: string, agentId: string): string {
  const safeId = agentId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(userDataDir, "managed-agents", safeId);
}

function normalizeVersionParts(raw: string): number[] | null {
  const cleaned = raw.trim().replace(/^v/i, "").split(/[-+]/)[0] ?? "";
  if (!cleaned || !/^\d+(\.\d+)*$/.test(cleaned)) return null;
  return cleaned.split(".").map((n) => Number.parseInt(n, 10));
}

/**
 * Compares two version strings (semver like `2.15.0` or date-based like `2026.11.22`).
 * Returns `true` strictly when `latest` is newer than `current`.
 */
export function isNewerVersion(
  latest: string | null | undefined,
  current: string | null | undefined
): boolean {
  if (!latest || !current) return false;
  const a = normalizeVersionParts(latest);
  const b = normalizeVersionParts(current);
  if (!a || !b) return false;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (va !== vb) return va > vb;
  }
  return false;
}

/**
 * Synchronously inspects `<userDataDir>/managed-agents/<agentId>` (pure fs stat/read, <1ms).
 * Never spawns any process or triggers downloads.
 */
export function detectManagedInstall(
  userDataDir: string,
  agentId: string
): ManagedInstallInfo | null {
  const spec = MANAGED_AGENT_SPECS[agentId];
  if (!spec?.npmPackage) return null;

  const dir = getManagedAgentDir(userDataDir, agentId);
  const pkgDir = join(dir, "node_modules", ...spec.npmPackage.split("/"));
  const pkgJsonPath = join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) return null;

  let pkg: { version?: unknown; bin?: unknown } | null = null;
  try {
    pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
      version?: unknown;
      bin?: unknown;
    };
  } catch {
    return null;
  }

  const version =
    typeof pkg?.version === "string" && pkg.version.trim()
      ? pkg.version.trim()
      : null;

  // Determine binary name and script path from package.json `bin`
  const candidateBinNames: string[] = [];
  let scriptRelPath: string | null = null;

  if (typeof pkg?.bin === "string" && pkg.bin.trim()) {
    const unscoped = spec.npmPackage.split("/").pop() ?? spec.binName ?? agentId;
    candidateBinNames.push(unscoped);
    if (spec.binName && spec.binName !== unscoped) {
      candidateBinNames.push(spec.binName);
    }
    scriptRelPath = pkg.bin.trim();
  } else if (pkg?.bin && typeof pkg.bin === "object") {
    const binRecord = pkg.bin as Record<string, unknown>;
    if (spec.binName && typeof binRecord[spec.binName] === "string") {
      candidateBinNames.push(spec.binName);
      scriptRelPath = binRecord[spec.binName] as string;
    }
    for (const [key, val] of Object.entries(binRecord)) {
      if (typeof val === "string" && !candidateBinNames.includes(key)) {
        candidateBinNames.push(key);
        if (!scriptRelPath) scriptRelPath = val;
      }
    }
  } else if (spec.binName) {
    candidateBinNames.push(spec.binName);
  }

  const binDir = join(dir, "node_modules", ".bin");
  const isWin = process.platform === "win32";

  for (const name of candidateBinNames) {
    const candidates = isWin
      ? [join(binDir, `${name}.cmd`), join(binDir, `${name}.exe`), join(binDir, name)]
      : [join(binDir, name)];
    for (const full of candidates) {
      if (existsSync(full)) {
        return {
          agentId,
          dir,
          executablePath: full,
          prefixArgs: [],
          acpArgs: spec.acpArgs ?? [],
          version,
          npmPackage: spec.npmPackage,
        };
      }
    }
  }

  // Fallback: execute the bin JS script directly with `node`
  if (scriptRelPath) {
    const fullScript = resolve(pkgDir, scriptRelPath);
    if (existsSync(fullScript)) {
      const nodePath = resolveExecutable("node") ?? "node";
      return {
        agentId,
        dir,
        executablePath: nodePath,
        prefixArgs: [fullScript],
        acpArgs: spec.acpArgs ?? [],
        version,
        npmPackage: spec.npmPackage,
      };
    }
  }

  return null;
}

/**
 * Installs or updates a managed npm-based Coding Agent inside
 * `<userDataDir>/managed-agents/<agentId>` using `npm install --prefix`.
 */
export async function installOrUpdateManagedAgent(params: {
  userDataDir: string;
  agentId: string;
  env?: Record<string, string>;
}): Promise<ManagedInstallInfo> {
  const spec = MANAGED_AGENT_SPECS[params.agentId];
  if (!spec?.canAutoInstall || !spec.npmPackage) {
    throw new CoreError(
      "VALIDATION_ERROR",
      `Agent "${params.agentId}" 不支持应用内一键安装，请前往官网安装。`
    );
  }

  const npmBin = resolveExecutable("npm");
  if (!npmBin) {
    throw new CoreError(
      "AGENT_NOT_INSTALLED",
      "未检测到本机 npm 环境，请先安装 Node.js（自带 npm）后再试。"
    );
  }

  const dir = getManagedAgentDir(params.userDataDir, params.agentId);
  mkdirSync(dir, { recursive: true });

  const manifestPath = join(dir, "package.json");
  if (!existsSync(manifestPath)) {
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          name: `codeteams-managed-${params.agentId.replace(/[^a-z0-9-]/gi, "-")}`,
          private: true,
        },
        null,
        2
      ),
      "utf8"
    );
  }

  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") mergedEnv[k] = v;
  }
  const proxyEnv = resolveSystemProxyEnv(mergedEnv);
  const spawnEnv: Record<string, string> = {
    ...proxyEnv,
    ...mergedEnv,
    ...(params.env ?? {}),
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NPM_CONFIG_FUND: "false",
    NPM_CONFIG_AUDIT: "false",
  };

  const { argv } = buildSpawnArgv(npmBin, [
    "install",
    "--prefix",
    dir,
    "--no-audit",
    "--no-fund",
    "--prefer-online",
    `${spec.npmPackage}@latest`,
  ]);

  const proc = Bun.spawn(argv, {
    cwd: dir,
    env: spawnEnv,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  const timeoutMs = 300_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // Ignore
    }
  }, timeoutMs);

  let exitCode: number;
  let stderrText = "";
  let stdoutText = "";
  try {
    [exitCode, stdoutText, stderrText] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
  } finally {
    clearTimeout(timer);
  }

  if (timedOut) {
    throw new CoreError(
      "TIMEOUT",
      `安装 ${spec.npmPackage} 超时（5 分钟），请检查网络连接或代理配置后重试。`
    );
  }

  if (exitCode !== 0) {
    const errLines = (stderrText || stdoutText)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("npm warn"))
      .slice(-4)
      .join(" | ");
    throw new CoreError(
      "INTERNAL_ERROR",
      `安装 ${spec.npmPackage} 失败（退出码 ${exitCode}）${errLines ? `：${errLines}` : ""}`
    );
  }

  const installed = detectManagedInstall(params.userDataDir, params.agentId);
  if (!installed) {
    throw new CoreError(
      "INTERNAL_ERROR",
      `已完成 ${spec.npmPackage} 下载，但未在托管目录找到可执行入口。`
    );
  }

  return installed;
}

export function uninstallManagedAgent(
  userDataDir: string,
  agentId: string
): boolean {
  const dir = getManagedAgentDir(userDataDir, agentId);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

async function fetchNpmLatestVersion(
  npmPackage: string,
  timeoutMs = 5000
): Promise<string | null> {
  try {
    const encoded = encodeURIComponent(npmPackage).replace(/^%40/, "@");
    const res = await fetch(`https://registry.npmjs.org/${encoded}/latest`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === "string" && data.version.trim()
      ? data.version.trim()
      : null;
  } catch {
    return null;
  }
}

async function fetchGithubLatestReleaseVersion(
  repo: string,
  timeoutMs = 5000
): Promise<string | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "CodeTeams-Desktop",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { tag_name?: unknown };
    if (typeof data.tag_name === "string" && data.tag_name.trim()) {
      return data.tag_name.trim().replace(/^v/i, "");
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Lightweight, metadata-only version check (0 package downloads).
 * 1. Single GET to the official ACP Registry JSON (covers 16 built-in agents).
 * 2. Targeted npm/GitHub JSON queries for any installed npm agents or non-registry agents
 *    so `待更新` badges reflect the true latest release immediately.
 */
export async function fetchLatestAgentVersions(
  presets: AgentDefinition[],
  installedAgentIds?: Set<string>
): Promise<Record<string, string>> {
  const versions: Record<string, string> = {};

  // 1. Official ACP Registry JSON (1 request for all registry agents)
  try {
    const res = await fetch(ACP_REGISTRY_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const json = (await res.json()) as
        | { agents?: Array<{ id?: unknown; version?: unknown }> }
        | Array<{ id?: unknown; version?: unknown }>;
      const entries = Array.isArray(json)
        ? json
        : Array.isArray(json?.agents)
          ? json.agents
          : [];
      const byRegistryId = new Map<string, string>();
      for (const item of entries) {
        if (
          typeof item?.id === "string" &&
          typeof item?.version === "string" &&
          item.version.trim()
        ) {
          byRegistryId.set(item.id.trim(), item.version.trim());
        }
      }

      for (const preset of presets) {
        const spec = MANAGED_AGENT_SPECS[preset.id];
        const regId = spec?.registryId ?? preset.registryId ?? null;
        if (regId && byRegistryId.has(regId)) {
          versions[preset.id] = byRegistryId.get(regId)!;
        }
      }
    }
  } catch {
    // Offline or registry temporarily unreachable — fall back gracefully to npm checks
  }

  // 2. Targeted npm / GitHub JSON checks for installed agents & non-registry npm agents
  const extraChecks: Array<Promise<void>> = [];
  for (const preset of presets) {
    const spec = MANAGED_AGENT_SPECS[preset.id];
    if (!spec) continue;
    const isInstalled = installedAgentIds?.has(preset.id) ?? false;

    if (spec.npmPackage && (isInstalled || !versions[preset.id])) {
      extraChecks.push(
        fetchNpmLatestVersion(spec.npmPackage).then((npmVer) => {
          if (!npmVer) return;
          const prev = versions[preset.id];
          if (!prev || isNewerVersion(npmVer, prev)) {
            versions[preset.id] = npmVer;
          }
        })
      );
    } else if (spec.githubRepo && isInstalled && !versions[preset.id]) {
      extraChecks.push(
        fetchGithubLatestReleaseVersion(spec.githubRepo).then((ghVer) => {
          if (ghVer) versions[preset.id] = ghVer;
        })
      );
    }
  }

  if (extraChecks.length > 0) {
    await Promise.allSettled(extraChecks);
  }

  return versions;
}
