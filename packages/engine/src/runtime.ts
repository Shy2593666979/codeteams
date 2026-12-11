import { CliHistoryImporter, cliHistoryAdapters, historyFingerprint, parseCliHistory } from "./cli-history";
import { captureWorkspaceManifest } from "./workspace-snapshot";
import type { CliHistoryMessage } from "@codeteams/shared";
import { WorkingStateStore } from "./working-state";
import { ExecutionContextStore, planExecutionContext } from "./execution-context";
import type { ContextDeliveryView, ContextRecoveryMode } from "@codeteams/shared";
import { randomUUID, createHash } from "node:crypto";
import { AgentAuthSession } from "./agent-auth-session";
import { adaptAuthLaunch } from "./agent-auth-adapters";
import {
  canAutoInstallAgent,
  detectManagedInstall,
  fetchLatestAgentVersions,
  installOrUpdateManagedAgent,
  isNewerVersion,
  uninstallManagedAgent,
  type ManagedInstallInfo,
} from "./agent-installer";
import type * as acp from "@agentclientprotocol/sdk";
import {
  BUILTIN_AGENT_PRESETS,
  CoreError,
  extractTurnTokenUsage,
  extractUsageUpdateMetaUsage,
  type ActiveChatTurn,
  type AgentAuthMethodInfo,
  type AgentAuthUserInfo,
  type AgentDefinition,
  type AgentEnvSource,
  type AgentSession,
  type AgentWithStatus,
  type Artifact,
  type ChatAttachment,
  type ChatTurnState,
  type ContextHandoff,
  type Conversation,
  type ConversationSessionState,
  type CoreEvent,
  type Message,
  type NodeRun,
  type PermissionRequest,
  type Project,
  type ProjectMemory,
  type ProjectRuleFile,
  type RunCheckpoint,
  type SessionAvailableCommand,
  type SessionConfigChoice,
  type SessionConfigOptionInfo,
  type SessionContextUsage,
  type SessionModeOptionInfo,
  type SessionModelEffortOption,
  type TurnPlanEntry,
  type TurnSegment,
  type TurnToolDiff,
  type TurnToolLocation,
  type WorkflowDefinition,
  type WorkflowRecord,
  type WorkflowRun,
  type WorkspaceStatus,
} from "@codeteams/shared";
import {
  AcpAgentClient,
  canonicalizeWorkspacePath,
  assertPathInsideWorkspace,
  buildDefaultRuntimeStatus,
  buildSpawnArgv,
  cleanupBrokenNpxCacheDirs,
  clearExecutableCache,
  detectAgentInstallation,
  killProcessTree,
  launchInteractiveTerminal,
  redactSecrets,
  resolveExecutable,
  resolveSystemProxyEnv,
} from "@codeteams/acp";
import {
  agentSessionsTable,
  agentsTable,
  artifactsTable,
  conversationsTable,
  eventsTable,
  idempotencyKeysTable,
  messagesTable,
  nodeRunsTable,
  projectMemoriesTable,
  projectsTable,
  runCheckpointsTable,
  settingsTable,
  workflowRunsTable,
  workflowVersionsTable,
  workflowsTable,
  type CodeTeamsStorage,
} from "@codeteams/storage";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { ContextEngine } from "./context-engine";
import { CoreEventBus, type EventSubscriber } from "./event-bus";
import { PermissionBroker } from "./permission-broker";
import {
  assertValidWorkflow,
  collectWorkflowAgentIds,
  computeWorkflowLayers,
  resolveWorkflowEdges,
  resolveWorkflowMode,
  validateWorkflowDefinition,
} from "./workflow-validator";
import {
  isMutatingToolPermission,
  parseLeadDispatchPlan,
  parseReviewVerdict,
  stripTeamControlTags,
} from "./team-orchestrator";
import {
  TeamKernel,
  type TeamAgentExecutionInput,
  type TeamAgentExecutionResult,
} from "./team";
import { WorkspaceManager } from "./workspace-manager";

interface LiveClientEntry {
  client: AcpAgentClient;
  agentId: string;
  sessionId: string;
  providerSessionId: string;
  cwd: string;
  conversationId: string;
  configSignature: string;
  contextRecoveryMode?: ContextRecoveryMode;
}

interface WarmClientEntry {
  key: string;
  agentId: string;
  cwd: string;
  configSignature: string;
  client: AcpAgentClient;
  initResult: acp.InitializeResponse;
  lastUsedAt: number;
  idleTimer: ReturnType<typeof setTimeout>;
}

const MAX_WARM_CLIENTS = 3;
const WARM_IDLE_TTL_MS = 5 * 60 * 1000;

function computeAgentConfigSignature(
  launch: { command: string; args: string[]; version?: string | null },
  env: Record<string, string>
): string {
  const sortedEnv = Object.keys(env)
    .sort()
    .map((k) => `${k}=${env[k] ?? ""}`);
  return JSON.stringify({
    command: launch.command,
    args: launch.args,
    version: launch.version ?? null,
    env: sortedEnv,
  });
}

function finalizeOpenThought(segments: TurnSegment[]): void {
  const last = segments.at(-1);
  if (last && last.type === "thought" && last.durationMs == null) {
    last.durationMs = last.startedAt
      ? Math.max(0, Date.now() - last.startedAt)
      : 0;
  }
}

function appendThoughtSegment(segments: TurnSegment[], delta: string): void {
  if (!delta) return;
  const last = segments.at(-1);
  if (last && last.type === "thought") {
    last.text += delta;
  } else {
    segments.push({ type: "thought", text: delta, startedAt: Date.now() });
  }
}

const CODEX_CONFIG_WARNING_RE =
  /^[ \t]*Warning:\s*Codex is ignoring \d+ unrecognized configuration settings?\.[^\r\n]*(?:\r?\n[ \t]*(?:[-*]\s*)?(?:user|project|system|cli|workspace)\b[^\r\n]*is ignored\.?)*[ \t]*(?:\r?\n|$)/gim;

function stripCodexConfigWarningChunk(agentId: string, delta: string): string {
  if (!delta || !agentId.toLowerCase().includes("codex")) return delta;
  if (!delta.includes("Codex is ignoring")) return delta;
  return delta.replace(CODEX_CONFIG_WARNING_RE, "");
}

function appendTextSegment(segments: TurnSegment[], delta: string): void {
  if (!delta) return;
  finalizeOpenThought(segments);
  const last = segments.at(-1);
  if (last && last.type === "text") {
    last.text += delta;
  } else {
    segments.push({ type: "text", text: delta });
  }
}

function upsertToolSegment(
  segments: TurnSegment[],
  update: {
    toolCallId: string;
    agentId: string;
    title?: string | null;
    kind?: string | null;
    status?: string | null;
    locations?: TurnToolLocation[];
    rawInputPreview?: string | null;
    rawOutputPreview?: string | null;
    contentPreview?: string | null;
    diffs?: TurnToolDiff[];
    autoApproved?: boolean;
  }
): void {
  finalizeOpenThought(segments);
  const existing = segments.find(
    (s): s is Extract<TurnSegment, { type: "tool" }> =>
      s.type === "tool" && s.toolCallId === update.toolCallId
  );
  if (existing) {
    if (update.title) existing.title = update.title;
    if (update.kind) existing.kind = update.kind;
    if (update.status) existing.status = update.status;
    if (update.locations && update.locations.length > 0) {
      existing.locations = update.locations;
    }
    if (update.rawInputPreview) existing.rawInputPreview = update.rawInputPreview;
    if (update.rawOutputPreview) {
      existing.rawOutputPreview = update.rawOutputPreview;
    }
    if (update.contentPreview) existing.contentPreview = update.contentPreview;
    if (update.diffs && update.diffs.length > 0) {
      existing.diffs = update.diffs;
    }
    if (update.autoApproved) existing.autoApproved = true;
    return;
  }
  segments.push({
    type: "tool",
    toolCallId: update.toolCallId,
    agentId: update.agentId,
    title: update.title || "执行工具操作",
    kind: update.kind || "other",
    status: update.status || "in_progress",
    locations: update.locations ?? [],
    rawInputPreview: update.rawInputPreview ?? null,
    rawOutputPreview: update.rawOutputPreview ?? null,
    contentPreview: update.contentPreview ?? null,
    ...(update.diffs && update.diffs.length > 0 ? { diffs: update.diffs } : {}),
    autoApproved: update.autoApproved ?? false,
  });
}

function upsertPlanSegment(
  segments: TurnSegment[],
  agentId: string,
  entries: TurnPlanEntry[]
): void {
  finalizeOpenThought(segments);
  const last = segments.at(-1);
  if (last && last.type === "plan") {
    last.entries = entries;
    return;
  }
  const existing = segments.find(
    (s): s is Extract<TurnSegment, { type: "plan" }> => s.type === "plan"
  );
  if (existing) {
    existing.entries = entries;
    return;
  }
  segments.push({ type: "plan", agentId, entries });
}

function joinTextSegments(segments: TurnSegment[]): string {
  return segments
    .filter((s): s is Extract<TurnSegment, { type: "text" }> => s.type === "text")
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

interface ActiveRunControl {
  runId: string;
  cancelled: boolean;
  pauseAfterCurrent: boolean;
  permissionMode: "ask" | "full_access";
  activeClients: Map<
    string,
    { client: AcpAgentClient; providerSessionId: string | null }
  >;
  promise: Promise<void>;
}

interface ActiveChatTurnControl {
  conversationId: string;
  projectId: string;
  agentId: string;
  state: "running" | "waiting_permission";
  startedAt: string;
  cancelled: boolean;
  promise: Promise<void>;
}

function summarizeAcpValue(val: unknown, secrets: string[], maxLen = 1400): string | null {
  if (val === undefined || val === null) return null;
  let text: string;
  if (typeof val === "string") {
    text = val;
  } else {
    try {
      text = JSON.stringify(val, null, 2);
    } catch {
      text = String(val);
    }
  }
  const clean = redactSecrets(text, secrets).trim();
  if (!clean) return null;
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}\n… (truncated)` : clean;
}

const MAX_DIFF_TEXT_LEN = 48_000;
const MAX_DIFFS_PER_TOOL = 6;

function boundDiffText(text: string, secrets: string[]): string {
  const clean = redactSecrets(text, secrets);
  return clean.length > MAX_DIFF_TEXT_LEN
    ? `${clean.slice(0, MAX_DIFF_TEXT_LEN)}\n… (truncated)`
    : clean;
}

function parseApplyPatchToDiffs(patchText: string, secrets: string[]): TurnToolDiff[] {
  if (!patchText.includes("*** ")) return [];
  const diffs: TurnToolDiff[] = [];
  const lines = patchText.replace(/\r\n/g, "\n").split("\n");
  let currentPath: string | null = null;
  let isAdd = false;
  let oldLines: string[] = [];
  let newLines: string[] = [];

  const flush = () => {
    if (!currentPath) return;
    diffs.push({
      path: currentPath,
      oldText: isAdd ? null : boundDiffText(oldLines.join("\n"), secrets),
      newText: boundDiffText(newLines.join("\n"), secrets),
    });
    currentPath = null;
    isAdd = false;
    oldLines = [];
    newLines = [];
  };

  for (const line of lines) {
    if (line.startsWith("*** Update File: ")) {
      flush();
      currentPath = line.slice("*** Update File: ".length).trim();
      isAdd = false;
    } else if (line.startsWith("*** Add File: ")) {
      flush();
      currentPath = line.slice("*** Add File: ".length).trim();
      isAdd = true;
    } else if (line.startsWith("*** Delete File: ")) {
      flush();
      currentPath = line.slice("*** Delete File: ".length).trim();
      isAdd = false;
    } else if (line.startsWith("*** End Patch") || line.startsWith("*** Begin Patch")) {
      if (line.startsWith("*** End Patch")) flush();
    } else if (line.startsWith("@@")) {
      continue;
    } else if (currentPath) {
      if (line.startsWith("-")) {
        oldLines.push(line.slice(1));
      } else if (line.startsWith("+")) {
        newLines.push(line.slice(1));
      } else if (line.startsWith(" ")) {
        const ctx = line.slice(1);
        oldLines.push(ctx);
        newLines.push(ctx);
      }
    }
    if (diffs.length >= MAX_DIFFS_PER_TOOL) break;
  }
  flush();
  return diffs.slice(0, MAX_DIFFS_PER_TOOL);
}

function extractToolDiffs(
  content: unknown,
  rawInput: unknown,
  locations: TurnToolLocation[] | undefined,
  kind: string | null | undefined,
  secrets: string[]
): TurnToolDiff[] {
  const diffs: TurnToolDiff[] = [];

  // 1. Official ACP v1 ToolCallContent { type: "diff", path, oldText, newText }
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (
        obj.type === "diff" &&
        typeof obj.path === "string" &&
        typeof obj.newText === "string"
      ) {
        diffs.push({
          path: obj.path,
          oldText:
            typeof obj.oldText === "string"
              ? boundDiffText(obj.oldText, secrets)
              : null,
          newText: boundDiffText(obj.newText, secrets),
        });
        if (diffs.length >= MAX_DIFFS_PER_TOOL) return diffs;
      }
    }
  }
  if (diffs.length > 0) return diffs;

  // 2. Fallback from rawInput (single/multi edit tools, write_file, or Codex apply_patch)
  if (typeof rawInput === "string") {
    return parseApplyPatchToDiffs(rawInput, secrets);
  }
  if (!rawInput || typeof rawInput !== "object") return diffs;

  const obj = rawInput as Record<string, unknown>;
  const patchCandidate =
    typeof obj.patch === "string"
      ? obj.patch
      : typeof obj.input === "string"
        ? obj.input
        : typeof obj.diff === "string"
          ? obj.diff
          : null;
  if (patchCandidate && patchCandidate.includes("*** ")) {
    const parsed = parseApplyPatchToDiffs(patchCandidate, secrets);
    if (parsed.length > 0) return parsed;
  }

  const filePath =
    (typeof obj.path === "string" && obj.path) ||
    (typeof obj.file_path === "string" && obj.file_path) ||
    (typeof obj.filePath === "string" && obj.filePath) ||
    (typeof obj.TargetFile === "string" && obj.TargetFile) ||
    locations?.[0]?.path ||
    "";

  if (!filePath) return diffs;

  // Multi-chunk edits array (e.g. edits / ReplacementChunks)
  const chunks = Array.isArray(obj.edits)
    ? obj.edits
    : Array.isArray(obj.ReplacementChunks)
      ? obj.ReplacementChunks
      : null;
  if (chunks && chunks.length > 0) {
    const oldParts: string[] = [];
    const newParts: string[] = [];
    for (const chunk of chunks) {
      if (!chunk || typeof chunk !== "object") continue;
      const c = chunk as Record<string, unknown>;
      const o =
        typeof c.old_string === "string"
          ? c.old_string
          : typeof c.oldText === "string"
            ? c.oldText
            : typeof c.TargetContent === "string"
              ? c.TargetContent
              : "";
      const n =
        typeof c.new_string === "string"
          ? c.new_string
          : typeof c.newText === "string"
            ? c.newText
            : typeof c.ReplacementContent === "string"
              ? c.ReplacementContent
              : null;
      if (n !== null) {
        oldParts.push(o);
        newParts.push(n);
      }
    }
    if (newParts.length > 0) {
      diffs.push({
        path: filePath,
        oldText: boundDiffText(oldParts.join("\n"), secrets),
        newText: boundDiffText(newParts.join("\n"), secrets),
      });
      return diffs;
    }
  }

  // Single replacement edit
  const oldStr =
    typeof obj.oldText === "string"
      ? obj.oldText
      : typeof obj.old_string === "string"
        ? obj.old_string
        : typeof obj.old_str === "string"
          ? obj.old_str
          : typeof obj.Target === "string"
            ? obj.Target
            : undefined;
  const newStr =
    typeof obj.newText === "string"
      ? obj.newText
      : typeof obj.new_string === "string"
        ? obj.new_string
        : typeof obj.new_str === "string"
          ? obj.new_str
          : typeof obj.Replacement === "string"
            ? obj.Replacement
            : undefined;

  if (newStr !== undefined) {
    diffs.push({
      path: filePath,
      oldText: oldStr !== undefined ? boundDiffText(oldStr, secrets) : null,
      newText: boundDiffText(newStr, secrets),
    });
    return diffs;
  }

  // Full file write
  const isEditLike =
    kind === "edit" || kind === "write" || typeof obj.CodeContent === "string";
  const writtenContent =
    typeof obj.content === "string"
      ? obj.content
      : typeof obj.CodeContent === "string"
        ? obj.CodeContent
        : undefined;
  if (isEditLike && writtenContent !== undefined) {
    diffs.push({
      path: filePath,
      oldText: null,
      newText: boundDiffText(writtenContent, secrets),
    });
  }

  return diffs;
}

function extractToolContentPreview(
  content: unknown,
  secrets: string[],
  maxLen = 1200
): string | null {
  if (!Array.isArray(content) || content.length === 0) return null;
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (
      obj.type === "content" &&
      obj.content &&
      typeof obj.content === "object" &&
      (obj.content as Record<string, unknown>).type === "text" &&
      typeof (obj.content as Record<string, unknown>).text === "string"
    ) {
      parts.push((obj.content as Record<string, unknown>).text as string);
    }
  }
  const joined = redactSecrets(parts.join("\n"), secrets).trim();
  if (!joined) return null;
  return joined.length > maxLen ? `${joined.slice(0, maxLen)}\n…` : joined;
}

function isAcpFullAccessModeValue(modeIdOrValue: string): boolean {
  return /bypass|yolo|full.?access|fullaccess|danger|unrestricted|allow.?all/i.test(
    modeIdOrValue
  );
}

async function applyAcpPermissionModeIfAdvertised(
  client: AcpAgentClient,
  sessionId: string,
  sessionResp: unknown,
  permissionMode: "ask" | "full_access"
): Promise<{ appliedModeId?: string; updatedConfigOptions?: SessionConfigOptionInfo[] }> {
  if (permissionMode !== "full_access") return {};
  const rec = sessionResp as {
    modes?: {
      availableModes?: Array<{ id: string; name?: string }>;
      currentModeId?: string;
    };
    configOptions?: unknown;
  } | null;

  // Prefer ACP v1 `configOptions` with category === "mode" / id === "mode"
  const parsedOpts = parseAcpConfigOptions(rec?.configOptions);
  const modeOpt = parsedOpts.find(
    (o) => (o.category === "mode" || o.id === "mode") && o.type === "select"
  );
  if (modeOpt?.options?.length) {
    // Prefer fullAccess / agent-full-access over bypassPermissions when both exist
    const fullTarget =
      modeOpt.options.find((c) =>
        /full.?access|fullaccess|yolo|unrestricted/i.test(`${c.value} ${c.name}`)
      ) ??
      modeOpt.options.find((c) =>
        isAcpFullAccessModeValue(`${c.value} ${c.name}`)
      );
    if (fullTarget && fullTarget.value !== modeOpt.currentValue) {
      try {
        const res = await client.setConfigOption(sessionId, modeOpt.id, fullTarget.value);
        const refreshed = parseAcpConfigOptions(
          (res as { configOptions?: unknown } | undefined)?.configOptions
        );
        return {
          appliedModeId: fullTarget.value,
          updatedConfigOptions:
            refreshed.length > 0
              ? refreshed
              : parsedOpts.map((o) =>
                  o.id === modeOpt.id ? { ...o, currentValue: fullTarget.value } : o
                ),
        };
      } catch {
        // Fall through to legacy setSessionMode
      }
    } else if (fullTarget) {
      return { appliedModeId: fullTarget.value };
    }
  }

  const modes = rec?.modes;
  if (!modes?.availableModes?.length) return {};
  const target =
    modes.availableModes.find((m) =>
      /full.?access|fullaccess|yolo|unrestricted/i.test(`${m.id} ${m.name ?? ""}`)
    ) ??
    modes.availableModes.find((m) =>
      isAcpFullAccessModeValue(`${m.id} ${m.name ?? ""}`)
    );
  if (target && target.id !== modes.currentModeId) {
    try {
      await client.setSessionMode(sessionId, target.id);
      return { appliedModeId: target.id };
    } catch {
      // Fallback: PermissionBroker autoApprove still handles all permission requests
    }
  }
  return {};
}

interface StoredAgentAuthMeta {
  authMethods?: AgentAuthMethodInfo[];
  supportsLogout?: boolean;
  authUser?: AgentAuthUserInfo | null;
  protocolVersion?: number | null;
}

const PRESET_BY_ID = new Map(BUILTIN_AGENT_PRESETS.map((p) => [p.id, p]));

function parseAcpAuthMethods(init: acp.InitializeResponse): AgentAuthMethodInfo[] {
  const rawList = (init as { authMethods?: unknown }).authMethods;
  if (!Array.isArray(rawList)) return [];
  const methods: AgentAuthMethodInfo[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : id;
    if (!id) continue;
    const description =
      typeof rec.description === "string" ? rec.description : null;
    const meta =
      rec._meta && typeof rec._meta === "object"
        ? (rec._meta as Record<string, unknown>)
        : null;
    const legacyTerm =
      meta && meta["terminal-auth"] && typeof meta["terminal-auth"] === "object"
        ? (meta["terminal-auth"] as Record<string, unknown>)
        : null;
    const metaTerm = meta?.type === "terminal" ? meta : null;

    if (rec.type === "terminal" || legacyTerm || metaTerm) {
      // Prefer `_meta["terminal-auth"].args` when it holds clean CLI subcommands (e.g. kimi-code's
      // `["login"]` vs broken top-level `["--login"]`), unless it starts with a script file path
      // (like claude-agent-acp's `[".../dist/index.js", "--cli", ...]`), in which case `rec.args` is cleaner.
      const legacyArgs = Array.isArray(legacyTerm?.args)
        ? legacyTerm.args.filter((a): a is string => typeof a === "string")
        : [];
      const legacyHasCleanSubcommand =
        legacyArgs.length > 0 && !/[\\/]/.test(legacyArgs[0]!);
      const rawArgs = legacyHasCleanSubcommand
        ? legacyArgs
        : Array.isArray(rec.args)
          ? rec.args
          : legacyArgs.length > 0
            ? legacyArgs
            : Array.isArray(metaTerm?.args)
              ? metaTerm.args
              : [];
      const args = rawArgs.filter((a): a is string => typeof a === "string");
      const rawEnv =
        rec.env && typeof rec.env === "object"
          ? (rec.env as Record<string, unknown>)
          : legacyTerm?.env && typeof legacyTerm.env === "object"
            ? (legacyTerm.env as Record<string, unknown>)
            : metaTerm?.env && typeof metaTerm.env === "object"
              ? (metaTerm.env as Record<string, unknown>)
              : undefined;
      const env: Record<string, string> | undefined = rawEnv
        ? Object.fromEntries(
            Object.entries(rawEnv).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string"
            )
          )
        : undefined;
      methods.push({
        id,
        name:
          (typeof legacyTerm?.label === "string" && legacyTerm.label.trim()) ||
          name,
        description,
        type: "terminal",
        ...(args.length > 0 ? { args } : {}),
        ...(env && Object.keys(env).length > 0 ? { env } : {}),
      });
    } else {
      methods.push({
        id,
        name,
        description,
        type: "agent",
      });
    }
  }
  return methods;
}

function extractAcpAuthUser(response: unknown): AgentAuthUserInfo | null {
  if (!response || typeof response !== "object") return null;
  const meta = (response as { _meta?: unknown })._meta;
  if (!meta || typeof meta !== "object") return null;
  const metaRec = meta as Record<string, unknown>;
  const candidate =
    metaRec["codebuddy.ai/userinfo"] ??
    metaRec.userinfo ??
    metaRec.user ??
    metaRec.account;
  if (!candidate || typeof candidate !== "object") return null;
  const u = candidate as Record<string, unknown>;
  const info: AgentAuthUserInfo = {
    ...(typeof u.userId === "string" && u.userId.trim() ? { userId: u.userId.trim() } : {}),
    ...(typeof u.userName === "string" && u.userName.trim() ? { userName: u.userName.trim() } : {}),
    ...(typeof u.userNickname === "string" && u.userNickname.trim()
      ? { userNickname: u.userNickname.trim() }
      : {}),
    ...(typeof u.email === "string" && u.email.trim() ? { email: u.email.trim() } : {}),
  };
  return Object.keys(info).length > 0 ? info : null;
}

interface StoredAgentSessionDefaults {
  configOptions: SessionConfigOptionInfo[];
  modes: ConversationSessionState["modes"];
  modelContextSizes?: Record<string, number>;
  availableCommands?: SessionAvailableCommand[];
}

function parseAcpAvailableCommands(raw: unknown): SessionAvailableCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionAvailableCommand[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim().replace(/^\/+/, "") : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const description =
      typeof rec.description === "string" ? rec.description.trim() : "";
    const input =
      rec.input && typeof rec.input === "object"
        ? (rec.input as Record<string, unknown>)
        : null;
    const inputHint =
      typeof input?.hint === "string" && input.hint.trim()
        ? input.hint.trim()
        : null;
    out.push({
      name,
      description,
      ...(inputHint ? { inputHint } : {}),
    });
  }
  return out;
}

function extractModelContextSizes(rawModels: unknown): Record<string, number> {
  if (!rawModels || typeof rawModels !== "object") return {};
  const available = (rawModels as { availableModels?: unknown }).availableModels;
  if (!Array.isArray(available)) return {};
  const sizes: Record<string, number> = {};
  for (const item of available) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const modelId = typeof rec.modelId === "string" ? rec.modelId.trim() : "";
    const meta =
      rec._meta && typeof rec._meta === "object"
        ? (rec._meta as Record<string, unknown>)
        : null;
    const maxInput =
      typeof meta?.maxInputTokens === "number" && meta.maxInputTokens > 0
        ? meta.maxInputTokens
        : typeof meta?.contextWindow === "number" && meta.contextWindow > 0
          ? meta.contextWindow
          : null;
    if (modelId && maxInput) {
      sizes[modelId] = maxInput;
    }
  }
  return sizes;
}

function extractModelEffortOptions(
  rawModels: unknown
): Record<string, SessionModelEffortOption[]> {
  if (!rawModels || typeof rawModels !== "object") return {};
  const available = (rawModels as { availableModels?: unknown }).availableModels;
  if (!Array.isArray(available)) return {};
  const out: Record<string, SessionModelEffortOption[]> = {};
  for (const item of available) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const modelId = typeof rec.modelId === "string" ? rec.modelId.trim() : "";
    if (!modelId) continue;
    const meta =
      rec._meta && typeof rec._meta === "object"
        ? (rec._meta as Record<string, unknown>)
        : null;
    if (!Array.isArray(meta?.effortOptions)) continue;
    const parsed: SessionModelEffortOption[] = [];
    for (const opt of meta.effortOptions) {
      if (!opt || typeof opt !== "object") continue;
      const o = opt as Record<string, unknown>;
      const value = typeof o.value === "string" ? o.value.trim() : "";
      if (!value) continue;
      parsed.push({
        value,
        name:
          typeof o.name === "string" && o.name.trim() ? o.name.trim() : value,
        ...(typeof o.description === "string"
          ? { description: o.description }
          : {}),
      });
    }
    if (parsed.length > 0) {
      out[modelId] = parsed;
    }
  }
  return out;
}

function unpackStoredCapabilities(raw: string | null): {
  capabilities: Record<string, unknown> | null;
  authMeta: StoredAgentAuthMeta;
  sessionDefaults: StoredAgentSessionDefaults | null;
} {
  if (!raw) return { capabilities: null, authMeta: {}, sessionDefaults: null };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return { capabilities: null, authMeta: {}, sessionDefaults: null };
    }
    const authMeta =
      parsed.__codeteamsAuth && typeof parsed.__codeteamsAuth === "object"
        ? (parsed.__codeteamsAuth as StoredAgentAuthMeta)
        : {};
    const rawDefaults = parsed.__codeteamsSessionDefaults;
    const sessionDefaults: StoredAgentSessionDefaults | null =
      rawDefaults && typeof rawDefaults === "object"
        ? (() => {
            const d = rawDefaults as Record<string, unknown>;
            const configOptions = Array.isArray(d.configOptions)
              ? (d.configOptions as SessionConfigOptionInfo[])
              : [];
            const modes =
              d.modes && typeof d.modes === "object"
                ? (d.modes as ConversationSessionState["modes"])
                : null;
            const modelContextSizes =
              d.modelContextSizes && typeof d.modelContextSizes === "object"
                ? (d.modelContextSizes as Record<string, number>)
                : undefined;
            const availableCommands = Array.isArray(d.availableCommands)
              ? parseAcpAvailableCommands(d.availableCommands)
              : undefined;
            if (
              configOptions.length === 0 &&
              !modes &&
              (!availableCommands || availableCommands.length === 0)
            ) {
              return null;
            }
            return {
              configOptions,
              modes,
              ...(modelContextSizes && Object.keys(modelContextSizes).length > 0
                ? { modelContextSizes }
                : {}),
              ...(availableCommands && availableCommands.length > 0
                ? { availableCommands }
                : {}),
            };
          })()
        : null;
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k !== "__codeteamsAuth" && k !== "__codeteamsSessionDefaults") {
        rest[k] = v;
      }
    }
    return {
      capabilities: Object.keys(rest).length > 0 ? rest : null,
      authMeta,
      sessionDefaults,
    };
  } catch {
    return { capabilities: null, authMeta: {}, sessionDefaults: null };
  }
}

function packStoredCapabilities(
  caps: Record<string, unknown> | null,
  authMeta: StoredAgentAuthMeta,
  sessionDefaults?: StoredAgentSessionDefaults | null
): string {
  return JSON.stringify({
    ...(caps ?? {}),
    __codeteamsAuth: authMeta,
    ...(sessionDefaults ? { __codeteamsSessionDefaults: sessionDefaults } : {}),
  });
}

function detectSupportsLogout(caps: Record<string, unknown> | null): boolean {
  if (!caps) return false;
  const auth = caps.auth;
  if (auth && typeof auth === "object" && "logout" in auth) {
    return Boolean((auth as Record<string, unknown>).logout);
  }
  return false;
}

function parseAcpConfigOptions(raw: unknown): SessionConfigOptionInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionConfigOptionInfo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : "";
    const name = typeof rec.name === "string" ? rec.name : id;
    if (!id) continue;
    const description =
      typeof rec.description === "string" ? rec.description : null;
    const category = typeof rec.category === "string" ? rec.category : null;

    if (rec.type === "boolean") {
      out.push({
        id,
        name,
        description,
        category,
        type: "boolean",
        currentValue: Boolean(rec.currentValue),
      });
      continue;
    }

    const choices: SessionConfigChoice[] = [];
    if (Array.isArray(rec.options)) {
      for (const opt of rec.options) {
        if (!opt || typeof opt !== "object") continue;
        const o = opt as Record<string, unknown>;
        if (Array.isArray(o.options)) {
          const groupName = typeof o.name === "string" ? o.name : undefined;
          for (const sub of o.options) {
            if (!sub || typeof sub !== "object") continue;
            const s = sub as Record<string, unknown>;
            if (typeof s.value === "string") {
              choices.push({
                value: s.value,
                name: typeof s.name === "string" ? s.name : s.value,
                description:
                  typeof s.description === "string" ? s.description : null,
                ...(groupName ? { groupName } : {}),
              });
            }
          }
        } else if (typeof o.value === "string") {
          choices.push({
            value: o.value,
            name: typeof o.name === "string" ? o.name : o.value,
            description:
              typeof o.description === "string" ? o.description : null,
          });
        }
      }
    }

    out.push({
      id,
      name,
      description,
      category,
      type: "select",
      currentValue:
        typeof rec.currentValue === "string"
          ? rec.currentValue
          : choices[0]?.value ?? "",
      options: choices,
    });
  }
  return out;
}

function parseAcpModes(
  raw: unknown
): { currentModeId: string; availableModes: SessionModeOptionInfo[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const currentModeId =
    typeof rec.currentModeId === "string" ? rec.currentModeId : "";
  const availableModes: SessionModeOptionInfo[] = [];
  if (Array.isArray(rec.availableModes)) {
    for (const item of rec.availableModes) {
      if (!item || typeof item !== "object") continue;
      const m = item as Record<string, unknown>;
      if (typeof m.id !== "string" || !m.id) continue;
      availableModes.push({
        id: m.id,
        name: typeof m.name === "string" ? m.name : m.id,
        description: typeof m.description === "string" ? m.description : null,
      });
    }
  }
  if (!currentModeId && availableModes.length === 0) return null;
  return {
    currentModeId: currentModeId || availableModes[0]?.id || "",
    availableModes,
  };
}

function buildPromptContentBlocks(
  promptText: string,
  attachments?: ChatAttachment[],
  workspaceRoot?: string
): acp.ContentBlock[] {
  const blocks: acp.ContentBlock[] = [];
  const textParts: string[] = [];
  if (promptText.trim()) {
    textParts.push(promptText);
  }

  for (const att of attachments ?? []) {
    if (att.kind === "image" && att.data) {
      blocks.push({
        type: "image",
        data: att.data,
        mimeType: att.mimeType || "image/png",
      });
    } else if (att.kind === "workspace_ref" && att.path) {
      let resolvedPath = att.path;
      if (workspaceRoot) {
        try {
          resolvedPath = assertPathInsideWorkspace(workspaceRoot, att.path);
        } catch {
          // Skip invalid or escaped workspace paths
          continue;
        }
      }
      const uri = `file:///${resolvedPath.replace(/\\/g, "/").replace(/^\/+/, "")}`;
      blocks.push({
        type: "resource_link",
        uri,
        name: att.path.replace(/\\/g, "/"),
        title: att.name,
        ...(att.mimeType ? { mimeType: att.mimeType } : {}),
        ...(att.size > 0 ? { size: att.size } : {}),
      });
    } else if (att.kind === "text") {
      const uri = att.path
        ? `file:///${att.path.replace(/\\/g, "/").replace(/^\/+/, "")}`
        : `attachment://${encodeURIComponent(att.name)}`;
      blocks.push({
        type: "resource",
        resource: {
          uri,
          mimeType: att.mimeType || "text/plain",
          text: att.data,
        },
      });
    } else {
      textParts.push(
        `[已附加文件: ${att.name} (${att.mimeType}, ${Math.round(att.size / 1024)} KB)]`
      );
    }
  }

  const finalText = textParts.join("\n\n").trim();
  if (finalText) {
    blocks.unshift({ type: "text", text: finalText });
  } else if (blocks.length === 0) {
    blocks.push({ type: "text", text: "请查看附带的文件或图片。" });
  }
  return blocks;
}

function createTurnOutputTimer() {
  const startedAt = Date.now();
  let activeMs = 0;
  let segStart: number | null = null;
  let segLast: number | null = null;
  return {
    markOutputChunk(now = Date.now()) {
      if (segStart === null) segStart = now;
      segLast = now;
    },
    pauseSegment() {
      if (segStart !== null && segLast !== null) {
        activeMs += Math.max(0, segLast - segStart);
      }
      segStart = null;
      segLast = null;
    },
    finish(now = Date.now()): { elapsedMs: number; durationMs: number } {
      this.pauseSegment();
      const durationMs = Math.max(100, now - startedAt);
      const elapsedMs = activeMs >= 150 ? activeMs : Math.max(200, durationMs);
      return { elapsedMs, durationMs };
    },
  };
}

export interface RuntimeOptions {
  /**
   * Optional fault injection hook for testing crash/interruption durability.
   */
  onBeforeNodeCommit?: (stepId: string, nodeRunId: string) => void | Promise<void>;
}

export class CodeTeamsRuntime {
  readonly storage: CodeTeamsStorage;
  readonly eventBus: CoreEventBus;
  readonly workspace: WorkspaceManager;
  readonly permissions: PermissionBroker;
  readonly contextEngine: ContextEngine;
  readonly team: TeamKernel;

  private readonly secretStore = new Map<string, string>(); // "agentId:ENV_KEY" -> persisted locally in SQLite settingsTable ("agent_env_store")
  private readonly liveChatClients = new Map<string, LiveClientEntry>(); // conversationId -> live single-agent client
  private readonly conversationSessionStates = new Map<
    string,
    ConversationSessionState
  >();
  private readonly agentDefaultSessionStates = new Map<
    string,
    Pick<
      ConversationSessionState,
      "configOptions" | "modes" | "availableCommands"
    >
  >();
  private readonly agentModelContextSizes = new Map<
    string,
    Record<string, number>
  >();
  private readonly agentModelEffortOptions = new Map<
    string,
    Record<string, SessionModelEffortOption[]>
  >();
  private readonly lastPersistedSessionDefaultsJson = new Map<string, string>();
  private readonly pendingSessionOptions = new Map<
    string,
    Map<string, string | boolean>
  >();
  private readonly pendingSessionModes = new Map<string, string>();
  private readonly prepareSessionInFlight = new Map<
    string,
    Promise<ConversationSessionState | null>
  >();
  private readonly probeAuthInFlight = new Map<
    string,
    Promise<AgentWithStatus | null>
  >();
  private readonly probedAuthThisSession = new Set<string>();
  private readonly sessionDefaultsProbeInFlight = new Map<
    string,
    Promise<ConversationSessionState | null>
  >();
  private readonly probedSessionCommandsThisSession = new Set<string>();
  private readonly activeBrowserAuthProcs = new Map<string, AgentAuthSession>();
  private backgroundProbeRunning = false;
  private backgroundSessionWarmupRunning = false;
  private readonly latestAgentVersions = new Map<string, string>();
  private latestVersionsCheckedAt = 0;
  private readonly installAgentInFlight = new Map<
    string,
    Promise<{ ok: true; agent: AgentWithStatus; version: string | null }>
  >();
  private checkUpdatesInFlight: Promise<{
    checkedAt: string;
    versions: Record<string, string>;
    agents: AgentWithStatus[];
  }> | null = null;
  private readonly warmPool = new Map<string, WarmClientEntry>(); // execution scope + agent + cwd -> idle warm ACP client
  private readonly conversationPermissionModes = new Map<string, "ask" | "full_access">();
  private readonly manuallyRenamedConversations = new Set<string>();
  private readonly busyConversations = new Set<string>();
  private readonly activeChatTurns = new Map<string, ActiveChatTurnControl>();
  private readonly activeRuns = new Map<string, ActiveRunControl>();
  private readonly projectGitCache = new Map<
    string,
    {
      ts: number;
      gitBranch: string | null;
      isGitRepo: boolean;
      hasUncommittedChanges: boolean;
    }
  >();
  private readonly projectGitInFlight = new Set<string>();
  private readonly runtimeAgentStates = new Map<
    string,
    {
      connectionState: "disconnected" | "connecting" | "connected" | "error";
      protocolVersion: number | null;
      capabilities: Record<string, unknown> | null;
      authMethods?: AgentAuthMethodInfo[];
      supportsLogout?: boolean;
      authUser?: AgentAuthUserInfo | null;
      authRequired?: boolean;
      lastError: string | null;
    }
  >();
  private shuttingDown = false;
  private readonly cliHistoryImporter: CliHistoryImporter;
  private readonly options: RuntimeOptions;

  constructor(storage: CodeTeamsStorage, options: RuntimeOptions = {}) {
    this.storage = storage;
    this.cliHistoryImporter = new CliHistoryImporter(storage);
    this.options = options;
    this.eventBus = new CoreEventBus(storage);
    this.workspace = new WorkspaceManager();
    this.permissions = new PermissionBroker(storage, this.eventBus);
    this.contextEngine = new ContextEngine(storage);
    this.team = new TeamKernel(storage, this.eventBus, this.workspace, {
      execute: (input) => this.executeTeamAgentAttempt(input),
      listAgents: () => this.listAgents(),
      getProjectPath: (projectId) => this.getProject(projectId).canonicalPath,
      getWorkflow: (workflowId) => {
        try {
          return this.getWorkflow(workflowId);
        } catch {
          return null;
        }
      },
      listWorkflows: () => this.listWorkflows(),
      appendConversationNotice: (notice) => {
        const msg = this.appendMessage({
          conversationId: notice.conversationId,
          // Team attempts use `tatt-*` ids from `team_attempts`, not `node_runs`;
          // `messages.node_run_id` has an FK to `node_runs(id)`, so keep it null here
          // while still emitting `notice.nodeRunId` on the eventBus to close the live stream.
          nodeRunId: null,
          agentId: notice.agentId ?? null,
          role: notice.role,
          kind: notice.metadata?.teamDelivery ? "final_summary" : "text",
          content: notice.content,
          metadata: notice.metadata ?? null,
        });
        if (notice.role === "user") new WorkingStateStore(this.storage).captureExplicitMessage(notice.conversationId, msg.id, notice.content);
        const projectId =
          notice.projectId ??
          (() => {
            try {
              return this.getConversationSummary(notice.conversationId).projectId;
            } catch {
              return undefined;
            }
          })();
        this.eventBus.emit({
          projectId: projectId ?? "",
          conversationId: notice.conversationId,
          runId: notice.runId,
          nodeRunId: notice.nodeRunId,
          type: "message.completed",
          payload: msg as unknown as Record<string, unknown>,
        });
      },
    });

    this.seedBuiltinAgents();
    this.hydratePersistedAgentDefaults();
    this.hydratePersistedAgentEnv();
    this.hydratePersistedLatestVersions();
    new ExecutionContextStore(this.storage).reconcile();
    this.reconcileOnStartup();
    this.team.recoverInterruptedRuns();
  }

  /**
   * Adapter connecting TeamKernel to CodeTeamsRuntime's existing ACP client pool & permission guards.
   */
  private async executeTeamAgentAttempt(
    input: TeamAgentExecutionInput
  ): Promise<TeamAgentExecutionResult> {
    const agent = this.getAgent(input.agentId);
    const { env, secrets } = this.resolveAgentEnv(agent);
    const chunks: string[] = [];
    const segments: TurnSegment[] = [];
    let disconnected = false;
    let disconnectReason = "";
    let client: AcpAgentClient | null = null;
    let providerSessionId: string | null = null;
    let completedOk = false;
    let packetId: string | null = null;
    let executionSessionId: string | null = null;
    const contextStore = new ExecutionContextStore(this.storage);
    let lastUsageUpdateMeta: Record<string, unknown> | null = null;
    let outputTimer: ReturnType<typeof createTurnOutputTimer> | null = null;

    const onAbort = () => {
      if (client && providerSessionId) {
        void client.cancel(providerSessionId).catch(() => {});
      }
    };
    input.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const acquired = await this.acquireOrConnectClient({
        agent,
        cwd: input.cwd,
        scope: `team:${input.runId}:${input.memberId}:${input.role ?? "member"}`,
        env,
        secrets,
        callbacks: {
          onSessionUpdate: (notification) => {
            const update = notification.update;
            if (update.sessionUpdate === "usage_update") {
              const rawMeta = (update as { _meta?: unknown })._meta;
              if (rawMeta && typeof rawMeta === "object") {
                lastUsageUpdateMeta = rawMeta as Record<string, unknown>;
              }
              if (!input.silentStream) {
                const metaTurnUsage = extractUsageUpdateMetaUsage(rawMeta);
                const curState = this.conversationSessionStates.get(
                  input.conversationId
                );
                const prevUsage = curState?.usage;
                const resolvedSize =
                  typeof update.size === "number" && update.size > 0
                    ? update.size
                    : prevUsage?.size ??
                      this.resolveModelContextSize(agent.id, curState) ??
                      null;
                this.recordConversationSessionState({
                  conversationId: input.conversationId,
                  projectId: input.projectId,
                  agentId: agent.id,
                  usage: {
                    ...prevUsage,
                    used: update.used,
                    size: resolvedSize,
                    ...(metaTurnUsage
                      ? {
                          inputTokens: metaTurnUsage.inputTokens,
                          outputTokens: metaTurnUsage.outputTokens,
                          ...(metaTurnUsage.cachedReadTokens !== undefined
                            ? { cachedReadTokens: metaTurnUsage.cachedReadTokens }
                            : {}),
                          ...(metaTurnUsage.thoughtTokens !== undefined
                            ? { thoughtTokens: metaTurnUsage.thoughtTokens }
                            : {}),
                        }
                      : {}),
                    ...(update.cost
                      ? {
                          costAmount: update.cost.amount,
                          costCurrency: update.cost.currency,
                        }
                      : {}),
                    updatedAt: new Date().toISOString(),
                  },
                });
              }
              return;
            }
            if (
              update.sessionUpdate === "agent_message_chunk" &&
              update.content?.type === "text" &&
              typeof update.content.text === "string"
            ) {
              if (update.content.text.length > 0) {
                outputTimer?.markOutputChunk();
              }
              const delta = stripCodexConfigWarningChunk(
                agent.id,
                redactSecrets(update.content.text, secrets)
              );
              if (!delta) return;
              chunks.push(delta);
              if (input.silentStream) return;
              appendTextSegment(segments, delta);
              this.eventBus.emit({
                projectId: input.projectId,
                conversationId: input.conversationId,
                runId: input.runId,
                nodeRunId: input.attemptId,
                type: "message.delta",
                payload: {
                  agentId: agent.id,
                  teamTaskId: input.taskId,
                  teamAttemptId: input.attemptId,
                  text: delta,
                },
              });
            } else if (input.silentStream) {
              return;
            } else if (
              update.sessionUpdate === "agent_thought_chunk" &&
              update.content?.type === "text" &&
              typeof update.content.text === "string"
            ) {
              if (update.content.text.length > 0) {
                outputTimer?.markOutputChunk();
              }
              const delta = redactSecrets(update.content.text, secrets);
              appendThoughtSegment(segments, delta);
              this.eventBus.emit({
                projectId: input.projectId,
                conversationId: input.conversationId,
                runId: input.runId,
                nodeRunId: input.attemptId,
                type: "thought.delta",
                payload: {
                  agentId: agent.id,
                  teamTaskId: input.taskId,
                  teamAttemptId: input.attemptId,
                  text: delta,
                },
              });
            } else if (update.sessionUpdate === "tool_call") {
              outputTimer?.pauseSegment();
              const locations = (update.locations ?? []).map((loc) => ({
                path: loc.path,
                line: loc.line ?? null,
              }));
              const rawInputPreview = summarizeAcpValue(update.rawInput, secrets);
              const diffs = extractToolDiffs(
                update.content,
                update.rawInput,
                locations,
                update.kind ?? null,
                secrets
              );
              upsertToolSegment(segments, {
                toolCallId: update.toolCallId,
                agentId: agent.id,
                title: update.title,
                kind: update.kind ?? null,
                status: update.status ?? "in_progress",
                locations,
                rawInputPreview,
                diffs,
              });
              this.eventBus.emit({
                projectId: input.projectId,
                conversationId: input.conversationId,
                runId: input.runId,
                nodeRunId: input.attemptId,
                type: "tool.started",
                payload: {
                  agentId: agent.id,
                  toolCallId: update.toolCallId,
                  title: update.title,
                  kind: update.kind ?? null,
                  status: update.status ?? "in_progress",
                  locations,
                  rawInputPreview,
                  ...(diffs.length > 0 ? { diffs } : {}),
                },
              });
            } else if (update.sessionUpdate === "tool_call_update") {
              const locations = update.locations
                ? update.locations.map((loc) => ({
                    path: loc.path,
                    line: loc.line ?? null,
                  }))
                : undefined;
              const rawInputPreview = summarizeAcpValue(update.rawInput, secrets);
              const rawOutputPreview = summarizeAcpValue(update.rawOutput, secrets);
              const contentPreview = extractToolContentPreview(
                update.content,
                secrets
              );
              const diffs = extractToolDiffs(
                update.content,
                update.rawInput,
                locations,
                update.kind ?? null,
                secrets
              );
              upsertToolSegment(segments, {
                toolCallId: update.toolCallId,
                agentId: agent.id,
                title: update.title ?? undefined,
                kind: update.kind ?? undefined,
                status: update.status ?? undefined,
                locations,
                rawInputPreview,
                rawOutputPreview,
                contentPreview,
                diffs,
              });
              const isDone =
                update.status === "completed" ||
                update.status === "failed";
              this.eventBus.emit({
                projectId: input.projectId,
                conversationId: input.conversationId,
                runId: input.runId,
                nodeRunId: input.attemptId,
                type: isDone ? "tool.completed" : "tool.updated",
                payload: {
                  agentId: agent.id,
                  toolCallId: update.toolCallId,
                  title: update.title ?? null,
                  kind: update.kind ?? null,
                  status: update.status ?? (isDone ? "completed" : "in_progress"),
                  ...(locations ? { locations } : {}),
                  ...(rawInputPreview ? { rawInputPreview } : {}),
                  ...(rawOutputPreview ? { rawOutputPreview } : {}),
                  ...(contentPreview ? { contentPreview } : {}),
                  ...(diffs.length > 0 ? { diffs } : {}),
                },
              });
            }
          },
          onPermissionRequest: async (acpRequest) => {
            if (
              input.permission === "readonly" &&
              isMutatingToolPermission(
                acpRequest.toolCall?.kind,
                acpRequest.toolCall?.title
              )
            ) {
              const rejectOpt = acpRequest.options.find(
                (o) => o.kind === "reject_once" || o.kind === "reject_always"
              );
              return rejectOpt
                ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
                : { outcome: { outcome: "cancelled" } };
            }
            const allowOpt = acpRequest.options.find(
              (o) => o.kind === "allow_once" || o.kind === "allow_always"
            );
            return allowOpt
              ? { outcome: { outcome: "selected", optionId: allowOpt.optionId } }
              : { outcome: { outcome: "cancelled" } };
          },
          onDisconnect: ({ exitCode, reason }) => {
            disconnected = true;
            disconnectReason = `${reason} (exit=${exitCode})`;
          },
        },
      });
      client = acquired.client;
      client.setReadOnly(input.permission === "readonly");
      const session = await client.newSession(input.cwd);
      providerSessionId = session.sessionId;
      const sessionId = randomUUID();
      executionSessionId = sessionId;
      const participantId = `team:${input.runId}:${input.memberId}:${input.role ?? "member"}`;
      const generation = (this.storage.sqlite.query<{ generation: number }, [string]>("SELECT MAX(generation) AS generation FROM agent_sessions WHERE participant_id=?").get(participantId)?.generation ?? 0) + 1;
      const now = new Date().toISOString();
      this.storage.db.insert(agentSessionsTable).values({ id: sessionId, conversationId: input.conversationId, nodeRunId: null,
        agentId: agent.id, providerSessionId, cwd: input.cwd, generation, executionKind: "team", participantId,
        configDigest: createHash("sha256").update(JSON.stringify({ launch: acquired.configSignature, role: input.role, permission: input.permission })).digest("hex"),
        recoveryMode: "new", state: "active", runtimeVersion: acquired.init.agentInfo?.version ?? null,
        canLoadSession: client.supportsLoadSession ? 1 : 0, createdAt: now, updatedAt: now }).run();
      const frozenState = new WorkingStateStore(this.storage).get(input.conversationId, input.workingStateVersion ?? 0);
      const ws = this.workspace.getStatus(input.projectId, input.cwd);
      const planned = planExecutionContext({ conversationId: input.conversationId, sessionId, generation, participantId,
        agentId: agent.id, requestId: "", requestRef: `task:${input.runId}:${input.taskId}:${input.attemptId}`,
        request: input.promptText, recoveryMode: "new", workingState: frozenState,
        messages: this.listMessages(input.conversationId), covered: new Set(), contextMessageSeq: input.contextMessageSeq ?? 0,
        workspace: JSON.stringify({ canonicalPath: ws.canonicalPath, branch: ws.branch, head: ws.head, changedFiles: ws.changedFiles }), knownSecrets: secrets });
      contextStore.prepare(planned.packet, null, agent.id);
      packetId = planned.packet.id;
      if (input.permission === "write") {
        await applyAcpPermissionModeIfAdvertised(
          client,
          providerSessionId,
          session,
          "full_access"
        );
      }
      if (input.signal.aborted) {
        return {
          ok: false,
          outputText: "",
          failureClass: "cancelled",
          errorMessage: "Cancelled before prompt start.",
        };
      }
      outputTimer = createTurnOutputTimer();
      contextStore.transition(packetId, "sent");
      const res = await client.prompt(providerSessionId, [
        { type: "text", text: planned.prompt },
      ]);
      const { elapsedMs: turnElapsedMs, durationMs: turnDurationMs } =
        outputTimer.finish();
      const turnUsage = extractTurnTokenUsage({
        promptUsage: (res as { usage?: unknown }).usage,
        usageUpdateMeta: lastUsageUpdateMeta,
        elapsedMs: turnElapsedMs,
        durationMs: turnDurationMs,
      });
      if (!input.silentStream && turnUsage) {
        const curState = this.conversationSessionStates.get(input.conversationId);
        const prevUsage = curState?.usage;
        const freshUsed =
          turnUsage.inputTokens > 0
            ? turnUsage.inputTokens
            : typeof turnUsage.totalTokens === "number" && turnUsage.totalTokens > 0
              ? turnUsage.totalTokens
              : null;
        const resolvedSize =
          prevUsage?.size ??
          this.resolveModelContextSize(agent.id, curState) ??
          null;
        this.recordConversationSessionState({
          conversationId: input.conversationId,
          projectId: input.projectId,
          agentId: agent.id,
          usage: {
            ...prevUsage,
            used: prevUsage?.used ?? freshUsed ?? 0,
            size: resolvedSize,
            inputTokens: turnUsage.inputTokens,
            outputTokens: turnUsage.outputTokens,
            ...(turnUsage.cachedReadTokens !== undefined
              ? { cachedReadTokens: turnUsage.cachedReadTokens }
              : {}),
            ...(turnUsage.thoughtTokens !== undefined
              ? { thoughtTokens: turnUsage.thoughtTokens }
              : {}),
            lastTurnUsage: turnUsage,
            updatedAt: new Date().toISOString(),
          },
        });
      }
      const outputText = chunks.join("");
      if (input.signal.aborted || res.stopReason === "cancelled") {
        return {
          ok: false,
          outputText,
          stopReason: res.stopReason,
          sessionRef: sessionId,
          contextPacketRef: packetId,
          failureClass: "cancelled",
          errorMessage: "Attempt cancelled.",
        };
      }
      if (disconnected || res.stopReason !== "end_turn") {
        return {
          ok: false,
          outputText,
          stopReason: res.stopReason,
          sessionRef: sessionId,
          contextPacketRef: packetId,
          failureClass: disconnected ? "transient" : "unknown",
          errorMessage: disconnected
            ? `Agent disconnected: ${disconnectReason}`
            : `Unexpected stopReason: ${res.stopReason}`,
        };
      }
      contextStore.transition(packetId, "completed");
      this.storage.db.update(agentSessionsTable).set({ state: "closed", updatedAt: new Date().toISOString() }).where(eq(agentSessionsTable.id, sessionId)).run();
      completedOk = true;
      return {
        ok: true,
        outputText,
        segments: segments.length > 0 ? segments : undefined,
        turnUsage,
        turnElapsedMs,
        turnDurationMs,
        stopReason: res.stopReason,
        sessionRef: sessionId,
          contextPacketRef: packetId,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAuth = /auth|login|unauthorized|401/i.test(msg);
      const isQuota = /quota|rate.?limit|429|billing/i.test(msg);
      return {
        ok: false,
        outputText: chunks.join(""),
        sessionRef: executionSessionId ?? undefined, contextPacketRef: packetId ?? undefined,
        failureClass: isAuth ? "auth" : isQuota ? "quota" : "transient",
        errorMessage: msg,
      };
    } finally {
      if (packetId && !completedOk) contextStore.transition(packetId, "uncertain");
      if (executionSessionId && !completedOk) this.storage.db.update(agentSessionsTable).set({ state: "interrupted", updatedAt: new Date().toISOString() }).where(eq(agentSessionsTable.id, executionSessionId)).run();
      input.signal.removeEventListener("abort", onAbort);
      if (!completedOk) {
        this.eventBus.emit({
          projectId: input.projectId,
          conversationId: input.conversationId,
          runId: input.runId,
          nodeRunId: input.attemptId,
          type: "team.attempt.ended",
          payload: { agentId: agent.id, teamTaskId: input.taskId, ok: false },
        });
      }
      if (client) {
        await client.close().catch(() => {});
      }
    }
  }

  private hydratePersistedLatestVersions(): void {
    const row = this.storage.db
      .select({ valueJson: settingsTable.valueJson })
      .from(settingsTable)
      .where(eq(settingsTable.key, "agent_latest_versions"))
      .get();
    if (!row?.valueJson) return;
    try {
      const parsed = JSON.parse(row.valueJson) as {
        checkedAt?: unknown;
        versions?: Record<string, unknown>;
      };
      if (typeof parsed?.checkedAt === "number") {
        this.latestVersionsCheckedAt = parsed.checkedAt;
      }
      if (parsed?.versions && typeof parsed.versions === "object") {
        for (const [id, ver] of Object.entries(parsed.versions)) {
          if (typeof ver === "string" && ver.trim()) {
            this.latestAgentVersions.set(id, ver.trim());
          }
        }
      }
    } catch {
      // Ignore malformed cached version table
    }
  }

  private persistLatestVersions(): void {
    const versions: Record<string, string> = {};
    for (const [id, ver] of this.latestAgentVersions.entries()) {
      versions[id] = ver;
    }
    const now = new Date().toISOString();
    const payload = JSON.stringify({
      checkedAt: this.latestVersionsCheckedAt,
      versions,
    });
    this.storage.db
      .insert(settingsTable)
      .values({
        key: "agent_latest_versions",
        valueJson: payload,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: settingsTable.key,
        set: { valueJson: payload, updatedAt: now },
      })
      .run();
  }

  private hydratePersistedAgentEnv(): void {
    const row = this.storage.db
      .select({ valueJson: settingsTable.valueJson })
      .from(settingsTable)
      .where(eq(settingsTable.key, "agent_env_store"))
      .get();
    if (!row?.valueJson) return;
    try {
      const parsed = JSON.parse(row.valueJson) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") return;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && v.length > 0) {
          this.secretStore.set(k, v);
        }
      }
    } catch {
      // Ignore malformed stored env map
    }
  }

  private persistAgentEnvStore(): void {
    const obj: Record<string, string> = {};
    for (const [k, v] of this.secretStore.entries()) {
      if (v) obj[k] = v;
    }
    const now = new Date().toISOString();
    this.storage.db
      .insert(settingsTable)
      .values({
        key: "agent_env_store",
        valueJson: JSON.stringify(obj),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: settingsTable.key,
        set: { valueJson: JSON.stringify(obj), updatedAt: now },
      })
      .run();
  }

  private hydratePersistedAgentDefaults(): void {
    const rows = this.storage.db
      .select({
        id: agentsTable.id,
        capabilitiesJson: agentsTable.capabilitiesJson,
      })
      .from(agentsTable)
      .all();
    for (const row of rows) {
      if (!row.capabilitiesJson) continue;
      const { sessionDefaults } = unpackStoredCapabilities(row.capabilitiesJson);
      if (!sessionDefaults) continue;
      this.agentDefaultSessionStates.set(row.id, {
        configOptions: sessionDefaults.configOptions,
        modes: sessionDefaults.modes,
        ...(sessionDefaults.availableCommands &&
        sessionDefaults.availableCommands.length > 0
          ? { availableCommands: sessionDefaults.availableCommands }
          : {}),
      });
      if (sessionDefaults.modelContextSizes) {
        this.agentModelContextSizes.set(row.id, sessionDefaults.modelContextSizes);
      }
      // Recover persisted per-model effortOptions from cached model config choices
      const modelOpt = sessionDefaults.configOptions.find(
        (o) => (o.category === "model" || /model/i.test(o.id)) && o.type === "select"
      );
      if (modelOpt?.options?.length) {
        const effortMap: Record<string, SessionModelEffortOption[]> = {};
        for (const ch of modelOpt.options) {
          if (Array.isArray(ch.effortOptions) && ch.effortOptions.length > 0) {
            effortMap[ch.value] = ch.effortOptions;
          }
        }
        if (Object.keys(effortMap).length > 0) {
          this.agentModelEffortOptions.set(row.id, effortMap);
        }
      }
      this.lastPersistedSessionDefaultsJson.set(
        row.id,
        JSON.stringify(sessionDefaults)
      );
    }
  }

  private getStoredSessionDefaults(agentId: string): StoredAgentSessionDefaults | null {
    const defaults = this.agentDefaultSessionStates.get(agentId);
    if (
      !defaults ||
      (defaults.configOptions.length === 0 &&
        !defaults.modes &&
        (!defaults.availableCommands || defaults.availableCommands.length === 0))
    ) {
      return null;
    }
    const modelContextSizes = this.agentModelContextSizes.get(agentId);
    return {
      configOptions: defaults.configOptions,
      modes: defaults.modes,
      ...(modelContextSizes && Object.keys(modelContextSizes).length > 0
        ? { modelContextSizes }
        : {}),
      ...(defaults.availableCommands && defaults.availableCommands.length > 0
        ? { availableCommands: defaults.availableCommands }
        : {}),
    };
  }

  getAgentSessionDefaults(agentId: string): ConversationSessionState | null {
    const defaults = this.agentDefaultSessionStates.get(agentId);
    if (!defaults) return null;
    return {
      configOptions: this.enrichConfigOptionsWithModelEfforts(
        agentId,
        defaults.configOptions
      ),
      modes: defaults.modes ?? null,
      usage: null,
      ...(defaults.availableCommands && defaults.availableCommands.length > 0
        ? { availableCommands: defaults.availableCommands }
        : {}),
    };
  }

  /**
   * Returns cached ACP session defaults (models, modes, slash commands) for an agent.
   * When `availableCommands` haven't been discovered yet and the agent is installed & verified,
   * spins up a lightweight ACP session once (reusing/warming the client pool) to capture
   * `available_commands_update`, persists it to SQLite, and returns it immediately.
   */
  async ensureAgentSessionDefaults(
    agentId: string,
    options?: { refresh?: boolean; autoFetch?: boolean; cwd?: string }
  ): Promise<ConversationSessionState | null> {
    const cached = this.getAgentSessionDefaults(agentId);
    const hasCommands = Boolean(
      cached?.availableCommands && cached.availableCommands.length > 0
    );
    if (!options?.refresh && (hasCommands || options?.autoFetch === false)) {
      return cached;
    }
    if (!options?.refresh && this.probedSessionCommandsThisSession.has(agentId)) {
      return cached;
    }

    const inFlight = this.sessionDefaultsProbeInFlight.get(agentId);
    if (inFlight) {
      return await inFlight;
    }

    let agent: AgentWithStatus;
    try {
      agent = this.getAgent(agentId);
    } catch {
      return cached;
    }

    const isReady =
      (agent.status.installState === "installed" || Boolean(agent.custom)) &&
      agent.verification === "verified" &&
      agent.status.authState !== "auth_required";
    if (!isReady || this.shuttingDown) {
      return cached;
    }

    const task = (async (): Promise<ConversationSessionState | null> => {
      const cwd =
        options?.cwd ||
        this.listProjects(false)[0]?.canonicalPath ||
        process.cwd();
      const { env, secrets } = this.resolveAgentEnv(agent);
      let discoveredCommands: SessionAvailableCommand[] = [];
      let resolveCommandsArrived: (() => void) | null = null;
      const commandsArrivedPromise = new Promise<void>((resolve) => {
        resolveCommandsArrived = resolve;
      });

      let acquired: Awaited<
        ReturnType<CodeTeamsRuntime["acquireOrConnectClient"]>
      > | null = null;
      try {
        acquired = await this.acquireOrConnectClient({
          agent,
          cwd,
          scope: `defaults:${agent.id}`,
          env,
          secrets,
          callbacks: {
            onSessionUpdate: (notification) => {
              const update = notification.update;
              if (update.sessionUpdate === "available_commands_update") {
                const parsed = parseAcpAvailableCommands(
                  (update as { availableCommands?: unknown }).availableCommands
                );
                if (parsed.length > 0) {
                  discoveredCommands = parsed;
                  resolveCommandsArrived?.();
                }
              }
            },
          },
        });

        const created = await acquired.client.newSession(cwd);
        const parsedOptions = parseAcpConfigOptions(created?.configOptions);
        const parsedModes = parseAcpModes(created?.modes);
        this.recordAgentModelContextSizes(
          agent.id,
          (created as { models?: unknown } | null)?.models
        );

        // Most ACP agents push `available_commands_update` within 20-800ms after `session/new`.
        if (discoveredCommands.length === 0) {
          let timer: ReturnType<typeof setTimeout> | null = null;
          await Promise.race([
            commandsArrivedPromise,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 1800);
            }),
          ]);
          if (timer) clearTimeout(timer);
        }
        await acquired.client.flushUpdates().catch(() => {});

        const prevDefaults = this.agentDefaultSessionStates.get(agent.id);
        const nextConfigOptions =
          parsedOptions.length > 0
            ? this.enrichConfigOptionsWithModelEfforts(agent.id, parsedOptions)
            : prevDefaults?.configOptions ?? [];
        const nextModes = parsedModes ?? prevDefaults?.modes ?? null;
        const nextCommands =
          discoveredCommands.length > 0
            ? discoveredCommands
            : prevDefaults?.availableCommands;

        if (
          nextConfigOptions.length > 0 ||
          nextModes ||
          (nextCommands && nextCommands.length > 0)
        ) {
          this.agentDefaultSessionStates.set(agent.id, {
            configOptions: nextConfigOptions,
            modes: nextModes,
            ...(nextCommands && nextCommands.length > 0
              ? { availableCommands: nextCommands }
              : {}),
          });
          this.persistAgentSessionDefaults(agent.id);
        }

        await this.releaseWarmClient({
          agentId: agent.id,
          cwd,
          scope: `defaults:${agent.id}`,
          configSignature: acquired.configSignature,
          client: acquired.client,
          initResult: acquired.init,
          onIdleSessionUpdate: (notification) => {
            if (
              notification.update.sessionUpdate === "available_commands_update"
            ) {
              const lateCmds = parseAcpAvailableCommands(
                (notification.update as { availableCommands?: unknown })
                  .availableCommands
              );
              if (lateCmds.length > 0) {
                const cur = this.agentDefaultSessionStates.get(agent.id);
                this.agentDefaultSessionStates.set(agent.id, {
                  configOptions: cur?.configOptions ?? [],
                  modes: cur?.modes ?? null,
                  availableCommands: lateCmds,
                });
                this.persistAgentSessionDefaults(agent.id);
                this.eventBus.emit({
                  projectId: "global",
                  type: "agent.connection",
                  payload: {
                    agentId: agent.id,
                    state: "session_defaults_updated",
                    sessionState: this.getAgentSessionDefaults(agent.id),
                  },
                });
              }
            }
          },
        });
        acquired = null;

        this.probedSessionCommandsThisSession.add(agent.id);
        const fresh = this.getAgentSessionDefaults(agent.id);
        if (fresh) {
          this.eventBus.emit({
            projectId: "global",
            type: "agent.connection",
            payload: {
              agentId: agent.id,
              state: "session_defaults_updated",
              sessionState: fresh,
            },
          });
        }
        return fresh;
      } catch {
        this.probedSessionCommandsThisSession.add(agent.id);
        if (acquired) {
          await acquired.client.close().catch(() => {});
        }
        return this.getAgentSessionDefaults(agent.id);
      }
    })();

    this.sessionDefaultsProbeInFlight.set(agentId, task);
    try {
      return await task;
    } finally {
      if (this.sessionDefaultsProbeInFlight.get(agentId) === task) {
        this.sessionDefaultsProbeInFlight.delete(agentId);
      }
    }
  }

  /**
   * Gently pre-warms ACP slash commands in SQLite for verified local agents that
   * haven't cached `availableCommands` yet (0 downloads; skips already-cached agents).
   */
  startBackgroundSessionDefaultsWarmup(): void {
    if (this.shuttingDown || this.backgroundSessionWarmupRunning) return;
    const candidates = this.listAgents()
      .filter((a) => {
        if (
          !(a.status.installState === "installed" || Boolean(a.custom)) ||
          a.verification !== "verified" ||
          a.status.authState === "auth_required"
        ) {
          return false;
        }
        if (this.probedSessionCommandsThisSession.has(a.id)) return false;
        const cached = this.agentDefaultSessionStates.get(a.id);
        return !(cached?.availableCommands && cached.availableCommands.length > 0);
      })
      .map((a) => a.id);

    if (candidates.length === 0) return;

    this.backgroundSessionWarmupRunning = true;
    const queue = [...candidates];
    const worker = async () => {
      while (!this.shuttingDown && queue.length > 0) {
        const nextId = queue.shift();
        if (!nextId) break;
        await this.ensureAgentSessionDefaults(nextId, { autoFetch: true }).catch(
          () => null
        );
      }
    };

    void worker().finally(() => {
      this.backgroundSessionWarmupRunning = false;
    });
  }

  private packCapabilitiesForAgent(
    agentId: string,
    caps: Record<string, unknown> | null,
    authMeta: StoredAgentAuthMeta
  ): string {
    return packStoredCapabilities(
      caps,
      authMeta,
      this.getStoredSessionDefaults(agentId)
    );
  }

  private persistAgentSessionDefaults(agentId: string): void {
    const defaults = this.getStoredSessionDefaults(agentId);
    if (!defaults) return;
    const serialized = JSON.stringify(defaults);
    if (this.lastPersistedSessionDefaultsJson.get(agentId) === serialized) {
      return;
    }
    this.lastPersistedSessionDefaultsJson.set(agentId, serialized);
    const existing = this.storage.db
      .select({ capabilitiesJson: agentsTable.capabilitiesJson })
      .from(agentsTable)
      .where(eq(agentsTable.id, agentId))
      .get();
    if (!existing) return;
    const { capabilities, authMeta } = unpackStoredCapabilities(
      existing.capabilitiesJson
    );
    this.storage.db
      .update(agentsTable)
      .set({
        capabilitiesJson: packStoredCapabilities(capabilities, authMeta, defaults),
      })
      .where(eq(agentsTable.id, agentId))
      .run();
  }

  private recordAgentModelContextSizes(
    agentId: string,
    rawModels: unknown
  ): void {
    const parsedSizes = extractModelContextSizes(rawModels);
    const parsedEfforts = extractModelEffortOptions(rawModels);
    let changed = false;
    if (Object.keys(parsedSizes).length > 0) {
      const merged = {
        ...(this.agentModelContextSizes.get(agentId) ?? {}),
        ...parsedSizes,
      };
      this.agentModelContextSizes.set(agentId, merged);
      changed = true;
    }
    if (Object.keys(parsedEfforts).length > 0) {
      const mergedEfforts = {
        ...(this.agentModelEffortOptions.get(agentId) ?? {}),
        ...parsedEfforts,
      };
      this.agentModelEffortOptions.set(agentId, mergedEfforts);
      changed = true;
    }
    if (changed) {
      this.persistAgentSessionDefaults(agentId);
    }
  }

  private enrichConfigOptionsWithModelEfforts(
    agentId: string,
    configOptions: SessionConfigOptionInfo[]
  ): SessionConfigOptionInfo[] {
    const effortMap = this.agentModelEffortOptions.get(agentId);
    if (!effortMap || Object.keys(effortMap).length === 0) {
      return configOptions;
    }
    const modelOpt = configOptions.find(
      (o) => (o.category === "model" || /model/i.test(o.id)) && o.type === "select"
    );
    const activeModelId =
      modelOpt && typeof modelOpt.currentValue === "string"
        ? modelOpt.currentValue
        : "";
    const activeModelEfforts = activeModelId ? effortMap[activeModelId] : undefined;

    return configOptions.map((opt) => {
      if ((opt.category === "model" || /model/i.test(opt.id)) && opt.type === "select" && opt.options) {
        return {
          ...opt,
          options: opt.options.map((ch) => {
            const perModel = effortMap[ch.value];
            return perModel && perModel.length > 0
              ? { ...ch, effortOptions: perModel }
              : ch;
          }),
        };
      }
      if (
        activeModelEfforts &&
        activeModelEfforts.length > 0 &&
        (opt.category === "thought_level" || /effort|thought|reason/i.test(opt.id)) &&
        opt.type === "select"
      ) {
        const curVal = String(opt.currentValue ?? "");
        const hasCur = activeModelEfforts.some((e) => e.value === curVal);
        const fallbackVal =
          activeModelEfforts.find((e) => e.value === "high")?.value ??
          activeModelEfforts[0]!.value;
        return {
          ...opt,
          currentValue: hasCur ? curVal : fallbackVal,
          options: activeModelEfforts,
        };
      }
      return opt;
    });
  }

  private resolveModelContextSize(
    agentId: string,
    sessionState?: ConversationSessionState | null
  ): number | null {
    const sizes = this.agentModelContextSizes.get(agentId);
    if (!sizes) return null;
    const modelOpt = sessionState?.configOptions.find(
      (o) => (o.category === "model" || /model/i.test(o.id)) && o.type === "select"
    );
    const modelId =
      modelOpt && typeof modelOpt.currentValue === "string"
        ? modelOpt.currentValue
        : "";
    if (modelId && typeof sizes[modelId] === "number" && sizes[modelId]! > 0) {
      return sizes[modelId]!;
    }
    return null;
  }

  subscribeEvents(listener: EventSubscriber): () => void {
    return this.eventBus.subscribe(listener);
  }

  private seedBuiltinAgents(): void {
    const now = new Date().toISOString();
    for (const preset of BUILTIN_AGENT_PRESETS) {
      const existing = this.storage.db
        .select({
          id: agentsTable.id,
          name: agentsTable.name,
          vendor: agentsTable.vendor,
          officialUrl: agentsTable.officialUrl,
          automationPolicy: agentsTable.automationPolicy,
          automationNote: agentsTable.automationNote,
        })
        .from(agentsTable)
        .where(eq(agentsTable.id, preset.id))
        .get();
      if (existing) {
        const updates: Partial<typeof agentsTable.$inferInsert> = {};
        if (
          preset.id === "antigravity" &&
          existing.automationPolicy === "restricted" &&
          existing.automationNote?.includes("Issue #1493")
        ) {
          updates.automationPolicy = preset.automationPolicy;
          updates.automationNote = preset.automationNote ?? null;
        }
        if (
          preset.id === "codebuddy-code" &&
          existing.name === "CodeBuddy Code"
        ) {
          updates.name = preset.name;
          updates.officialUrl = preset.officialUrl;
          updates.description = preset.description ?? null;
          updates.automationNote = preset.automationNote ?? null;
        }
        if (
          preset.id === "goose" &&
          existing.vendor === "Block / Open Source"
        ) {
          updates.vendor = preset.vendor;
        }
        if (/\bACP\b/i.test(existing.vendor) && existing.vendor !== preset.vendor) {
          updates.vendor = preset.vendor;
        }
        if (Object.keys(updates).length > 0) {
          this.storage.db
            .update(agentsTable)
            .set({ ...updates, updatedAt: now })
            .where(eq(agentsTable.id, preset.id))
            .run();
        }
        continue;
      }

      this.storage.db
        .insert(agentsTable)
        .values({
          id: preset.id,
          name: preset.name,
          vendor: preset.vendor,
          officialUrl: preset.officialUrl,
          logoAssetId: preset.logoAssetId,
          source: preset.source,
          registryId: preset.registryId ?? null,
          command: preset.command,
          argsJson: JSON.stringify(preset.args),
          envRefsJson: JSON.stringify(preset.envRefs),
          pinnedVersion: preset.pinnedVersion ?? null,
          installedVersion: preset.installedVersion ?? null,
          verification: preset.verification,
          automationPolicy: preset.automationPolicy,
          automationNote: preset.automationNote ?? null,
          description: preset.description ?? null,
          installCommandHint: preset.installCommandHint ?? null,
          detectBinary: preset.detectBinary ?? null,
          capabilitiesJson: null,
          lastTestedAt: null,
          lastError: null,
          isCustom: 0,
          updatedAt: now,
        })
        .run();
    }
  }

  /**
   * Scans SQLite on startup for any runs/nodes/sessions left active from a crash
   * or sudden exit, marks them `interrupted`, and records a clear recovery notice.
   */
  reconcileOnStartup(): { interruptedRuns: string[] } {
    const now = new Date().toISOString();
    const staleRuns = this.storage.db
      .select()
      .from(workflowRunsTable)
      .where(
        inArray(workflowRunsTable.state, [
          "queued",
          "running",
          "waiting_permission",
        ])
      )
      .all();

    const interruptedRuns: string[] = [];

    for (const run of staleRuns) {
      interruptedRuns.push(run.id);

      this.storage.sqlite.transaction(() => {
        this.storage.db
          .update(workflowRunsTable)
          .set({
            state: "interrupted",
            errorCode: "INTERRUPTED",
            errorMessage:
              "Execution was interrupted when CodeTeams closed or crashed before completion.",
            updatedAt: now,
          })
          .where(eq(workflowRunsTable.id, run.id))
          .run();

        this.storage.db
          .update(nodeRunsTable)
          .set({
            state: "interrupted",
            errorCode: "INTERRUPTED",
            errorMessage: "Node execution was interrupted before commit.",
            finishedAt: now,
          })
          .where(
            and(
              eq(nodeRunsTable.runId, run.id),
              inArray(nodeRunsTable.state, ["running", "waiting_permission"])
            )
          )
          .run();

        this.storage.db
          .update(runCheckpointsTable)
          .set({
            recoveryMode: "needs_confirmation",
            updatedAt: now,
          })
          .where(eq(runCheckpointsTable.runId, run.id))
          .run();
      })();

      this.appendMessage({
        conversationId: run.conversationId,
        role: "system",
        kind: "recovery_notice",
        content:
          "上次执行已中断，已保存历史与工作成果。请确认当前代码区状态后选择恢复执行。",
        metadata: {
          runId: run.id,
          code: "INTERRUPTED",
        },
      });

      this.eventBus.emit({
        projectId: run.projectId,
        conversationId: run.conversationId,
        runId: run.id,
        type: "run.state",
        payload: { state: "interrupted", reason: "startup_reconcile" },
      });
    }

    // Mark dangling active agent sessions as interrupted
    this.storage.db
      .update(agentSessionsTable)
      .set({ state: "interrupted", updatedAt: now })
      .where(eq(agentSessionsTable.state, "active"))
      .run();

    // Mark dangling unresolved permission requests from previous process as cancelled
    this.permissions.reconcileOnStartup();

    return { interruptedRuns };
  }

  // =========================================================================
  // Projects
  // =========================================================================

  listProjects(includeArchived = false): Project[] {
    const rows = includeArchived
      ? this.storage.db
          .select()
          .from(projectsTable)
          .orderBy(desc(projectsTable.lastOpenedAt))
          .all()
      : this.storage.db
          .select()
          .from(projectsTable)
          .where(isNull(projectsTable.archivedAt))
          .orderBy(desc(projectsTable.lastOpenedAt))
          .all();

    return rows.map((r) => this.hydrateProject(r, { asyncGitRefresh: true }));
  }

  openProject(inputPath: string, customName?: string): Project {
    const info = this.workspace.canonicalize(inputPath);
    const now = new Date().toISOString();

    const existing = this.storage.db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.canonicalPath, info.canonicalPath))
      .get();

    if (existing) {
      this.storage.db
        .update(projectsTable)
        .set({
          name: customName?.trim() || existing.name,
          gitRoot: info.gitRoot,
          lastOpenedAt: now,
          archivedAt: null,
        })
        .where(eq(projectsTable.id, existing.id))
        .run();
      return this.getProject(existing.id);
    }

    const id = randomUUID();
    this.storage.db
      .insert(projectsTable)
      .values({
        id,
        name: customName?.trim() || info.name,
        canonicalPath: info.canonicalPath,
        gitRoot: info.gitRoot,
        createdAt: now,
        lastOpenedAt: now,
        archivedAt: null,
      })
      .run();

    return this.getProject(id);
  }

  getProject(projectId: string): Project {
    const row = this.storage.db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId))
      .get();
    if (!row) {
      throw new CoreError("NOT_FOUND", `Project "${projectId}" not found`);
    }
    return this.hydrateProject(row, { asyncGitRefresh: true });
  }

  archiveProject(projectId: string, archived: boolean): Project {
    this.getProject(projectId);
    const archivedAt = archived ? new Date().toISOString() : null;
    this.storage.db
      .update(projectsTable)
      .set({ archivedAt })
      .where(eq(projectsTable.id, projectId))
      .run();
    return this.getProject(projectId);
  }

  getWorkspaceStatus(projectId: string): WorkspaceStatus {
    const project = this.getProject(projectId);
    return this.workspace.getStatus(project.id, project.canonicalPath);
  }

  async getWorkspaceStatusAsync(projectId: string): Promise<WorkspaceStatus> {
    const project = this.getProject(projectId);
    return await this.workspace.getStatusAsync(project.id, project.canonicalPath);
  }

  async listWorkspaceBranches(projectId: string) {
    const project = this.getProject(projectId);
    return this.workspace.listBranches(project.canonicalPath);
  }

  async switchWorkspaceBranch(projectId: string, branch: string): Promise<WorkspaceStatus> {
    const project = this.getProject(projectId);
    if (this.workspace.getLockOwner(projectId)) throw new CoreError("WORKSPACE_BUSY", "项目正在执行任务，请等待完成或停止任务后再切换分支。");
    const owner = `branch-switch:${randomUUID()}`;
    this.workspace.acquireLock(projectId, owner);
    let status: WorkspaceStatus;
    try { status = await this.workspace.switchBranch(projectId, project.canonicalPath, branch); }
    finally { this.workspace.releaseLock(projectId, owner); }
    status = { ...status, lockedByRunId: null };
    this.eventBus.emit({ projectId, type: "workspace.changed", payload: status });
    return status;
  }

  listWorkspaceFiles(projectId: string, relativePath?: string) {
    const project = this.getProject(projectId);
    return this.workspace.listDirectory(
      project.id,
      project.canonicalPath,
      relativePath ?? ""
    );
  }

  searchWorkspaceFiles(projectId: string, query?: string, limit?: number) {
    const project = this.getProject(projectId);
    return this.workspace.searchFiles(project.canonicalPath, query, limit);
  }

  readOutputFile(projectId: string, relativePath: string, preview = false) {
    const project = this.getProject(projectId);
    return this.workspace.readOutputFile(project.canonicalPath, relativePath, preview);
  }

  readWorkspaceFile(projectId: string, relativePath: string) {
    const project = this.getProject(projectId);
    return this.workspace.readWorkspaceFile(project.canonicalPath, relativePath);
  }

  getWorkspaceGitDiff(projectId: string, relativePath?: string) {
    const project = this.getProject(projectId);
    return this.workspace.getGitDiff(project.canonicalPath, relativePath);
  }

  revertWorkspaceFile(projectId: string, relativePath: string) {
    const project = this.getProject(projectId);
    return this.workspace.revertFile(project.canonicalPath, relativePath);
  }

  getProjectMemory(projectId: string): {
    memory: ProjectMemory | null;
    ruleFiles: ProjectRuleFile[];
  } {
    const project = this.getProject(projectId);
    const row = this.storage.db
      .select()
      .from(projectMemoriesTable)
      .where(
        and(
          eq(projectMemoriesTable.projectId, projectId),
          eq(projectMemoriesTable.source, "user")
        )
      )
      .orderBy(desc(projectMemoriesTable.revision))
      .get();

    const ruleFiles = this.workspace.readProjectRuleFiles(project.canonicalPath);
    const memory: ProjectMemory | null = row
      ? {
          id: row.id,
          projectId: row.projectId,
          content: row.content,
          source: row.source as ProjectMemory["source"],
          revision: row.revision,
          updatedAt: row.updatedAt,
        }
      : null;

    return { memory, ruleFiles };
  }

  updateProjectMemory(projectId: string, content: string): ProjectMemory {
    this.getProject(projectId);
    const now = new Date().toISOString();
    const existing = this.storage.db
      .select()
      .from(projectMemoriesTable)
      .where(
        and(
          eq(projectMemoriesTable.projectId, projectId),
          eq(projectMemoriesTable.source, "user")
        )
      )
      .get();

    if (existing) {
      const nextRev = existing.revision + 1;
      this.storage.db
        .update(projectMemoriesTable)
        .set({ content, revision: nextRev, updatedAt: now })
        .where(eq(projectMemoriesTable.id, existing.id))
        .run();
      return {
        id: existing.id,
        projectId,
        content,
        source: "user",
        revision: nextRev,
        updatedAt: now,
      };
    }

    const id = randomUUID();
    this.storage.db
      .insert(projectMemoriesTable)
      .values({
        id,
        projectId,
        content,
        source: "user",
        revision: 1,
        updatedAt: now,
      })
      .run();

    return {
      id,
      projectId,
      content,
      source: "user",
      revision: 1,
      updatedAt: now,
    };
  }

  private refreshProjectGitStatusAsync(
    projectId: string,
    canonicalPath: string
  ): void {
    if (this.shuttingDown || this.projectGitInFlight.has(projectId)) return;
    this.projectGitInFlight.add(projectId);

    const runGitAsync = async (args: string[]): Promise<{ ok: boolean; stdout: string }> => {
      try {
        const proc = Bun.spawn(["git", ...args], {
          cwd: canonicalPath,
          stdout: "pipe",
          stderr: "ignore",
        });
        const timeout = setTimeout(() => {
          try {
            proc.kill();
          } catch {
            // Ignore
          }
        }, 4000);
        try {
          const [exitCode, stdout] = await Promise.all([
            proc.exited,
            new Response(proc.stdout).text(),
          ]);
          return { ok: exitCode === 0, stdout: stdout.trim() };
        } finally {
          clearTimeout(timeout);
        }
      } catch {
        return { ok: false, stdout: "" };
      }
    };

    // Defer spawning git to the next macrotask so listProjects() returns immediately (<5ms)
    setTimeout(() => {
      if (this.shuttingDown) {
        this.projectGitInFlight.delete(projectId);
        return;
      }
      void (async () => {
        try {
          const branchRes = await runGitAsync(["rev-parse", "--abbrev-ref", "HEAD"]);
          if (!branchRes.ok) {
            this.projectGitCache.set(projectId, {
              ts: Date.now(),
              gitBranch: null,
              isGitRepo: false,
              hasUncommittedChanges: false,
            });
            return;
          }
          const statusRes = await runGitAsync([
            "-c",
            "core.quotePath=false",
            "status",
            "--porcelain",
            "--untracked-files=no",
          ]);
          this.projectGitCache.set(projectId, {
            ts: Date.now(),
            gitBranch: branchRes.stdout || null,
            isGitRepo: true,
            hasUncommittedChanges: statusRes.ok && statusRes.stdout.length > 0,
          });
        } finally {
          this.projectGitInFlight.delete(projectId);
        }
      })();
    }, 0);
  }

  private hydrateProject(
    row: typeof projectsTable.$inferSelect,
    opts?: { asyncGitRefresh?: boolean }
  ): Project {
    const cached = this.projectGitCache.get(row.id);
    const cacheFresh = cached && Date.now() - cached.ts < 30_000;

    if (opts?.asyncGitRefresh) {
      if (row.gitRoot && !cacheFresh) {
        this.refreshProjectGitStatusAsync(row.id, row.canonicalPath);
      }
      return {
        id: row.id,
        name: row.name,
        canonicalPath: row.canonicalPath,
        gitRoot: row.gitRoot,
        gitBranch: cached?.gitBranch ?? null,
        isGitRepo: cached ? cached.isGitRepo : Boolean(row.gitRoot),
        hasUncommittedChanges: cached?.hasUncommittedChanges ?? false,
        createdAt: row.createdAt,
        lastOpenedAt: row.lastOpenedAt,
        archivedAt: row.archivedAt,
      };
    }

    let gitBranch: string | null = cached?.gitBranch ?? null;
    let isGitRepo = cached ? cached.isGitRepo : Boolean(row.gitRoot);
    let hasUncommittedChanges = cached?.hasUncommittedChanges ?? false;
    if (!cacheFresh) {
      try {
        const ws = this.workspace.getStatus(row.id, row.canonicalPath);
        gitBranch = ws.branch;
        isGitRepo = ws.isGitRepo;
        hasUncommittedChanges = ws.changedFiles.length > 0;
        this.projectGitCache.set(row.id, {
          ts: Date.now(),
          gitBranch,
          isGitRepo,
          hasUncommittedChanges,
        });
      } catch {
        // Directory may be temporarily unavailable
      }
    }

    return {
      id: row.id,
      name: row.name,
      canonicalPath: row.canonicalPath,
      gitRoot: row.gitRoot,
      gitBranch,
      isGitRepo,
      hasUncommittedChanges,
      createdAt: row.createdAt,
      lastOpenedAt: row.lastOpenedAt,
      archivedAt: row.archivedAt,
    };
  }

  // =========================================================================
  // Agents
  // =========================================================================

  listAgents(): AgentWithStatus[] {
    const rows = this.storage.db.select().from(agentsTable).all();
    // Preserve builtin preset order first, then custom agents
    const presetOrder = new Map(
      BUILTIN_AGENT_PRESETS.map((p, idx) => [p.id, idx])
    );
    rows.sort((a, b) => {
      const oa = presetOrder.get(a.id) ?? 999;
      const ob = presetOrder.get(b.id) ?? 999;
      if (oa !== ob) return oa - ob;
      return a.name.localeCompare(b.name);
    });

    return rows.map((row) => this.hydrateAgent(row));
  }

  getAgent(agentId: string): AgentWithStatus {
    const row = this.storage.db
      .select()
      .from(agentsTable)
      .where(eq(agentsTable.id, agentId))
      .get();
    if (!row) {
      throw new CoreError("NOT_FOUND", `Agent "${agentId}" not found`);
    }
    return this.hydrateAgent(row);
  }

  detectAgents(agentId?: string): AgentWithStatus[] {
    clearExecutableCache();
    if (agentId) {
      return [this.getAgent(agentId)];
    }
    return this.listAgents();
  }

  configureAgent(input: {
    id: string;
    command?: string;
    args?: string[];
    envRefs?: Record<string, string>;
    automationPolicy?: "allowed" | "restricted" | "unknown";
    name?: string;
    vendor?: string;
    officialUrl?: string;
    description?: string;
  }): AgentWithStatus {
    const existing = this.getAgent(input.id);
    const now = new Date().toISOString();

    this.storage.db
      .update(agentsTable)
      .set({
        name: input.name ?? existing.name,
        vendor: input.vendor ?? existing.vendor,
        officialUrl: input.officialUrl ?? existing.officialUrl,
        description:
          input.description !== undefined
            ? input.description
            : existing.description ?? null,
        command: input.command ?? existing.command,
        argsJson: JSON.stringify(input.args ?? existing.args),
        envRefsJson: JSON.stringify(input.envRefs ?? existing.envRefs),
        automationPolicy: input.automationPolicy ?? existing.automationPolicy,
        updatedAt: now,
      })
      .where(eq(agentsTable.id, input.id))
      .run();

    void this.evictWarmClientsForAgent(input.id);
    return this.getAgent(input.id);
  }

  deleteCustomAgent(agentId: string): { ok: true; agentId: string } {
    const row = this.storage.db
      .select()
      .from(agentsTable)
      .where(eq(agentsTable.id, agentId))
      .get();
    if (!row) {
      throw new CoreError("NOT_FOUND", `Agent "${agentId}" not found`);
    }
    if (row.isCustom !== 1) {
      throw new CoreError(
        "VALIDATION_ERROR",
        `Built-in agent "${agentId}" cannot be deleted`
      );
    }

    let clearedEnv = false;
    for (const key of Array.from(this.secretStore.keys())) {
      if (key.startsWith(`${agentId}:`)) {
        this.secretStore.delete(key);
        clearedEnv = true;
      }
    }
    if (clearedEnv) this.persistAgentEnvStore();
    this.runtimeAgentStates.delete(agentId);
    this.storage.db.delete(agentsTable).where(eq(agentsTable.id, agentId)).run();
    void this.evictWarmClientsForAgent(agentId);
    return { ok: true, agentId };
  }

  resetPresetAgent(agentId: string): AgentWithStatus {
    const preset = PRESET_BY_ID.get(agentId);
    if (!preset) {
      throw new CoreError(
        "VALIDATION_ERROR",
        `Agent "${agentId}" is not a built-in preset`
      );
    }
    const now = new Date().toISOString();
    let clearedEnv = false;
    for (const key of Array.from(this.secretStore.keys())) {
      if (key.startsWith(`${agentId}:`)) {
        this.secretStore.delete(key);
        clearedEnv = true;
      }
    }
    if (clearedEnv) this.persistAgentEnvStore();

    this.storage.db
      .update(agentsTable)
      .set({
        name: preset.name,
        vendor: preset.vendor,
        officialUrl: preset.officialUrl,
        command: preset.command,
        argsJson: JSON.stringify(preset.args),
        envRefsJson: JSON.stringify(preset.envRefs),
        automationPolicy: preset.automationPolicy,
        automationNote: preset.automationNote ?? null,
        description: preset.description ?? null,
        installCommandHint: preset.installCommandHint ?? null,
        detectBinary: preset.detectBinary ?? null,
        updatedAt: now,
      })
      .where(eq(agentsTable.id, agentId))
      .run();

    void this.evictWarmClientsForAgent(agentId);
    return this.getAgent(agentId);
  }

  registerCustomAgent(input: {
    id: string;
    name: string;
    vendor: string;
    officialUrl: string;
    command: string;
    args: string[];
    description?: string;
    automationPolicy: "allowed" | "restricted" | "unknown";
  }): AgentWithStatus {
    const now = new Date().toISOString();
    this.storage.db
      .insert(agentsTable)
      .values({
        id: input.id,
        name: input.name,
        vendor: input.vendor,
        officialUrl: input.officialUrl,
        logoAssetId: null,
        source: "custom",
        registryId: null,
        command: input.command,
        argsJson: JSON.stringify(input.args),
        envRefsJson: JSON.stringify({}),
        pinnedVersion: null,
        installedVersion: null,
        verification: "unverified",
        automationPolicy: input.automationPolicy,
        automationNote: "User-registered custom ACP server.",
        description: input.description ?? null,
        installCommandHint: `${input.command} ${input.args.join(" ")}`.trim(),
        detectBinary: input.command,
        capabilitiesJson: null,
        lastTestedAt: null,
        lastError: null,
        isCustom: 1,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: agentsTable.id,
        set: {
          name: input.name,
          vendor: input.vendor,
          officialUrl: input.officialUrl,
          command: input.command,
          argsJson: JSON.stringify(input.args),
          description: input.description ?? null,
          automationPolicy: input.automationPolicy,
          updatedAt: now,
        },
      })
      .run();

    void this.evictWarmClientsForAgent(input.id);
    return this.getAgent(input.id);
  }

  setAgentSecret(agentId: string, envKey: string, value: string): { ok: true } {
    this.getAgent(agentId);
    const storeKey = `${agentId}:${envKey}`;
    if (!value) {
      this.secretStore.delete(storeKey);
    } else {
      this.secretStore.set(storeKey, value);
    }
    this.persistAgentEnvStore();
    void this.evictWarmClientsForAgent(agentId);
    return { ok: true };
  }

  private resolveAgentLaunchSpec(agent: AgentDefinition): {
    command: string;
    args: string[];
    managed: ManagedInstallInfo | null;
  } {
    if (!agent.custom) {
      const preset = PRESET_BY_ID.get(agent.id);
      const isUsingPresetLaunch =
        !preset ||
        (agent.command === preset.command &&
          JSON.stringify(agent.args) === JSON.stringify(preset.args));
      if (isUsingPresetLaunch) {
        const managed = detectManagedInstall(
          this.storage.paths.userDataDir,
          agent.id
        );
        if (managed) {
          return {
            command: managed.executablePath,
            args: [...managed.prefixArgs, ...managed.acpArgs],
            managed,
          };
        }
      }
    }
    return { command: agent.command, args: agent.args, managed: null };
  }

  async installAgent(agentId: string): Promise<{
    ok: true;
    agent: AgentWithStatus;
    version: string | null;
  }> {
    const existing = this.installAgentInFlight.get(agentId);
    if (existing) return await existing;

    const before = this.getAgent(agentId);
    const wasInstalled = before.status.installState === "installed";
    const { env } = this.resolveAgentEnv(before);

    const task = (async () => {
      const installed = await installOrUpdateManagedAgent({
        userDataDir: this.storage.paths.userDataDir,
        agentId,
        env,
      });

      const now = new Date().toISOString();
      this.storage.db
        .update(agentsTable)
        .set({
          installedVersion: installed.version ?? before.installedVersion ?? null,
          lastError: null,
          ...(wasInstalled ? {} : { verification: "unverified" }),
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agentId))
        .run();

      const prevLive = this.runtimeAgentStates.get(agentId);
      if (prevLive) {
        this.runtimeAgentStates.set(agentId, {
          ...prevLive,
          lastError: null,
          ...(wasInstalled ? {} : { authRequired: true }),
        });
      }

      if (installed.version) {
        const knownLatest = this.latestAgentVersions.get(agentId);
        if (!knownLatest || isNewerVersion(installed.version, knownLatest)) {
          this.latestAgentVersions.set(agentId, installed.version);
          this.persistLatestVersions();
        }
      }

      await this.evictWarmClientsForAgent(agentId);
      this.probedAuthThisSession.delete(agentId);

      // Silently discover native ACP authMethods for the newly installed/updated agent (non-fatal)
      await this.probeAgentAuthMetadata(agentId, { force: true }).catch(() => null);

      this.eventBus.emit({
        projectId: "global",
        type: "agent.connection",
        payload: {
          agentId,
          state: "installed",
          version: installed.version,
        },
      });

      return {
        ok: true as const,
        agent: this.getAgent(agentId),
        version: installed.version,
      };
    })();

    this.installAgentInFlight.set(agentId, task);
    try {
      return await task;
    } finally {
      if (this.installAgentInFlight.get(agentId) === task) {
        this.installAgentInFlight.delete(agentId);
      }
    }
  }

  async uninstallAgent(agentId: string): Promise<{
    ok: true;
    agent: AgentWithStatus;
  }> {
    this.getAgent(agentId);
    await this.evictWarmClientsForAgent(agentId);
    uninstallManagedAgent(this.storage.paths.userDataDir, agentId);
    this.probedAuthThisSession.delete(agentId);

    const now = new Date().toISOString();
    const after = this.getAgent(agentId);
    if (after.status.installState !== "installed") {
      this.storage.db
        .update(agentsTable)
        .set({
          verification: "unverified",
          installedVersion: null,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agentId))
        .run();
      this.runtimeAgentStates.delete(agentId);
    } else {
      this.storage.db
        .update(agentsTable)
        .set({
          installedVersion: null,
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agentId))
        .run();
    }

    this.eventBus.emit({
      projectId: "global",
      type: "agent.connection",
      payload: { agentId, state: "uninstalled" },
    });

    return { ok: true, agent: this.getAgent(agentId) };
  }

  async checkAgentUpdates(options?: { force?: boolean }): Promise<{
    checkedAt: string;
    versions: Record<string, string>;
    agents: AgentWithStatus[];
  }> {
    if (this.checkUpdatesInFlight) return await this.checkUpdatesInFlight;

    const TTL_MS = 2 * 60 * 60 * 1000;
    if (
      !options?.force &&
      this.latestVersionsCheckedAt > 0 &&
      Date.now() - this.latestVersionsCheckedAt < TTL_MS &&
      this.latestAgentVersions.size > 0
    ) {
      return {
        checkedAt: new Date(this.latestVersionsCheckedAt).toISOString(),
        versions: Object.fromEntries(this.latestAgentVersions.entries()),
        agents: this.listAgents(),
      };
    }

    const task = (async () => {
      const currentAgents = this.listAgents();
      const installedIds = new Set(
        currentAgents
          .filter((a) => a.status.installState === "installed")
          .map((a) => a.id)
      );
      const fetched = await fetchLatestAgentVersions(
        BUILTIN_AGENT_PRESETS,
        installedIds
      );
      if (Object.keys(fetched).length > 0) {
        for (const [id, ver] of Object.entries(fetched)) {
          this.latestAgentVersions.set(id, ver);
        }
        this.latestVersionsCheckedAt = Date.now();
        this.persistLatestVersions();
        this.eventBus.emit({
          projectId: "global",
          type: "agent.connection",
          payload: {
            agentId: "global",
            state: "updates_checked",
          },
        });
      }
      return {
        checkedAt: new Date(
          this.latestVersionsCheckedAt || Date.now()
        ).toISOString(),
        versions: Object.fromEntries(this.latestAgentVersions.entries()),
        agents: this.listAgents(),
      };
    })();

    this.checkUpdatesInFlight = task;
    try {
      return await task;
    } finally {
      if (this.checkUpdatesInFlight === task) {
        this.checkUpdatesInFlight = null;
      }
    }
  }

  private async acquireOrConnectClient(params: {
    scope: string;
    agent: AgentDefinition;
    cwd: string;
    env: Record<string, string>;
    secrets: string[];
    callbacks: NonNullable<ConstructorParameters<typeof AcpAgentClient>[0]["callbacks"]>;
  }): Promise<{
    client: AcpAgentClient;
    init: acp.InitializeResponse;
    configSignature: string;
    reused: boolean;
  }> {
    const launch = this.resolveAgentLaunchSpec(params.agent);
    const configSignature = computeAgentConfigSignature(
      {
        command: launch.command,
        args: launch.args,
        version: launch.managed?.version ?? null,
      },
      params.env
    );
    const poolKey = JSON.stringify([params.scope, params.agent.id, params.cwd]);
    const warm = this.warmPool.get(poolKey);

    if (warm) {
      clearTimeout(warm.idleTimer);
      this.warmPool.delete(poolKey);

      if (warm.configSignature === configSignature && warm.client.isConnected) {
        warm.client.setKnownSecrets(params.secrets);
        warm.client.setCallbacks(params.callbacks);
        return {
          client: warm.client,
          init: warm.initResult,
          configSignature,
          reused: true,
        };
      }
      await warm.client.close().catch(() => {});
    }

    const client = new AcpAgentClient({
      command: launch.command,
      args: launch.args,
      cwd: params.cwd,
      env: params.env,
      knownSecrets: params.secrets,
      callbacks: params.callbacks,
    });
    const init = await client.connect();
    return { client, init, configSignature, reused: false };
  }

  private async releaseWarmClient(params: {
    scope: string;
    agentId: string;
    cwd: string;
    configSignature: string;
    client: AcpAgentClient;
    initResult: acp.InitializeResponse | null;
    onIdleSessionUpdate?: (notification: acp.SessionNotification) => void;
  }): Promise<void> {
    if (this.shuttingDown || !params.client.isConnected || !params.initResult) {
      await params.client.close().catch(() => {});
      return;
    }

    const poolKey = JSON.stringify([params.scope, params.agentId, params.cwd]);
    const existing = this.warmPool.get(poolKey);
    if (existing) {
      clearTimeout(existing.idleTimer);
      this.warmPool.delete(poolKey);
      if (existing.client !== params.client) {
        await existing.client.close().catch(() => {});
      }
    }

    // Evict least-recently-used warm client when pool reaches capacity
    while (this.warmPool.size >= MAX_WARM_CLIENTS) {
      let oldest: WarmClientEntry | null = null;
      for (const entry of this.warmPool.values()) {
        if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) {
          oldest = entry;
        }
      }
      if (!oldest) break;
      clearTimeout(oldest.idleTimer);
      this.warmPool.delete(oldest.key);
      await oldest.client.close().catch(() => {});
    }

    params.client.setCallbacks({
      onSessionUpdate: params.onIdleSessionUpdate,
      onDisconnect: () => {
        const cur = this.warmPool.get(poolKey);
        if (cur && cur.client === params.client) {
          clearTimeout(cur.idleTimer);
          this.warmPool.delete(poolKey);
        }
      },
    });

    const idleTimer = setTimeout(() => {
      const cur = this.warmPool.get(poolKey);
      if (cur && cur.client === params.client) {
        this.warmPool.delete(poolKey);
        void cur.client.close().catch(() => {});
      }
    }, WARM_IDLE_TTL_MS);
    if (typeof idleTimer === "object" && "unref" in idleTimer) {
      idleTimer.unref();
    }

    this.warmPool.set(poolKey, {
      key: poolKey,
      agentId: params.agentId,
      cwd: params.cwd,
      configSignature: params.configSignature,
      client: params.client,
      initResult: params.initResult,
      lastUsedAt: Date.now(),
      idleTimer,
    });
  }

  private async evictWarmClientsForAgent(agentId: string): Promise<void> {
    const matches: WarmClientEntry[] = [];
    for (const [key, entry] of this.warmPool.entries()) {
      if (entry.agentId === agentId) {
        clearTimeout(entry.idleTimer);
        this.warmPool.delete(key);
        matches.push(entry);
      }
    }
    await Promise.allSettled(matches.map((e) => e.client.close()));
  }

  private resolveAgentEnv(
    agent: AgentDefinition,
    overrides?: Record<string, string>
  ): { env: Record<string, string>; secrets: string[] } {
    const env: Record<string, string> = {};
    const secrets: string[] = [];
    const envKeys = new Set<string>(Object.keys(agent.envRefs));
    const prefix = `${agent.id}:`;
    for (const storeKey of this.secretStore.keys()) {
      if (storeKey.startsWith(prefix)) {
        envKeys.add(storeKey.slice(prefix.length));
      }
    }

    for (const envKey of envKeys) {
      const mem = this.secretStore.get(`${agent.id}:${envKey}`);
      if (mem) {
        env[envKey] = mem;
        if (/(KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH)/i.test(envKey)) {
          secrets.push(mem);
        }
      }
    }

    if (overrides) {
      for (const [k, v] of Object.entries(overrides)) {
        env[k] = v;
        if (/(KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH)/i.test(k)) {
          secrets.push(v);
        }
      }
    }
    return { env, secrets };
  }

  /**
   * Lightweight `initialize`-only probe that discovers an agent's native ACP `authMethods`,
   * version, and capabilities and persists them to SQLite without marking unauthenticated
   * agents as `verified` or recording noisy errors.
   */
  async probeAgentAuthMetadata(
    agentId: string,
    options?: { force?: boolean }
  ): Promise<AgentWithStatus | null> {
    if (this.shuttingDown) return null;
    const inFlight = this.probeAuthInFlight.get(agentId);
    if (inFlight) return await inFlight;

    let agent: AgentWithStatus;
    try {
      agent = this.getAgent(agentId);
    } catch {
      return null;
    }

    if (agent.status.installState === "not_installed") {
      return agent;
    }
    if (
      !options?.force &&
      (agent.status.protocolVersion !== null ||
        this.probedAuthThisSession.has(agentId))
    ) {
      return agent;
    }

    this.probedAuthThisSession.add(agentId);
    const task = (async (): Promise<AgentWithStatus | null> => {
      const launch = this.resolveAgentLaunchSpec(agent);
      if (launch.command === "npx" || launch.command === "npx.cmd") {
        cleanupBrokenNpxCacheDirs();
      }
      const { env, secrets } = this.resolveAgentEnv(agent);
      const client = new AcpAgentClient({
        command: launch.command,
        args: launch.args,
        cwd: process.cwd(),
        env,
        knownSecrets: secrets,
        initTimeoutMs: launch.command === "npx" ? 120_000 : 25_000,
      });
      try {
        const init = await client.connect();
        if (this.shuttingDown) return null;
        const caps = (init.agentCapabilities ?? {}) as Record<string, unknown>;
        const version = init.agentInfo?.version ?? agent.installedVersion ?? null;
        const authMethods = parseAcpAuthMethods(init);
        const supportsLogout = detectSupportsLogout(caps);
        const initUser =
          extractAcpAuthUser(init) ?? agent.status.authUser ?? null;
        const authMeta: StoredAgentAuthMeta = {
          authMethods,
          supportsLogout,
          authUser: initUser,
          protocolVersion: init.protocolVersion,
        };
        const now = new Date().toISOString();

        this.storage.db
          .update(agentsTable)
          .set({
            installedVersion: version,
            capabilitiesJson: this.packCapabilitiesForAgent(
              agent.id,
              caps,
              authMeta
            ),
            updatedAt: now,
          })
          .where(eq(agentsTable.id, agent.id))
          .run();

        const prevLive = this.runtimeAgentStates.get(agent.id);
        this.runtimeAgentStates.set(agent.id, {
          connectionState: prevLive?.connectionState ?? "disconnected",
          protocolVersion: init.protocolVersion,
          capabilities: caps,
          authMethods,
          supportsLogout,
          authUser: initUser,
          authRequired: prevLive?.authRequired,
          lastError: prevLive?.lastError ?? null,
        });

        this.eventBus.emit({
          projectId: "global",
          type: "agent.connection",
          payload: {
            agentId: agent.id,
            state: "metadata_probed",
            protocolVersion: init.protocolVersion,
            agentInfo: init.agentInfo,
            authMethods,
          },
        });

        return this.getAgent(agent.id);
      } catch {
        // Silent background probe: do not pollute UI with errors for unused catalog agents
        return null;
      } finally {
        await client.close().catch(() => {});
      }
    })();

    this.probeAuthInFlight.set(agentId, task);
    try {
      return await task;
    } finally {
      if (this.probeAuthInFlight.get(agentId) === task) {
        this.probeAuthInFlight.delete(agentId);
      }
    }
  }

  /**
   * Automatically probes ONLY installed agents (local CLI or managed install) whose native ACP
   * `authMethods` haven't been persisted to SQLite yet. NEVER silently downloads uninstalled agents.
   */
  startBackgroundAuthMetadataProbing(options?: { force?: boolean }): void {
    if (this.shuttingDown || this.backgroundProbeRunning) return;
    if (options?.force) {
      this.probedAuthThisSession.clear();
    }
    const candidates = this.listAgents()
      .filter(
        (a) =>
          a.status.installState === "installed" &&
          (options?.force ||
            (a.status.protocolVersion === null &&
              !this.probedAuthThisSession.has(a.id)))
      )
      .map((a) => a.id);

    if (candidates.length === 0) return;

    this.backgroundProbeRunning = true;
    const queue = [...candidates];
    // Run sequentially to avoid concurrent `npx` cache races / partial downloads on Windows
    const worker = async () => {
      while (!this.shuttingDown && queue.length > 0) {
        const nextId = queue.shift();
        if (!nextId) break;
        await this.probeAgentAuthMetadata(nextId, options);
      }
    };

    void worker().finally(() => {
      this.backgroundProbeRunning = false;
    });
  }

  async testAgentConnection(params: {
    agentId: string;
    cwd?: string;
    envOverrides?: Record<string, string>;
  }): Promise<{
    ok: boolean;
    agent: AgentWithStatus;
    initializeResult?: acp.InitializeResponse;
    error?: string;
  }> {
    const agent = this.getAgent(params.agentId);
    const cwd = params.cwd ?? process.cwd();
    const { env, secrets } = this.resolveAgentEnv(agent, params.envOverrides);
    const now = new Date().toISOString();

    this.runtimeAgentStates.set(agent.id, {
      connectionState: "connecting",
      protocolVersion: null,
      capabilities: null,
      authMethods: agent.status.authMethods,
      supportsLogout: agent.status.supportsLogout,
      authUser: agent.status.authUser ?? null,
      lastError: null,
    });

    const launch = this.resolveAgentLaunchSpec(agent);
    let discoveredCommands: SessionAvailableCommand[] = [];
    const client = new AcpAgentClient({
      command: launch.command,
      args: launch.args,
      cwd,
      env,
      knownSecrets: secrets,
      callbacks: {
        onSessionUpdate: (notification) => {
          const update = notification.update as {
            sessionUpdate?: string;
            availableCommands?: unknown;
          };
          if (update.sessionUpdate === "available_commands_update") {
            const parsed = parseAcpAvailableCommands(update.availableCommands);
            if (parsed.length > 0) {
              discoveredCommands = parsed;
            }
          }
        },
      },
    });

    try {
      const init = await client.connect();
      const caps = (init.agentCapabilities ?? {}) as Record<string, unknown>;
      const version =
        launch.managed?.version ??
        init.agentInfo?.version ??
        agent.installedVersion ??
        null;
      const authMethods = parseAcpAuthMethods(init);
      const supportsLogout = detectSupportsLogout(caps);
      const initUser = extractAcpAuthUser(init) ?? agent.status.authUser ?? null;
      const authMeta: StoredAgentAuthMeta = {
        authMethods,
        supportsLogout,
        authUser: initUser,
        protocolVersion: init.protocolVersion,
      };

      // In ACP v1, `initialize` succeeds even before authentication; probe `newSession`
      // so unauthenticated agents (returning -32000 / Authentication required) are NEVER
      // falsely marked as verified / ready.
      try {
        const probeSession = await client.newSession(cwd);
        await client.flushUpdates().catch(() => {});
        const parsedOptions = parseAcpConfigOptions(probeSession.configOptions);
        const parsedModes = parseAcpModes(probeSession.modes);
        this.recordAgentModelContextSizes(
          agent.id,
          (probeSession as { models?: unknown }).models
        );
        const enrichedOptions = this.enrichConfigOptionsWithModelEfforts(
          agent.id,
          parsedOptions
        );
        const prevDefaults = this.agentDefaultSessionStates.get(agent.id);
        const nextCommands =
          discoveredCommands.length > 0
            ? discoveredCommands
            : prevDefaults?.availableCommands;
        if (
          enrichedOptions.length > 0 ||
          parsedModes ||
          (nextCommands && nextCommands.length > 0)
        ) {
          this.agentDefaultSessionStates.set(agent.id, {
            configOptions: enrichedOptions,
            modes: parsedModes,
            ...(nextCommands && nextCommands.length > 0
              ? { availableCommands: nextCommands }
              : {}),
          });
          this.persistAgentSessionDefaults(agent.id);
        }
      } catch (sessErr) {
        const errCode = (sessErr as { code?: unknown } | null)?.code;
        const rawSessMsg =
          sessErr instanceof Error
            ? sessErr.message
            : typeof (sessErr as { message?: unknown } | null)?.message === "string"
              ? String((sessErr as { message: string }).message)
              : String(sessErr);
        const safeSessMsg = redactSecrets(rawSessMsg, secrets);
        const isAuthErr =
          errCode === -32000 ||
          /auth.?required|-32000|unauthenticated|login required|sign in|api.?key|not logged in|unauthorized|\/auth/i.test(
            safeSessMsg
          );

        this.storage.db
          .update(agentsTable)
          .set({
            verification: "unverified",
            installedVersion: version,
            capabilitiesJson: this.packCapabilitiesForAgent(agent.id, caps, authMeta),
            lastTestedAt: now,
            lastError: safeSessMsg,
            updatedAt: now,
          })
          .where(eq(agentsTable.id, agent.id))
          .run();

        this.runtimeAgentStates.set(agent.id, {
          connectionState: isAuthErr ? "disconnected" : "error",
          protocolVersion: init.protocolVersion,
          capabilities: caps,
          authMethods,
          supportsLogout,
          authUser: isAuthErr ? null : initUser,
          authRequired: isAuthErr,
          lastError: safeSessMsg,
        });

        this.eventBus.emit({
          projectId: "global",
          type: "agent.connection",
          payload: {
            agentId: agent.id,
            state: isAuthErr ? "auth_required" : "error",
            protocolVersion: init.protocolVersion,
            agentInfo: init.agentInfo,
            authMethods,
            error: safeSessMsg,
          },
        });

        return {
          ok: false,
          agent: this.getAgent(agent.id),
          initializeResult: init,
          error: isAuthErr
            ? "尚未完成登录鉴权，请先登录或配置凭据后再使用。"
            : safeSessMsg,
        };
      }

      this.storage.db
        .update(agentsTable)
        .set({
          verification: "verified",
          installedVersion: version,
          capabilitiesJson: this.packCapabilitiesForAgent(agent.id, caps, authMeta),
          lastTestedAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agent.id))
        .run();

      this.runtimeAgentStates.set(agent.id, {
        connectionState: "connected",
        protocolVersion: init.protocolVersion,
        capabilities: caps,
        authMethods,
        supportsLogout,
        authUser: initUser,
        authRequired: false,
        lastError: null,
      });

      this.eventBus.emit({
        projectId: "global",
        type: "agent.connection",
        payload: {
          agentId: agent.id,
          state: "connected",
          protocolVersion: init.protocolVersion,
          agentInfo: init.agentInfo,
          authMethods,
        },
      });

      return {
        ok: true,
        agent: this.getAgent(agent.id),
        initializeResult: init,
      };
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        secrets
      );

      this.storage.db
        .update(agentsTable)
        .set({
          verification: "unverified",
          lastTestedAt: now,
          lastError: msg,
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agent.id))
        .run();

      this.runtimeAgentStates.set(agent.id, {
        connectionState: "error",
        protocolVersion: null,
        capabilities: null,
        authMethods: agent.status.authMethods,
        supportsLogout: agent.status.supportsLogout,
        authUser: agent.status.authUser ?? null,
        authRequired: /auth.?required|-32000|unauthenticated|login required/i.test(
          msg
        ),
        lastError: msg,
      });

      this.eventBus.emit({
        projectId: "global",
        type: "agent.connection",
        payload: { agentId: agent.id, state: "error", error: msg },
      });

      return {
        ok: false,
        agent: this.getAgent(agent.id),
        error: msg,
      };
    } finally {
      await client.close();
    }
  }

  async authenticateAgent(params: {
    agentId: string;
    methodId: string;
    cwd?: string;
  }): Promise<{
    ok: boolean;
    agent: AgentWithStatus;
    authUser?: AgentAuthUserInfo | null;
    error?: string;
  }> {
    const agent = this.getAgent(params.agentId);
    const cwd = params.cwd ?? process.cwd();
    const { env, secrets } = this.resolveAgentEnv(agent);
    const now = new Date().toISOString();

    const launch = this.resolveAgentLaunchSpec(agent);
    const client = new AcpAgentClient({
      command: launch.command,
      args: launch.args,
      cwd,
      env,
      knownSecrets: secrets,
      initTimeoutMs: 120_000,
    });

    try {
      const init = await client.connect();
      const caps = (init.agentCapabilities ?? {}) as Record<string, unknown>;
      const authMethods = parseAcpAuthMethods(init);
      const supportsLogout = detectSupportsLogout(caps);

      const authRes = await Promise.race([
        client.authenticate(params.methodId),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new CoreError(
                  "TIMEOUT",
                  "ACP authenticate timed out waiting for login completion (180s)"
                )
              ),
            180_000
          )
        ),
      ]);

      const authUser =
        extractAcpAuthUser(authRes) ??
        extractAcpAuthUser(init) ??
        agent.status.authUser ??
        null;
      const version = init.agentInfo?.version ?? agent.installedVersion ?? null;
      const authMeta: StoredAgentAuthMeta = {
        authMethods,
        supportsLogout,
        authUser,
        protocolVersion: init.protocolVersion,
      };

      this.storage.db
        .update(agentsTable)
        .set({
          verification: "verified",
          installedVersion: version,
          capabilitiesJson: this.packCapabilitiesForAgent(agent.id, caps, authMeta),
          lastTestedAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agent.id))
        .run();

      this.runtimeAgentStates.set(agent.id, {
        connectionState: "connected",
        protocolVersion: init.protocolVersion,
        capabilities: caps,
        authMethods,
        supportsLogout,
        authUser,
        authRequired: false,
        lastError: null,
      });

      void this.evictWarmClientsForAgent(agent.id);

      return {
        ok: true,
        agent: this.getAgent(agent.id),
        authUser,
      };
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        secrets
      );
      this.storage.db
        .update(agentsTable)
        .set({
          lastTestedAt: now,
          lastError: msg,
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agent.id))
        .run();
      return {
        ok: false,
        agent: this.getAgent(agent.id),
        error: msg,
      };
    } finally {
      await client.close();
    }
  }

  private resolveTerminalAuthCommand(
    agent: AgentWithStatus,
    methodId?: string
  ): {
    command: string;
    args: string[];
    extraEnv?: Record<string, string>;
  } {
    const launch = this.resolveAgentLaunchSpec(agent);
    const managed = launch.managed;

    const discovered = methodId
      ? agent.status.authMethods?.find(
          (m) => m.id === methodId && m.type === "terminal"
        )
      : agent.status.authMethods?.find((m) => m.type === "terminal");

    if (discovered) {
      let rawArgs = discovered.args ?? [];
      // Guard against stale kimi-code cached `["--login"]` (kimi-code@2.8.0 requires `login`)
      if (
        agent.id === "kimi-code" &&
        rawArgs.length === 1 &&
        rawArgs[0] === "--login"
      ) {
        rawArgs = ["login"];
      }
      if (managed) {
        return {
          command: managed.executablePath,
          args: [...managed.prefixArgs, ...rawArgs],
          extraEnv: discovered.env,
        };
      }
      if (
        (agent.command === "npx" || agent.command === "npx.cmd") &&
        !rawArgs.some((a) => a.startsWith("@") || a.includes("/"))
      ) {
        const pkgArg = agent.args.find((a) => !a.startsWith("-"));
        return {
          command: agent.command,
          args: pkgArg ? ["-y", pkgArg, ...rawArgs] : rawArgs,
          extraEnv: discovered.env,
        };
      }
      return {
        command: agent.command,
        args: rawArgs,
        extraEnv: discovered.env,
      };
    }

    if (agent.authProfile?.terminalLoginCommand) {
      // Prefer locally installed direct CLI (e.g. `codebuddy`, `codex`, `claude`) when available
      const directBin = agent.detectBinary;
      const directFound = directBin ? resolveExecutable(directBin) : null;
      if (
        directBin &&
        directFound &&
        agent.authProfile.terminalLoginCommand === "npx" &&
        agent.authProfile.terminalLoginArgs
      ) {
        const subArgs = agent.authProfile.terminalLoginArgs.filter(
          (a) => a !== "-y" && !a.startsWith("@") && !a.includes("@")
        );
        return { command: directBin, args: subArgs };
      }
      if (
        managed &&
        (agent.authProfile.terminalLoginCommand === "npx" ||
          !resolveExecutable(agent.authProfile.terminalLoginCommand))
      ) {
        const subArgs =
          agent.authProfile.terminalLoginCommand === "npx"
            ? (agent.authProfile.terminalLoginArgs ?? ["login"]).filter(
                (a) => a !== "-y" && !a.startsWith("@") && !a.includes("@")
              )
            : (agent.authProfile.terminalLoginArgs ?? ["login"]);
        return {
          command: managed.executablePath,
          args: [...managed.prefixArgs, ...subArgs],
        };
      }
      if (
        agent.authProfile.terminalLoginCommand !== "npx" &&
        !resolveExecutable(agent.authProfile.terminalLoginCommand) &&
        agent.command === "npx" &&
        agent.args.length >= 2
      ) {
        const pkgArg = agent.args.find((a) => !a.startsWith("-"));
        if (pkgArg) {
          return {
            command: "npx",
            args: [
              "-y",
              pkgArg,
              ...(agent.authProfile.terminalLoginArgs ?? ["login"]),
            ],
          };
        }
      }
      return {
        command: agent.authProfile.terminalLoginCommand,
        args: agent.authProfile.terminalLoginArgs ?? [],
      };
    }

    if (managed) {
      return {
        command: managed.executablePath,
        args: [...managed.prefixArgs, "login"],
      };
    }
    return { command: agent.command, args: ["login"] };
  }

  launchTerminalAuth(params: {
    agentId: string;
    methodId?: string;
    cwd?: string;
  }): { ok: true; commandDisplay: string } {
    const agent = this.getAgent(params.agentId);
    const cwd = params.cwd ?? process.cwd();
    const { env } = this.resolveAgentEnv(agent);
    const { command, args, extraEnv } = this.resolveTerminalAuthCommand(
      agent,
      params.methodId
    );

    const { commandDisplay } = launchInteractiveTerminal({
      command,
      args,
      cwd,
      env: { ...env, ...(extraEnv ?? {}) },
      title: `CodeTeams — ${agent.name} 登录`,
    });

    return { ok: true, commandDisplay };
  }

  async cancelBrowserAuth(agentId: string): Promise<{ ok: true }> {
    const existing = this.activeBrowserAuthProcs.get(agentId);
    this.activeBrowserAuthProcs.delete(agentId);
    await existing?.cancel();
    return { ok: true };
  }

  respondBrowserAuth(params: { agentId: string; sessionId: string; promptId: string; value: string }): { ok: true } {
    const session = this.activeBrowserAuthProcs.get(params.agentId);
    if (!session) throw new Error("授权会话已结束，请重新发起登录");
    session.respond(params.sessionId, params.promptId, params.value);
    return { ok: true };
  }

  async startBrowserAuth(params: { agentId: string; methodId?: string; cwd?: string }) {
    const agent = this.getAgent(params.agentId);
    const cwd = params.cwd ?? process.cwd();
    const { env, secrets } = this.resolveAgentEnv(agent);
    const { command, args, extraEnv } = adaptAuthLaunch(agent.id, params.methodId, this.resolveTerminalAuthCommand(agent, params.methodId));
    await this.cancelBrowserAuth(agent.id);
    if (command === "npx" || command === "npx.cmd") cleanupBrokenNpxCacheDirs();
    const { argv, resolvedPath } = buildSpawnArgv(command, args);
    if (!resolvedPath && !command.includes("/") && !command.includes("\\")) {
      return { ok: false, status: "failed" as const, error: `未找到「${command}」，请先安装。` };
    }
    const mergedEnv = { ...process.env, ...env, ...(extraEnv ?? {}) };
    const emit = (state: string, payload: Record<string, unknown> = {}) => {
      this.eventBus.emit({ projectId: "global", type: "agent.connection", payload: { agentId: agent.id, state, ...payload } });
    };
    let verifying = false;
    let finished = false;
    let result: { ok: boolean; status: "completed" | "failed"; agent?: AgentWithStatus; error?: string } | null = null;
    let session: AgentAuthSession;
    const verify = async (exited: boolean) => {
      if (finished || this.shuttingDown || this.activeBrowserAuthProcs.get(agent.id) !== session) return;
      if (verifying) return;
      verifying = true;
      try {
        const tested = await this.testAgentConnection({ agentId: agent.id, cwd });
        if (finished || this.activeBrowserAuthProcs.get(agent.id) !== session) return;
        if (tested.ok) {
          finished = true;
          result = { ok: true, status: "completed", agent: tested.agent };
          this.activeBrowserAuthProcs.delete(agent.id);
          emit("auth_completed", { sessionId: session.id });
          await session.cancel();
        } else if (exited) {
          fail(tested.error ?? "登录进程已结束，但连接验证未通过");
        }
      } catch (error) {
        if (exited) fail(error instanceof Error ? error.message : String(error));
      } finally { verifying = false; }
    };
    const fail = (error: string) => {
      if (finished || this.activeBrowserAuthProcs.get(agent.id) !== session) return;
      finished = true;
      result = { ok: false, status: "failed", error };
      this.activeBrowserAuthProcs.delete(agent.id);
      emit("auth_failed", { sessionId: session.id, error });
      void session.cancel();
    };
    try {
      session = new AgentAuthSession({
        agentId: agent.id, argv, cwd,
        env: { ...resolveSystemProxyEnv(mergedEnv), ...mergedEnv }, secrets,
        onProgress: (progress) => {
          if (this.activeBrowserAuthProcs.get(agent.id) === session) emit("auth_pending", { ...progress });
        },
        onSuccess: () => { void verify(false); },
        onTimeout: () => fail("授权已超时，请重新发起登录"),
      });
    } catch (error) {
      return { ok: false, status: "failed" as const, error: error instanceof Error ? error.message : String(error) };
    }
    this.activeBrowserAuthProcs.set(agent.id, session);
    emit("auth_pending", { ...session.progress });
    const completion = session.exited.then(async (exitCode) => {
      if (exitCode === 0) {
        // A success marker may already be verifying while the CLI exits.
        while (verifying && !finished) await new Promise((resolve) => setTimeout(resolve, 50));
        await verify(true);
      } else fail(`官方登录流程异常退出（${exitCode}），请重新登录。`);
      session.dispose();
    }).catch((error) => fail(error instanceof Error ? error.message : String(error)));
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([session.firstProgress, completion, new Promise<void>((resolve) => { waitTimer = setTimeout(resolve, 1500); })]);
    clearTimeout(waitTimer);
    if (result) return result;
    return { ok: true, status: "pending" as const, ...session.progress };
  }

  async logoutAgent(params: {
    agentId: string;
    cwd?: string;
  }): Promise<{ ok: boolean; agent: AgentWithStatus; error?: string }> {
    const agent = this.getAgent(params.agentId);
    const cwd = params.cwd ?? process.cwd();
    const { env, secrets } = this.resolveAgentEnv(agent);
    const now = new Date().toISOString();

    const launch = this.resolveAgentLaunchSpec(agent);
    const client = new AcpAgentClient({
      command: launch.command,
      args: launch.args,
      cwd,
      env,
      knownSecrets: secrets,
    });

    try {
      const init = await client.connect();
      await client.logout();
      const caps = (init.agentCapabilities ?? {}) as Record<string, unknown>;
      const authMeta: StoredAgentAuthMeta = {
        authMethods: parseAcpAuthMethods(init),
        supportsLogout: detectSupportsLogout(caps),
        authUser: null,
        protocolVersion: init.protocolVersion,
      };
      this.storage.db
        .update(agentsTable)
        .set({
          verification: "unverified",
          capabilitiesJson: this.packCapabilitiesForAgent(agent.id, caps, authMeta),
          updatedAt: now,
        })
        .where(eq(agentsTable.id, agent.id))
        .run();
      this.runtimeAgentStates.set(agent.id, {
        connectionState: "disconnected",
        protocolVersion: init.protocolVersion,
        capabilities: caps,
        authMethods: authMeta.authMethods,
        supportsLogout: authMeta.supportsLogout,
        authUser: null,
        authRequired: true,
        lastError: null,
      });
      void this.evictWarmClientsForAgent(agent.id);
      return { ok: true, agent: this.getAgent(agent.id) };
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        secrets
      );
      return { ok: false, agent: this.getAgent(agent.id), error: msg };
    } finally {
      await client.close();
    }
  }

  private hydrateAgent(row: typeof agentsTable.$inferSelect): AgentWithStatus {
    const preset = PRESET_BY_ID.get(row.id);
    const def: AgentDefinition = {
      id: row.id,
      name: row.name,
      vendor: row.vendor,
      officialUrl: row.officialUrl,
      logoAssetId: row.logoAssetId,
      source: row.source as AgentDefinition["source"],
      registryId: row.registryId,
      transport: "stdio",
      command: row.command,
      args: JSON.parse(row.argsJson) as string[],
      envRefs: JSON.parse(row.envRefsJson) as Record<string, string>,
      pinnedVersion: row.pinnedVersion ?? undefined,
      installedVersion: row.installedVersion ?? undefined,
      verification: row.verification as AgentDefinition["verification"],
      automationPolicy: row.automationPolicy as AgentDefinition["automationPolicy"],
      automationNote: row.automationNote ?? undefined,
      description: row.description ?? undefined,
      installCommandHint: row.installCommandHint ?? undefined,
      detectBinary: row.detectBinary ?? undefined,
      authProfile: preset?.authProfile,
      custom: row.isCustom === 1,
    };

    const { capabilities: storedCaps, authMeta } = unpackStoredCapabilities(
      row.capabilitiesJson
    );
    const live = this.runtimeAgentStates.get(row.id);

    // Zero-auto-download detection:
    // 1) Check CodeTeams-managed installation (<userDataDir>/managed-agents/<id>)
    // 2) Check local CLI on PATH (detectBinary or non-npx command)
    // 3) Otherwise report `not_installed` (never pretend uninstalled `npx` presets are installed!)
    let installState: AgentWithStatus["status"]["installState"] = "not_installed";
    let installSource: "local" | "managed" | null = null;
    let resolvedExecutable: string | null = null;
    let managedVersion: string | null = null;

    if (def.custom) {
      const detected = detectAgentInstallation(def);
      installState = detected.installState;
      resolvedExecutable = detected.resolvedExecutable;
      installSource = installState === "installed" ? "local" : null;
    } else {
      const managed = detectManagedInstall(
        this.storage.paths.userDataDir,
        def.id
      );
      if (managed) {
        installState = "installed";
        installSource = "managed";
        resolvedExecutable = managed.executablePath;
        managedVersion = managed.version;
      } else {
        const directBin = def.detectBinary
          ? resolveExecutable(def.detectBinary)
          : def.command !== "npx" && def.command !== "npx.cmd"
            ? resolveExecutable(def.command)
            : null;
        if (directBin) {
          installState = "installed";
          installSource = "local";
          resolvedExecutable = directBin;
        } else {
          installState = "not_installed";
          installSource = null;
          resolvedExecutable = null;
        }
      }
    }

    if (managedVersion) {
      def.installedVersion = managedVersion;
    }

    const latestVersion = this.latestAgentVersions.get(def.id) ?? null;
    const currentVersion = def.installedVersion ?? def.pinnedVersion ?? null;
    const updateAvailable =
      installState === "installed" &&
      Boolean(
        latestVersion &&
          currentVersion &&
          isNewerVersion(latestVersion, currentVersion)
      );
    const canAutoInstall = !def.custom && canAutoInstallAgent(def.id);

    const mergedCaps = live?.capabilities ?? storedCaps;
    const authMethods = live?.authMethods ?? authMeta.authMethods;
    const supportsLogout =
      live?.supportsLogout ??
      authMeta.supportsLogout ??
      detectSupportsLogout(mergedCaps);
    const authUser =
      live?.authUser !== undefined ? live.authUser : authMeta.authUser ?? null;

    // Inspect env key sources (session memory vs OS process.env vs unset)
    const trackedEnvKeys = new Set<string>(Object.keys(def.envRefs));
    for (const hint of def.authProfile?.envKeyHints ?? []) {
      trackedEnvKeys.add(hint.key);
    }
    const secretPrefix = `${def.id}:`;
    for (const storeKey of this.secretStore.keys()) {
      if (storeKey.startsWith(secretPrefix)) {
        trackedEnvKeys.add(storeKey.slice(secretPrefix.length));
      }
    }
    const envStatuses: Record<string, AgentEnvSource> = {};
    for (const key of trackedEnvKeys) {
      if (this.secretStore.get(`${def.id}:${key}`)) {
        envStatuses[key] = "session";
      } else if (process.env[key] && process.env[key]!.trim().length > 0) {
        envStatuses[key] = "system";
      } else {
        envStatuses[key] = "unset";
      }
    }

    const lastError = live?.lastError ?? row.lastError;
    const authRequired =
      live?.authRequired ??
      Boolean(
        lastError &&
          /auth.?required|-32000|unauthenticated|login required|sign in|api.?key|not logged in|unauthorized|\/auth/i.test(
            lastError
          )
      );

    const status = buildDefaultRuntimeStatus(def, {
      installState,
      installSource,
      resolvedExecutable,
      latestVersion,
      updateAvailable,
      canAutoInstall,
      connectionState: live?.connectionState ?? "disconnected",
      lastTestedAt: row.lastTestedAt,
      lastError,
      protocolVersion: live?.protocolVersion ?? authMeta.protocolVersion ?? null,
      capabilities: mergedCaps,
      authMethods,
      supportsLogout,
      authUser,
      envStatuses,
      authState:
        def.automationPolicy === "restricted"
          ? "restricted"
          : authRequired
            ? "auth_required"
            : row.verification === "verified" && !lastError
              ? "ready"
              : "unknown",
    });

    return {
      ...def,
      supportsLoadSession: Boolean(mergedCaps?.loadSession),
      status,
    };
  }

  // =========================================================================
  // Workflows
  // =========================================================================

  listWorkflows(projectId?: string): WorkflowRecord[] {
    const rows = this.storage.db
      .select()
      .from(workflowsTable)
      .orderBy(desc(workflowsTable.updatedAt))
      .all();

    const filtered = projectId
      ? rows.filter((r) => r.projectId === null || r.projectId === projectId)
      : rows;

    return filtered.map((r) => this.hydrateWorkflow(r));
  }

  getWorkflow(workflowId: string): WorkflowRecord {
    const row = this.storage.db
      .select()
      .from(workflowsTable)
      .where(eq(workflowsTable.id, workflowId))
      .get();
    if (!row) {
      throw new CoreError("NOT_FOUND", `Workflow "${workflowId}" not found`);
    }
    return this.hydrateWorkflow(row);
  }

  validateWorkflow(definition: unknown, requireNonEmpty = false) {
    const known = new Set(this.listAgents().map((a) => a.id));
    return validateWorkflowDefinition(definition, known, { requireNonEmpty });
  }

  saveWorkflow(input: {
    id?: string;
    projectId?: string | null;
    name: string;
    description?: WorkflowDefinition["description"];
    mode?: WorkflowDefinition["mode"];
    lead?: WorkflowDefinition["lead"];
    members?: WorkflowDefinition["members"];
    completionRules?: WorkflowDefinition["completionRules"];
    executionPolicy?: WorkflowDefinition["executionPolicy"];
    steps: WorkflowDefinition["steps"];
    edges?: WorkflowDefinition["edges"];
  }): WorkflowRecord {
    const id = input.id?.trim() || randomUUID();
    const known = new Set(this.listAgents().map((a) => a.id));
    const def: WorkflowDefinition = assertValidWorkflow(
      {
        schemaVersion: 1,
        id,
        name: input.name.trim(),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.lead !== undefined ? { lead: input.lead } : {}),
        ...(input.members !== undefined ? { members: input.members } : {}),
        ...(input.completionRules !== undefined
          ? { completionRules: input.completionRules }
          : {}),
        ...(input.executionPolicy !== undefined
          ? { executionPolicy: input.executionPolicy }
          : {}),
        steps: input.steps,
        ...(input.edges !== undefined ? { edges: input.edges } : {}),
      },
      known,
      { requireNonEmpty: false }
    );

    const now = new Date().toISOString();
    const existing = this.storage.db
      .select()
      .from(workflowsTable)
      .where(eq(workflowsTable.id, id))
      .get();

    const nextVersion = existing ? existing.currentVersion + 1 : 1;
    const versionId = randomUUID();

    this.storage.sqlite.transaction(() => {
      if (!existing) {
        this.storage.db
          .insert(workflowsTable)
          .values({
            id,
            projectId: input.projectId ?? null,
            name: def.name,
            currentVersion: nextVersion,
            latestVersionId: versionId,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      } else {
        this.storage.db
          .update(workflowsTable)
          .set({
            name: def.name,
            currentVersion: nextVersion,
            latestVersionId: versionId,
            updatedAt: now,
          })
          .where(eq(workflowsTable.id, id))
          .run();
      }

      this.storage.db
        .insert(workflowVersionsTable)
        .values({
          id: versionId,
          workflowId: id,
          version: nextVersion,
          definitionJson: JSON.stringify(def),
          createdAt: now,
        })
        .run();
    })();

    return this.getWorkflow(id);
  }

  deleteWorkflow(workflowId: string): { deleted: true } {
    this.getWorkflow(workflowId);
    this.storage.db
      .delete(workflowsTable)
      .where(eq(workflowsTable.id, workflowId))
      .run();
    return { deleted: true };
  }

  private hydrateWorkflow(
    row: typeof workflowsTable.$inferSelect
  ): WorkflowRecord {
    const ver = this.storage.db
      .select()
      .from(workflowVersionsTable)
      .where(eq(workflowVersionsTable.id, row.latestVersionId))
      .get();

    const definition: WorkflowDefinition = ver
      ? (JSON.parse(ver.definitionJson) as WorkflowDefinition)
      : { schemaVersion: 1, id: row.id, name: row.name, steps: [] };

    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      currentVersion: row.currentVersion,
      latestVersionId: row.latestVersionId,
      definition,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // =========================================================================
  // Conversations & Messages
  // =========================================================================

  listConversations(params?: {
    projectId?: string;
    includeArchived?: boolean;
    search?: string;
  }): Conversation[] {
    const conditions = [];
    if (params?.projectId) {
      conditions.push(eq(conversationsTable.projectId, params.projectId));
    }
    if (!params?.includeArchived) {
      conditions.push(isNull(conversationsTable.archivedAt));
    }

    const rows =
      conditions.length > 0
        ? this.storage.db
            .select()
            .from(conversationsTable)
            .where(and(...conditions))
            .orderBy(desc(conversationsTable.updatedAt))
            .all()
        : this.storage.db
            .select()
            .from(conversationsTable)
            .orderBy(desc(conversationsTable.updatedAt))
            .all();

    let list = rows.map((r) => this.hydrateConversation(r));
    if (params?.search?.trim()) {
      const q = params.search.trim().toLowerCase();
      list = list.filter((c) => c.title.toLowerCase().includes(q));
    }
    return list;
  }

  createConversation(input: {
    projectId: string;
    title?: string;
    mode: "single" | "workflow";
    agentId?: string;
    workflowId?: string;
  }): Conversation {
    this.getProject(input.projectId);
    if (input.agentId) this.getAgent(input.agentId);
    if (input.workflowId) this.getWorkflow(input.workflowId);

    const id = randomUUID();
    const now = new Date().toISOString();
    const title = input.title?.trim() || "New conversation";

    this.storage.db
      .insert(conversationsTable)
      .values({
        id,
        projectId: input.projectId,
        title,
        mode: input.mode,
        agentId: input.agentId ?? null,
        workflowId: input.workflowId ?? null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      })
      .run();

    return this.getConversationSummary(id);
  }

  getConversationSummary(conversationId: string): Conversation {
    const row = this.storage.db
      .select()
      .from(conversationsTable)
      .where(eq(conversationsTable.id, conversationId))
      .get();
    if (!row) {
      throw new CoreError(
        "NOT_FOUND",
        `Conversation "${conversationId}" not found`
      );
    }
    return this.hydrateConversation(row);
  }

  listCliHistoryAdapters() {
    const defaults = cliHistoryAdapters();
    return [...defaults, ...this.listAgents().filter(a => !defaults.some(d => d.agentId === a.id)).map(a => ({
      agentId: a.id, name: a.name, exportFormats: ["json", "jsonl", "text"], nativeStatus: "requires_probe" as const,
    }))];
  }

  private async withCliHistoryClient<T>(projectId: string, agentId: string, callback: (client: AcpAgentClient, configDigest: string, cwd: string, secrets: string[]) => Promise<T>): Promise<T> {
    const project = this.getProject(projectId), agent = this.getAgent(agentId);
    const launch = this.resolveAgentLaunchSpec(agent), { env, secrets } = this.resolveAgentEnv(agent);
    const configSignature = computeAgentConfigSignature({ command: launch.command, args: launch.args, version: launch.managed?.version ?? null }, env);
    const configDigest = createHash("sha256").update(JSON.stringify({ launch: configSignature, permission: "ask" })).digest("hex");
    const client = new AcpAgentClient({ command: launch.command, args: launch.args, cwd: project.canonicalPath, env, knownSecrets: secrets,
      callbacks: { onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }) } });
    client.setReadOnly(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (async () => { await client.connect(); return callback(client, configDigest, project.canonicalPath, secrets); })(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("CLI history request timed out.")), 30_000); }),
      ]);
    } finally { clearTimeout(timer); await client.close(); }
  }

  async discoverCliHistory(input: { projectId: string; agentId: string; cursor?: string }) {
    return this.withCliHistoryClient(input.projectId, input.agentId, async (client, _, cwd, secrets) => {
      const page = client.supportsListSessions ? await client.listSessions(cwd, input.cursor) : { sessions: [] };
      return { agentId: input.agentId, runtimeVersion: client.initializeResult?.agentInfo?.version ?? null,
        canList: client.supportsListSessions, canLoad: client.supportsLoadSession,
        sessions: page.sessions.filter(session => {
          try { return canonicalizeWorkspacePath(session.cwd) === canonicalizeWorkspacePath(cwd) && !session.additionalDirectories?.length; } catch { return false; }
        }).map(session => ({ sessionId: session.sessionId, cwd: session.cwd, title: session.title ? redactSecrets(session.title, secrets) : null, updatedAt: session.updatedAt })),
        nextCursor: page.nextCursor };
    });
  }

  previewCliHistoryExport(input: { projectId: string; agentId: string; sourceLabel: string; content: string; format: "json" | "jsonl" | "text" }) {
    this.getProject(input.projectId);
    const { secrets } = this.resolveAgentEnv(this.getAgent(input.agentId));
    const parsed = parseCliHistory(input.agentId, input.content, input.format);
    return this.cliHistoryImporter.prepare({ ...input, ...parsed, fingerprint: historyFingerprint(input.content) }, secrets);
  }

  async previewCliNativeHistory(input: { projectId: string; agentId: string; sessionId: string; cursor?: string }) {
    const owner = `history-${randomUUID()}`;
    this.workspace.acquireLock(input.projectId, owner);
    try {
      return await this.withCliHistoryClient(input.projectId, input.agentId, async (client, configDigest, cwd, secrets) => {
        if (!client.supportsListSessions || !client.supportsLoadSession) throw new Error("Native history requires advertised session/list and session/load capabilities. Use an exported transcript instead.");
        const page = await client.listSessions(cwd, input.cursor);
        const selected = page.sessions.find(s => s.sessionId === input.sessionId);
        if (!selected || canonicalizeWorkspacePath(selected.cwd) !== canonicalizeWorkspacePath(cwd) || selected.additionalDirectories?.length)
          throw new Error("Selected CLI session does not belong to this project workspace.");
        const before = captureWorkspaceManifest(cwd).snapshotRef;
        const messages: CliHistoryMessage[] = [];
        let size = 0, overflow = false, ignoredRecords = 0, lastKey: string | undefined;
        client.setCallbacks({
          onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }),
          onSessionUpdate: notification => {
            if (notification.sessionId !== input.sessionId) return;
            const update = notification.update;
            if ((update.sessionUpdate !== "user_message_chunk" && update.sessionUpdate !== "agent_message_chunk") || update.content.type !== "text") { ignoredRecords++; return; }
            size += Buffer.byteLength(update.content.text);
            if (size > 10 * 1024 * 1024 || messages.length >= 5000) { overflow = true; return; }
            const role = update.sessionUpdate === "user_message_chunk" ? "user" : "assistant";
            const key = (update as { messageId?: string }).messageId;
            if (messages.at(-1)?.role === role && key === lastKey) messages.at(-1)!.content += update.content.text;
            else messages.push({ role, content: update.content.text });
            lastKey = key;
          },
        });
        await client.loadSession(input.sessionId, cwd);
        await client.flushUpdates();
        if (overflow) throw new Error("Native history exceeds the import limit; select a smaller export.");
        if (captureWorkspaceManifest(cwd).snapshotRef !== before) throw new Error("Workspace changed while loading history. Import was stopped.");
        return this.cliHistoryImporter.prepare({ projectId: input.projectId, agentId: input.agentId,
          sourceLabel: selected.title || `${input.agentId}: ${input.sessionId}`, fingerprint: historyFingerprint(`native:${input.sessionId}`),
          messages: messages.filter(m => m.content.trim()), ignoredRecords,
          native: { sessionId: input.sessionId, cwd, configDigest, runtimeVersion: client.initializeResult?.agentInfo?.version ?? null } }, secrets);
      });
    } finally { this.workspace.releaseLock(input.projectId, owner); }
  }

  commitCliHistory(token: string, mode: "background" | "native") {
    const id = this.cliHistoryImporter.commit(token, mode);
    const conversation = this.getConversationSummary(id);
    this.eventBus.emit({ projectId: conversation.projectId, conversationId: id, type: "conversation.updated", payload: { conversationId: id } });
    return conversation;
  }

  discardCliHistory(token: string) { this.cliHistoryImporter.discard(token); return { ok: true }; }

  getWorkingState(conversationId: string, version?: number) {
    return new WorkingStateStore(this.storage).get(conversationId, version);
  }

  updateWorkingState(input: Parameters<WorkingStateStore["apply"]>[0]) {
    const state = new WorkingStateStore(this.storage).apply(input);
    this.team.invalidateWorkingState(input.conversationId, state.version);
    return state;
  }

  getConversationDetail(conversationId: string): {
    conversation: Conversation;
    messages: Message[];
    sessions: AgentSession[];
    runs: WorkflowRun[];
    pendingPermissions: PermissionRequest[];
    activeTurn: ActiveChatTurn | null;
    sessionState: ConversationSessionState | null;
    contextDelivery: ContextDeliveryView | null;
  } {
    const conversation = this.getConversationSummary(conversationId);
    const messages = this.listMessages(conversationId);
    const sessionRows = this.storage.db
      .select()
      .from(agentSessionsTable)
      .where(eq(agentSessionsTable.conversationId, conversationId))
      .orderBy(asc(agentSessionsTable.createdAt))
      .all();

    const sessions: AgentSession[] = sessionRows.map((s) => ({
      id: s.id,
      conversationId: s.conversationId,
      nodeRunId: s.nodeRunId,
      agentId: s.agentId,
      providerSessionId: s.providerSessionId,
      generation: s.generation,
      configDigest: s.configDigest,
      recoveryMode: s.recoveryMode,
      cwd: s.cwd,
      runtimeVersion: s.runtimeVersion,
      canLoadSession: s.canLoadSession === 1,
      state: s.state as AgentSession["state"],
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }));

    const runs = this.listRuns({ conversationId });
    const pendingPermissions = this.permissions.listPending({ conversationId });
    const activeTurn = conversation.activeTurn ?? null;

    let sessionState = this.conversationSessionStates.get(conversationId) ?? null;
    if (!sessionState && conversation.mode === "single" && conversation.agentId) {
      // Restore latest persisted sessionState (including real context usage) from SQLite events
      const recentUpdated = this.storage.db
        .select({ payloadJson: eventsTable.payloadJson })
        .from(eventsTable)
        .where(
          and(
            eq(eventsTable.conversationId, conversationId),
            eq(eventsTable.type, "conversation.updated")
          )
        )
        .orderBy(desc(eventsTable.seq))
        .limit(20)
        .all();
      for (const row of recentUpdated) {
        try {
          const payload = JSON.parse(row.payloadJson) as {
            sessionState?: ConversationSessionState;
          };
          if (payload?.sessionState && typeof payload.sessionState === "object") {
            const restored = payload.sessionState;
            const defaults = this.agentDefaultSessionStates.get(
              conversation.agentId
            );
            const rawRestoredOpts =
              Array.isArray(restored.configOptions) &&
              restored.configOptions.length > 0
                ? restored.configOptions
                : defaults?.configOptions ?? [];
            const restoredCommands =
              Array.isArray(restored.availableCommands) &&
              restored.availableCommands.length > 0
                ? restored.availableCommands
                : defaults?.availableCommands;
            sessionState = {
              configOptions: this.enrichConfigOptionsWithModelEfforts(
                conversation.agentId,
                rawRestoredOpts
              ),
              modes: restored.modes ?? defaults?.modes ?? null,
              usage: restored.usage ?? null,
              ...(restoredCommands && restoredCommands.length > 0
                ? { availableCommands: restoredCommands }
                : {}),
            };
            this.conversationSessionStates.set(conversationId, sessionState);
            break;
          }
        } catch {
          // Ignore malformed event payload
        }
      }
    }
    if (!sessionState && conversation.mode === "single" && conversation.agentId) {
      const defaults = this.agentDefaultSessionStates.get(conversation.agentId);
      if (defaults) {
        const pendingOpts = this.pendingSessionOptions.get(conversationId);
        const pendingMode = this.pendingSessionModes.get(conversationId);
        sessionState = {
          configOptions: this.enrichConfigOptionsWithModelEfforts(
            conversation.agentId,
            defaults.configOptions.map((opt) =>
              pendingOpts?.has(opt.id)
                ? { ...opt, currentValue: pendingOpts.get(opt.id)! }
                : opt
            )
          ),
          modes: defaults.modes
            ? {
                ...defaults.modes,
                currentModeId: pendingMode ?? defaults.modes.currentModeId,
              }
            : null,
          usage: null,
          ...(defaults.availableCommands && defaults.availableCommands.length > 0
            ? { availableCommands: defaults.availableCommands }
            : {}),
        };
      }
    }

    return {
      conversation,
      messages,
      sessions,
      runs,
      pendingPermissions,
      activeTurn,
      sessionState,
      contextDelivery: new ExecutionContextStore(this.storage).latest(conversationId),
    };
  }

  private recordConversationSessionState(params: {
    conversationId: string;
    projectId: string;
    agentId: string;
    configOptions?: SessionConfigOptionInfo[];
    modes?: ConversationSessionState["modes"];
    usage?: SessionContextUsage | null;
    availableCommands?: SessionAvailableCommand[];
    emitEvent?: boolean;
  }): ConversationSessionState {
    const prev = this.conversationSessionStates.get(params.conversationId);
    const prevDefaults = this.agentDefaultSessionStates.get(params.agentId);
    const rawConfigOptions =
      params.configOptions !== undefined
        ? params.configOptions
        : prev?.configOptions ?? [];
    const nextCommands =
      params.availableCommands !== undefined
        ? params.availableCommands
        : prev?.availableCommands ?? prevDefaults?.availableCommands;
    const next: ConversationSessionState = {
      configOptions: this.enrichConfigOptionsWithModelEfforts(
        params.agentId,
        rawConfigOptions
      ),
      modes: params.modes !== undefined ? params.modes : prev?.modes ?? null,
      usage: params.usage !== undefined ? params.usage : prev?.usage ?? null,
      ...(nextCommands && nextCommands.length > 0
        ? { availableCommands: nextCommands }
        : {}),
    };
    this.conversationSessionStates.set(params.conversationId, next);
    if (
      next.configOptions.length > 0 ||
      next.modes ||
      (next.availableCommands && next.availableCommands.length > 0)
    ) {
      this.agentDefaultSessionStates.set(params.agentId, {
        configOptions: next.configOptions,
        modes: next.modes,
        ...(next.availableCommands && next.availableCommands.length > 0
          ? { availableCommands: next.availableCommands }
          : {}),
      });
      this.persistAgentSessionDefaults(params.agentId);
    }
    if (params.emitEvent !== false) {
      this.eventBus.emit({
        projectId: params.projectId,
        conversationId: params.conversationId,
        type: "conversation.updated",
        payload: {
          conversationId: params.conversationId,
          sessionState: next,
        },
      });
    }
    return next;
  }

  private getActiveAcpModeValue(conversationId: string): string | null {
    const pendingOpts = this.pendingSessionOptions.get(conversationId);
    if (pendingOpts) {
      const pendingModeVal = pendingOpts.get("mode");
      if (typeof pendingModeVal === "string" && pendingModeVal) {
        return pendingModeVal;
      }
    }
    const pendingMode = this.pendingSessionModes.get(conversationId);
    if (pendingMode) return pendingMode;

    const state = this.conversationSessionStates.get(conversationId);
    if (!state) return null;
    const modeOpt = state.configOptions.find(
      (o) => (o.category === "mode" || o.id === "mode") && o.type === "select"
    );
    if (modeOpt && typeof modeOpt.currentValue === "string" && modeOpt.currentValue) {
      return modeOpt.currentValue;
    }
    if (state.modes?.currentModeId) {
      return state.modes.currentModeId;
    }
    return null;
  }

  private resolveEffectiveAutoApprove(
    conversationId: string,
    fallbackPermissionMode?: "ask" | "full_access"
  ): boolean {
    const activeAcpMode = this.getActiveAcpModeValue(conversationId);
    if (activeAcpMode) {
      return isAcpFullAccessModeValue(activeAcpMode);
    }
    const perm =
      this.conversationPermissionModes.get(conversationId) ??
      fallbackPermissionMode ??
      "ask";
    return perm === "full_access";
  }

  async setConversationSessionOption(params: {
    conversationId: string;
    configId: string;
    value: string | boolean;
  }): Promise<{ ok: true; sessionState: ConversationSessionState | null }> {
    const conv = this.getConversationSummary(params.conversationId);
    let pending = this.pendingSessionOptions.get(conv.id);
    if (!pending) {
      pending = new Map();
      this.pendingSessionOptions.set(conv.id, pending);
    }
    pending.set(params.configId, params.value);

    const curBefore =
      this.conversationSessionStates.get(conv.id) ??
      (conv.agentId
        ? (() => {
            const d = this.agentDefaultSessionStates.get(conv.agentId);
            return d ? { ...d, usage: null } : null;
          })()
        : null);
    const targetOptBefore = curBefore?.configOptions.find(
      (o) => o.id === params.configId
    );
    const isModeOption =
      typeof params.value === "string" &&
      (params.configId === "mode" || targetOptBefore?.category === "mode");
    if (isModeOption && typeof params.value === "string") {
      this.pendingSessionModes.set(conv.id, params.value);
      this.conversationPermissionModes.set(
        conv.id,
        isAcpFullAccessModeValue(params.value) ? "full_access" : "ask"
      );
    }

    const live = this.liveChatClients.get(conv.id);
    if (live && live.client.isConnected) {
      const res = await live.client.setConfigOption(
        live.providerSessionId,
        params.configId,
        params.value
      );
      const updatedOptions = parseAcpConfigOptions(
        (res as { configOptions?: unknown } | undefined)?.configOptions
      );
      const cur = this.conversationSessionStates.get(conv.id) ?? curBefore;
      const nextOptions =
        updatedOptions.length > 0
          ? updatedOptions
          : (cur?.configOptions ?? []).map((opt) =>
              opt.id === params.configId
                ? { ...opt, currentValue: params.value }
                : opt
            );
      const syncedModes =
        isModeOption &&
        typeof params.value === "string" &&
        cur?.modes
          ? { ...cur.modes, currentModeId: params.value }
          : cur?.modes;
      const sessionState = this.recordConversationSessionState({
        conversationId: conv.id,
        projectId: conv.projectId,
        agentId: live.agentId,
        configOptions: nextOptions,
        ...(syncedModes !== undefined ? { modes: syncedModes } : {}),
      });
      return { ok: true, sessionState };
    }

    if (curBefore && conv.agentId) {
      const syncedModes =
        isModeOption &&
        typeof params.value === "string" &&
        curBefore.modes
          ? { ...curBefore.modes, currentModeId: params.value }
          : curBefore.modes;
      const sessionState = this.recordConversationSessionState({
        conversationId: conv.id,
        projectId: conv.projectId,
        agentId: conv.agentId,
        configOptions: curBefore.configOptions.map((opt) =>
          opt.id === params.configId
            ? { ...opt, currentValue: params.value }
            : opt
        ),
        modes: syncedModes,
      });
      return { ok: true, sessionState };
    }
    return { ok: true, sessionState: null };
  }

  async setConversationSessionMode(params: {
    conversationId: string;
    modeId: string;
  }): Promise<{ ok: true; sessionState: ConversationSessionState | null }> {
    const conv = this.getConversationSummary(params.conversationId);
    this.pendingSessionModes.set(conv.id, params.modeId);
    this.conversationPermissionModes.set(
      conv.id,
      isAcpFullAccessModeValue(params.modeId) ? "full_access" : "ask"
    );

    const live = this.liveChatClients.get(conv.id);
    if (live && live.client.isConnected) {
      await live.client.setSessionMode(live.providerSessionId, params.modeId);
    }

    const cur =
      this.conversationSessionStates.get(conv.id) ??
      (conv.agentId
        ? (() => {
            const d = this.agentDefaultSessionStates.get(conv.agentId);
            return d ? { ...d, usage: null } : null;
          })()
        : null);
    if (cur && conv.agentId) {
      const nextConfigOptions = cur.configOptions.map((opt) =>
        (opt.category === "mode" || opt.id === "mode") && opt.type === "select"
          ? { ...opt, currentValue: params.modeId }
          : opt
      );
      const sessionState = this.recordConversationSessionState({
        conversationId: conv.id,
        projectId: conv.projectId,
        agentId: conv.agentId,
        configOptions: nextConfigOptions,
        ...(cur.modes
          ? {
              modes: {
                ...cur.modes,
                currentModeId: params.modeId,
              },
            }
          : {}),
      });
      return { ok: true, sessionState };
    }
    return { ok: true, sessionState: null };
  }

  /**
   * Proactively warms up (or attaches to) the ACP session for a single-agent conversation
   * so the composer can immediately display real ACP models, reasoning efforts, modes,
   * and context usage before the user sends a message.
   */
  async prepareConversationSession(
    conversationId: string,
    agentIdOverride?: string
  ): Promise<{ ok: boolean; sessionState: ConversationSessionState | null; error?: string }> {
    const conv = this.getConversationSummary(conversationId);
    const effectiveAgentId = agentIdOverride ?? conv.agentId;
    if (!effectiveAgentId) {
      return { ok: true, sessionState: null };
    }

    const existingState = this.conversationSessionStates.get(conv.id);
    const existingLive = this.liveChatClients.get(conv.id);
    if (
      existingLive &&
      existingLive.client.isConnected &&
      existingLive.agentId === effectiveAgentId &&
      existingState
    ) {
      return { ok: true, sessionState: existingState };
    }

    if (this.busyConversations.has(conv.id)) {
      return { ok: true, sessionState: existingState ?? null };
    }

    const inFlight = this.prepareSessionInFlight.get(conv.id);
    if (inFlight) {
      try {
        const state = await inFlight;
        return { ok: true, sessionState: state };
      } catch (err) {
        return {
          ok: false,
          sessionState: this.conversationSessionStates.get(conv.id) ?? null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (existingLive && existingLive.agentId !== effectiveAgentId) {
      await existingLive.client.close().catch(() => {});
      this.liveChatClients.delete(conv.id);
      this.conversationSessionStates.delete(conv.id);
    }

    const project = this.getProject(conv.projectId);
    const agent = this.getAgent(effectiveAgentId);
    const { env, secrets } = this.resolveAgentEnv(agent);

    const task = (async (): Promise<ConversationSessionState | null> => {
      let resolveCommandsArrived: (() => void) | null = null;
      const commandsArrivedPromise = new Promise<void>((resolve) => {
        resolveCommandsArrived = resolve;
      });
      let receivedCommandsDuringPrepare = false;

      const idleCallbacks: NonNullable<
        ConstructorParameters<typeof AcpAgentClient>[0]["callbacks"]
      > = {
        onSessionUpdate: (notification) => {
          const update = notification.update;
          if (update.sessionUpdate === "available_commands_update") {
            const parsed = parseAcpAvailableCommands(
              (update as { availableCommands?: unknown }).availableCommands
            );
            if (parsed.length > 0) {
              receivedCommandsDuringPrepare = true;
              resolveCommandsArrived?.();
            }
            this.recordConversationSessionState({
              conversationId: conv.id,
              projectId: project.id,
              agentId: agent.id,
              availableCommands: parsed,
            });
          } else if (update.sessionUpdate === "config_option_update") {
            this.recordConversationSessionState({
              conversationId: conv.id,
              projectId: project.id,
              agentId: agent.id,
              configOptions: parseAcpConfigOptions(update.configOptions),
            });
          } else if (update.sessionUpdate === "current_mode_update") {
            const prev = this.conversationSessionStates.get(conv.id);
            if (prev?.modes) {
              this.recordConversationSessionState({
                conversationId: conv.id,
                projectId: project.id,
                agentId: agent.id,
                modes: { ...prev.modes, currentModeId: update.currentModeId },
              });
            }
          } else if (update.sessionUpdate === "usage_update") {
            const curState = this.conversationSessionStates.get(conv.id);
            const prevUsage = curState?.usage;
            const resolvedSize =
              typeof update.size === "number" && update.size > 0
                ? update.size
                : prevUsage?.size ??
                  this.resolveModelContextSize(agent.id, curState) ??
                  null;
            this.recordConversationSessionState({
              conversationId: conv.id,
              projectId: project.id,
              agentId: agent.id,
              usage: {
                ...prevUsage,
                used: update.used,
                size: resolvedSize,
                ...(update.cost
                  ? {
                      costAmount: update.cost.amount,
                      costCurrency: update.cost.currency,
                    }
                  : {}),
                updatedAt: new Date().toISOString(),
              },
            });
          }
        },
        onDisconnect: () => {
          const cur = this.liveChatClients.get(conv.id);
          if (cur && !cur.client.isConnected) {
            this.liveChatClients.delete(conv.id);
          }
        },
      };

      const acquired = await this.acquireOrConnectClient({
        agent,
        cwd: project.canonicalPath,
        scope: `chat:${conv.id}`,
        env,
        secrets,
        callbacks: idleCallbacks,
      });
      const client = acquired.client;
      const init = acquired.init;
      const now = new Date().toISOString();

      const contextStore = new ExecutionContextStore(this.storage);
      const executionDigest = createHash("sha256").update(JSON.stringify({ launch: acquired.configSignature, permission: "ask" })).digest("hex");
      const priorSession = this.storage.db
        .select()
        .from(agentSessionsTable)
        .where(
          and(
            eq(agentSessionsTable.conversationId, conv.id),
            eq(agentSessionsTable.agentId, agent.id),
            eq(agentSessionsTable.cwd, project.canonicalPath),
            isNull(agentSessionsTable.nodeRunId),
            eq(agentSessionsTable.executionKind, "single")
          )
        )
        .orderBy(desc(agentSessionsTable.updatedAt))
        .limit(1)
        .get();

      let providerSessionId: string;
      let localSessionId: string;
      let sessionMeta: { configOptions?: unknown; modes?: unknown } | null = null;

      if (priorSession?.providerSessionId && priorSession.generation > 0 && priorSession.configDigest === executionDigest && !contextStore.uncertain(priorSession.id) && client.supportsLoadSession) {
        try {
          const loaded = await client.loadSession(
            priorSession.providerSessionId,
            project.canonicalPath
          );
          if (loaded && typeof loaded === "object") {
            sessionMeta = loaded as { configOptions?: unknown; modes?: unknown };
          }
          await client.flushUpdates();
          providerSessionId = priorSession.providerSessionId;
          localSessionId = priorSession.id;
        } catch {
          const created = await client.newSession(project.canonicalPath);
          sessionMeta = created;
          providerSessionId = created.sessionId;
          localSessionId = randomUUID();
          this.storage.db
            .insert(agentSessionsTable)
            .values({
              id: localSessionId,
              conversationId: conv.id,
              nodeRunId: null,
              agentId: agent.id,
              providerSessionId,
              cwd: project.canonicalPath,
              runtimeVersion: init.agentInfo?.version ?? null,
              canLoadSession: client.supportsLoadSession ? 1 : 0,
              state: "active",
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }
      } else {
        const created = await client.newSession(project.canonicalPath);
        sessionMeta = created;
        providerSessionId = created.sessionId;
        localSessionId = randomUUID();
        this.storage.db
          .insert(agentSessionsTable)
          .values({
            id: localSessionId,
            conversationId: conv.id,
            nodeRunId: null,
            agentId: agent.id,
            providerSessionId,
            cwd: project.canonicalPath,
            runtimeVersion: init.agentInfo?.version ?? null,
            canLoadSession: client.supportsLoadSession ? 1 : 0,
            state: "active",
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      const recoveryMode: ContextRecoveryMode = localSessionId === priorSession?.id ? "native_restored" : priorSession ? "rebuilt" : "new";
      this.storage.db.update(agentSessionsTable).set({ generation: localSessionId === priorSession?.id ? priorSession.generation : (priorSession?.generation ?? 0) + 1,
        configDigest: executionDigest, recoveryMode }).where(eq(agentSessionsTable.id, localSessionId)).run();
      this.liveChatClients.set(conv.id, {
        client,
        agentId: agent.id,
        sessionId: localSessionId,
        providerSessionId,
        cwd: project.canonicalPath,
        conversationId: conv.id,
        configSignature: acquired.configSignature,
        contextRecoveryMode: recoveryMode,
      });

      const parsedOptions = parseAcpConfigOptions(sessionMeta?.configOptions);
      const parsedModes = parseAcpModes(sessionMeta?.modes);
      this.recordAgentModelContextSizes(
        agent.id,
        (sessionMeta as { models?: unknown } | null)?.models
      );
      const prev = this.conversationSessionStates.get(conv.id);
      let nextOptions =
        parsedOptions.length > 0 ? parsedOptions : prev?.configOptions ?? [];
      let nextModes = parsedModes ?? prev?.modes ?? null;

      // Apply any queued user-selected mode / config options onto the warmed-up session
      const pendingOpts = this.pendingSessionOptions.get(conv.id);
      const hasPendingModeOpt = Boolean(pendingOpts?.has("mode"));
      const pendingMode = this.pendingSessionModes.get(conv.id);
      if (
        !hasPendingModeOpt &&
        pendingMode &&
        nextModes &&
        nextModes.currentModeId !== pendingMode &&
        nextModes.availableModes.some((m) => m.id === pendingMode)
      ) {
        try {
          await client.setSessionMode(providerSessionId, pendingMode);
          nextModes = { ...nextModes, currentModeId: pendingMode };
          nextOptions = nextOptions.map((o) =>
            (o.category === "mode" || o.id === "mode") && o.type === "select"
              ? { ...o, currentValue: pendingMode }
              : o
          );
        } catch {
          // Keep server default
        }
      }
      if (pendingOpts && pendingOpts.size > 0) {
        for (const [cfgId, cfgVal] of pendingOpts.entries()) {
          const match = nextOptions.find((o) => o.id === cfgId);
          if (!match || match.currentValue === cfgVal) continue;
          try {
            const res = await client.setConfigOption(providerSessionId, cfgId, cfgVal);
            const refreshed = parseAcpConfigOptions(
              (res as { configOptions?: unknown } | undefined)?.configOptions
            );
            if (refreshed.length > 0) {
              nextOptions = refreshed;
            } else {
              nextOptions = nextOptions.map((o) =>
                o.id === cfgId ? { ...o, currentValue: cfgVal } : o
              );
            }
            if (
              (cfgId === "mode" || match.category === "mode") &&
              typeof cfgVal === "string" &&
              nextModes
            ) {
              nextModes = { ...nextModes, currentModeId: cfgVal };
            }
          } catch {
            // Ignore unsupported option value
          }
        }
      }

      const hasCommandsNow =
        receivedCommandsDuringPrepare ||
        Boolean(this.conversationSessionStates.get(conv.id)?.availableCommands?.length) ||
        Boolean(this.agentDefaultSessionStates.get(agent.id)?.availableCommands?.length);
      if (!hasCommandsNow) {
        let cmdTimer: ReturnType<typeof setTimeout> | null = null;
        await Promise.race([
          commandsArrivedPromise,
          new Promise<void>((resolve) => {
            cmdTimer = setTimeout(resolve, 750);
          }),
        ]);
        if (cmdTimer) clearTimeout(cmdTimer);
      }
      await client.flushUpdates().catch(() => {});

      return this.recordConversationSessionState({
        conversationId: conv.id,
        projectId: project.id,
        agentId: agent.id,
        configOptions: nextOptions,
        modes: nextModes,
      });
    })();

    this.prepareSessionInFlight.set(conv.id, task);
    try {
      const state = await task;
      return { ok: true, sessionState: state };
    } catch (err) {
      return {
        ok: false,
        sessionState: this.conversationSessionStates.get(conv.id) ?? null,
        error: redactSecrets(
          err instanceof Error ? err.message : String(err),
          secrets
        ),
      };
    } finally {
      if (this.prepareSessionInFlight.get(conv.id) === task) {
        this.prepareSessionInFlight.delete(conv.id);
      }
    }
  }

  renameConversation(
    conversationId: string,
    title: string,
    options?: { source?: "user" | "acp" | "auto"; agentId?: string }
  ): Conversation {
    const existing = this.getConversationSummary(conversationId);
    const cleanTitle = title.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!cleanTitle) {
      return existing;
    }
    const source = options?.source ?? "user";
    if (source === "user") {
      this.manuallyRenamedConversations.add(conversationId);
    }
    if (existing.title === cleanTitle) {
      return existing;
    }
    const now = new Date().toISOString();
    this.storage.db
      .update(conversationsTable)
      .set({ title: cleanTitle, updatedAt: now })
      .where(eq(conversationsTable.id, conversationId))
      .run();
    this.eventBus.emit({
      projectId: existing.projectId,
      conversationId,
      type: "conversation.updated",
      payload: {
        title: cleanTitle,
        source,
        ...(options?.agentId ? { agentId: options.agentId } : {}),
      },
    });
    return this.getConversationSummary(conversationId);
  }

  private applyAcpSessionTitle(params: {
    conversationId: string;
    agentId: string;
    rawTitle: string | null | undefined;
    secrets: string[];
    allowUpdate: boolean;
  }): void {
    if (!params.allowUpdate || !params.rawTitle) return;
    if (this.manuallyRenamedConversations.has(params.conversationId)) return;
    const clean = redactSecrets(params.rawTitle, params.secrets)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    if (
      !clean ||
      /^(new\s*(chat|conversation|session)|untitled|新对话|新建对话)$/i.test(
        clean
      ) ||
      /#\s*User Objective/i.test(clean) ||
      /You are step \d+/i.test(clean) ||
      /CodeTeams workflow/i.test(clean) ||
      /#\s*Project Rules/i.test(clean) ||
      /#\s*Upstream/i.test(clean)
    ) {
      return;
    }
    try {
      this.renameConversation(params.conversationId, clean, {
        source: "acp",
        agentId: params.agentId,
      });
    } catch {
      // Ignore if conversation was concurrently deleted
    }
  }

  archiveConversation(conversationId: string, archived: boolean): Conversation {
    this.getConversationSummary(conversationId);
    const now = new Date().toISOString();
    this.storage.db
      .update(conversationsTable)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(eq(conversationsTable.id, conversationId))
      .run();
    return this.getConversationSummary(conversationId);
  }

  async deleteConversation(conversationId: string): Promise<{ deleted: true }> {
    await this.cancelConversation(conversationId);
    this.storage.db
      .delete(conversationsTable)
      .where(eq(conversationsTable.id, conversationId))
      .run();
    return { deleted: true };
  }

  private hydrateConversation(
    row: typeof conversationsTable.$inferSelect
  ): Conversation {
    const latestRun = this.storage.db
      .select({ id: workflowRunsTable.id, state: workflowRunsTable.state })
      .from(workflowRunsTable)
      .where(eq(workflowRunsTable.conversationId, row.id))
      .orderBy(desc(workflowRunsTable.createdAt))
      .limit(1)
      .get();

    const active = this.activeChatTurns.get(row.id);
    const activeTurn: ActiveChatTurn | null = active
      ? {
          agentId: active.agentId,
          state: active.state,
          startedAt: active.startedAt,
        }
      : null;

    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      mode: row.mode as Conversation["mode"],
      agentId: row.agentId,
      workflowId: row.workflowId,
      latestRunId: latestRun?.id ?? null,
      latestRunState: latestRun?.state ?? null,
      activeTurn,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      archivedAt: row.archivedAt,
    };
  }

  listMessages(conversationId: string): Message[] {
    const rows = this.storage.db
      .select()
      .from(messagesTable)
      .where(eq(messagesTable.conversationId, conversationId))
      .orderBy(asc(messagesTable.seq))
      .all();

    return rows.map((r) => ({
      id: r.id,
      conversationId: r.conversationId,
      sessionId: r.sessionId,
      nodeRunId: r.nodeRunId,
      agentId: r.agentId,
      role: r.role as Message["role"],
      seq: r.seq,
      kind: r.kind as Message["kind"],
      content: r.content,
      metadata: r.metadataJson ? JSON.parse(r.metadataJson) : null,
      replayed: r.replayed === 1,
      createdAt: r.createdAt,
    }));
  }

  private appendMessage(input: {
    conversationId: string;
    sessionId?: string | null;
    nodeRunId?: string | null;
    agentId?: string | null;
    role: Message["role"];
    kind: Message["kind"];
    content: string;
    metadata?: Record<string, unknown> | null;
    replayed?: boolean;
    dedupeKey?: string | null;
  }): Message {
    if (input.dedupeKey) {
      const existing = this.storage.db
        .select()
        .from(messagesTable)
        .where(
          and(
            eq(messagesTable.conversationId, input.conversationId),
            eq(messagesTable.dedupeKey, input.dedupeKey)
          )
        )
        .get();
      if (existing) {
        return {
          id: existing.id,
          conversationId: existing.conversationId,
          sessionId: existing.sessionId,
          nodeRunId: existing.nodeRunId,
          agentId: existing.agentId,
          role: existing.role as Message["role"],
          seq: existing.seq,
          kind: existing.kind as Message["kind"],
          content: existing.content,
          metadata: existing.metadataJson
            ? JSON.parse(existing.metadataJson)
            : null,
          replayed: existing.replayed === 1,
          createdAt: existing.createdAt,
        };
      }
    }

    const id = randomUUID();
    const now = new Date().toISOString();

    const seq = this.storage.sqlite.transaction(() => {
      const row = this.storage.sqlite
        .query<{ maxSeq: number | null }, [string]>(
          "SELECT MAX(seq) AS maxSeq FROM messages WHERE conversation_id = ?"
        )
        .get(input.conversationId);
      const nextSeq = (row?.maxSeq ?? 0) + 1;

      this.storage.db
        .insert(messagesTable)
        .values({
          id,
          conversationId: input.conversationId,
          sessionId: input.sessionId ?? null,
          nodeRunId: input.nodeRunId ?? null,
          agentId: input.agentId ?? null,
          role: input.role,
          seq: nextSeq,
          kind: input.kind,
          content: input.content,
          metadataJson: input.metadata ? JSON.stringify(input.metadata) : null,
          replayed: input.replayed ? 1 : 0,
          dedupeKey: input.dedupeKey ?? null,
          createdAt: now,
        })
        .run();

      this.storage.db
        .update(conversationsTable)
        .set({ updatedAt: now })
        .where(eq(conversationsTable.id, input.conversationId))
        .run();

      return nextSeq;
    })();

    return {
      id,
      conversationId: input.conversationId,
      sessionId: input.sessionId ?? null,
      nodeRunId: input.nodeRunId ?? null,
      agentId: input.agentId ?? null,
      role: input.role,
      seq,
      kind: input.kind,
      content: input.content,
      metadata: input.metadata ?? null,
      replayed: Boolean(input.replayed),
      createdAt: now,
    };
  }

  private setChatTurnState(
    ctrl: ActiveChatTurnControl,
    state: ChatTurnState,
    extra?: { errorCode?: string; errorMessage?: string; stopReason?: string }
  ): void {
    if (state === "running" || state === "waiting_permission") {
      ctrl.state = state;
    }
    this.eventBus.emit({
      projectId: ctrl.projectId,
      conversationId: ctrl.conversationId,
      type: "chat.state",
      payload: {
        agentId: ctrl.agentId,
        state,
        startedAt: ctrl.startedAt,
        ...(extra ?? {}),
      },
    });
  }

  /**
   * Waits for an active background single-agent chat turn to settle.
   */
  async waitForChatTurn(conversationId: string): Promise<void> {
    const active = this.activeChatTurns.get(conversationId);
    if (active) {
      await active.promise;
    }
  }

  /**
   * Sends a user message in a conversation:
   * - In `single` mode: streams a real ACP turn with the selected agent (reusing native session when possible).
   *   When `async: true`, returns immediately (`accepted: true`) while execution runs in the background and
   *   streams progress & lifecycle via Core events (`chat.state`, `message.delta`, `permission.requested`, etc.).
   * - In `workflow` mode: launches a serial workflow run for this conversation.
   */
  async sendMessage(params: {
    conversationId: string;
    content: string;
    attachments?: ChatAttachment[];
    idempotencyKey?: string;
    mode?: "single" | "workflow";
    agentId?: string;
    workflowId?: string;
    permissionMode?: "ask" | "full_access";
    allowRestrictedAutomation?: boolean;
    async?: boolean;
  }): Promise<{
    accepted?: boolean;
    turnState?: ChatTurnState;
    userMessage: Message;
    assistantMessage?: Message;
    run?: WorkflowRun;
    stopReason?: string;
  }> {
    if (this.shuttingDown) {
      throw new CoreError("CANCELLED", "CodeTeams Core is shutting down.");
    }

    const attachments = params.attachments ?? [];
    if (!params.content.trim() && attachments.length === 0) {
      throw new CoreError(
        "VALIDATION_ERROR",
        "Message content or at least one attachment is required."
      );
    }

    if (params.idempotencyKey) {
      const prev = this.storage.db
        .select()
        .from(idempotencyKeysTable)
        .where(eq(idempotencyKeysTable.key, params.idempotencyKey))
        .get();
      if (prev) {
        return JSON.parse(prev.resultJson);
      }
    }

    const conv = this.getConversationSummary(params.conversationId);
    const project = this.getProject(conv.projectId);

    if (this.busyConversations.has(conv.id)) {
      throw new CoreError(
        "WORKSPACE_BUSY",
        "Another request is currently active in this conversation. Wait for it to finish or cancel first."
      );
    }

    // Auto-title first user message (remains eligible for ACP session_info_update override)
    const existingMessages = this.listMessages(conv.id);
    if (existingMessages.length === 0 && conv.title === "New conversation") {
      const cleanTitle = params.content.trim().replace(/\s+/g, " ").slice(0, 60);
      if (cleanTitle) {
        this.renameConversation(conv.id, cleanTitle, { source: "auto" });
      }
    }

    // Any conversation can freely switch between Single Agent and Team modes per turn.
    const isWorkflowMode = params.mode
      ? params.mode === "workflow"
      : conv.mode === "workflow";
    const targetWorkflowId = params.workflowId ?? conv.workflowId;

    if (isWorkflowMode) {
      if (!targetWorkflowId) {
        throw new CoreError(
          "VALIDATION_ERROR",
          "No workflow selected for this conversation."
        );
      }
      if (!conv.workflowId) {
        this.storage.db
          .update(conversationsTable)
          .set({
            workflowId: targetWorkflowId,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(conversationsTable.id, conv.id))
          .run();
      }
      const run = await this.startRun({
        projectId: project.id,
        conversationId: conv.id,
        workflowId: targetWorkflowId,
        objective: params.content,
        idempotencyKey: params.idempotencyKey,
        permissionMode: params.permissionMode,
        allowRestrictedAutomation: params.allowRestrictedAutomation,
      });
      const latestUserMsg = this.listMessages(conv.id)
        .filter((m) => m.role === "user")
        .at(-1)!;
      return { accepted: true, userMessage: latestUserMsg, run };
    }

    // Single-agent interactive chat (respects explicit params.agentId if switched in a unified conversation)
    const targetAgentId = params.agentId ?? conv.agentId;
    if (!targetAgentId) {
      throw new CoreError(
        "VALIDATION_ERROR",
        "No Coding Agent selected for this conversation."
      );
    }
    if (conv.agentId !== targetAgentId) {
      this.storage.db
        .update(conversationsTable)
        .set({
          agentId: targetAgentId,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(conversationsTable.id, conv.id))
        .run();
    }
    const agent = this.getAgent(targetAgentId);

    this.busyConversations.add(conv.id);
    const lockOwner = `chat:${conv.id}`;
    try {
      this.workspace.acquireLock(project.id, lockOwner, "chat");
    } catch (err) {
      this.busyConversations.delete(conv.id);
      if (err instanceof CoreError && err.code === "WORKSPACE_BUSY") {
        const owner = this.workspace.getLockOwner(project.id);
        if (owner?.startsWith("chat:")) {
          const ownerConversationId = owner.slice(5);
          const ownerConversation = this.storage.db.select({ title: conversationsTable.title }).from(conversationsTable)
            .where(eq(conversationsTable.id, ownerConversationId)).get();
          throw new CoreError("WORKSPACE_BUSY", `同一项目的对话「${ownerConversation?.title || "其他对话"}」仍在处理中。请切回该对话，等待完成或点击停止后再发送。`,
            { ...err.details, lockedByConversationId: ownerConversationId });
        }
      }
      throw err;
    }

    let userMessage: Message;
    try {
      const attachmentSummaries = attachments.map((a) => ({
        id: a.id,
        name: a.name,
        mimeType: a.mimeType,
        size: a.size,
        kind: a.kind,
        ...(a.path ? { path: a.path } : {}),
        ...(a.kind === "image" &&
        a.previewDataUrl &&
        a.previewDataUrl.startsWith("data:image/") &&
        a.previewDataUrl.length <= 220_000
          ? { previewDataUrl: a.previewDataUrl }
          : {}),
      }));
      const trimmedUserText = params.content.trim();
      const displayContent =
        trimmedUserText ||
        attachments.map((a) => `[附件: ${a.name}]`).join(" ");
      userMessage = this.appendMessage({
        conversationId: conv.id,
        role: "user",
        kind: "text",
        content: displayContent,
        ...(attachmentSummaries.length > 0
          ? {
              metadata: {
                attachments: attachmentSummaries,
                ...(trimmedUserText ? {} : { attachmentOnly: true }),
              },
            }
          : {}),
      });

      this.eventBus.emit({
        projectId: project.id,
        conversationId: conv.id,
        type: "message.completed",
        payload: userMessage,
      });

      this.conversationPermissionModes.set(
        conv.id,
        params.permissionMode ?? "ask"
      );
    } catch (err) {
      this.busyConversations.delete(conv.id);
      this.workspace.releaseLock(project.id, lockOwner);
      throw err;
    }

    const turnControl: ActiveChatTurnControl = {
      conversationId: conv.id,
      projectId: project.id,
      agentId: agent.id,
      state: "running",
      startedAt: new Date().toISOString(),
      cancelled: false,
      promise: Promise.resolve(),
    };
    this.activeChatTurns.set(conv.id, turnControl);
    this.setChatTurnState(turnControl, "running");

    // Asynchronous background execution mode: immediately returns "accepted" so the
    // desktop RPC bridge never times out while an agent thinks or waits for permission approval.
    if (params.async) {
      const { secrets } = this.resolveAgentEnv(agent);
      const acceptedResponse = {
        accepted: true as const,
        turnState: "running" as const,
        userMessage,
      };

      if (params.idempotencyKey) {
        this.storage.db
          .insert(idempotencyKeysTable)
          .values({
            key: params.idempotencyKey,
            scope: "conversations.send",
            resultJson: JSON.stringify(acceptedResponse),
            createdAt: new Date().toISOString(),
          })
          .onConflictDoNothing()
          .run();
      }

      turnControl.promise = (async () => {
        try {
          const turnResult = await this.executeSingleAgentTurn({
            project,
            conversationId: conv.id,
            agent,
            promptText: params.content,
            currentUserMessageId: userMessage.id,
            attachments,
            permissionMode: params.permissionMode ?? "ask",
            turnControl,
          });
          if (turnControl.cancelled || turnResult.stopReason === "cancelled") {
            this.setChatTurnState(turnControl, "cancelled", {
              stopReason: turnResult.stopReason,
            });
          } else {
            this.setChatTurnState(turnControl, "completed", {
              stopReason: turnResult.stopReason,
            });
          }
        } catch (err) {
          if (turnControl.cancelled || this.shuttingDown) {
            this.setChatTurnState(turnControl, "cancelled");
            return;
          }
          const rawMsg = err instanceof Error ? err.message : String(err);
          const safeMsg = redactSecrets(rawMsg, secrets);
          const errorCode = err instanceof CoreError ? err.code : "INTERNAL_ERROR";

          const errMsg = this.appendMessage({
            conversationId: conv.id,
            agentId: agent.id,
            role: "system",
            kind: "error",
            content: safeMsg,
            metadata: { errorCode },
          });
          this.eventBus.emit({
            projectId: project.id,
            conversationId: conv.id,
            type: "message.completed",
            payload: errMsg,
          });
          this.setChatTurnState(turnControl, "failed", {
            errorCode,
            errorMessage: safeMsg,
          });
        } finally {
          if (this.activeChatTurns.get(conv.id) === turnControl) {
            this.activeChatTurns.delete(conv.id);
          }
          this.busyConversations.delete(conv.id);
          this.workspace.releaseLock(project.id, lockOwner);
        }
      })();

      return acceptedResponse;
    }

    // Synchronous execution mode (default for direct runtime callers / tests)
    try {
      const turnResult = await this.executeSingleAgentTurn({
        project,
        conversationId: conv.id,
        agent,
        promptText: params.content,
        currentUserMessageId: userMessage.id,
        attachments,
        permissionMode: params.permissionMode ?? "ask",
        turnControl,
      });

      if (turnControl.cancelled || turnResult.stopReason === "cancelled") {
        this.setChatTurnState(turnControl, "cancelled", {
          stopReason: turnResult.stopReason,
        });
      } else {
        this.setChatTurnState(turnControl, "completed", {
          stopReason: turnResult.stopReason,
        });
      }

      const response = {
        userMessage,
        assistantMessage: turnResult.assistantMessage,
        stopReason: turnResult.stopReason,
      };

      if (params.idempotencyKey) {
        this.storage.db
          .insert(idempotencyKeysTable)
          .values({
            key: params.idempotencyKey,
            scope: "conversations.send",
            resultJson: JSON.stringify(response),
            createdAt: new Date().toISOString(),
          })
          .onConflictDoNothing()
          .run();
      }

      return response;
    } catch (err) {
      if (turnControl.cancelled || this.shuttingDown) {
        this.setChatTurnState(turnControl, "cancelled");
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.setChatTurnState(turnControl, "failed", {
          errorCode: err instanceof CoreError ? err.code : "INTERNAL_ERROR",
          errorMessage: msg,
        });
      }
      throw err;
    } finally {
      if (this.activeChatTurns.get(conv.id) === turnControl) {
        this.activeChatTurns.delete(conv.id);
      }
      this.busyConversations.delete(conv.id);
      this.workspace.releaseLock(project.id, lockOwner);
    }
  }

  private collectPriorConversationToolCallIds(conversationId: string): Set<string> {
    const ids = new Set<string>();
    for (const msg of this.listMessages(conversationId)) {
      const segs = (msg.metadata as { segments?: TurnSegment[] } | null)?.segments;
      if (Array.isArray(segs)) {
        for (const s of segs) {
          if (s.type === "tool" && s.toolCallId) {
            ids.add(s.toolCallId);
          }
        }
      }
    }
    const priorEvents = this.eventBus.snapshotAfterCursor({
      afterSeq: 0,
      conversationId,
      limit: 1000,
    });
    for (const ev of priorEvents) {
      if (
        ev.type === "tool.started" ||
        ev.type === "tool.updated" ||
        ev.type === "tool.completed"
      ) {
        const tcId = (ev.payload as { toolCallId?: string } | null)?.toolCallId;
        if (tcId) ids.add(tcId);
      }
    }
    return ids;
  }

  private async executeSingleAgentTurn(params: {
    project: Project;
    conversationId: string;
    agent: AgentWithStatus;
    promptText: string;
    currentUserMessageId: string;
    attachments?: ChatAttachment[];
    permissionMode?: "ask" | "full_access";
    turnControl?: ActiveChatTurnControl;
  }): Promise<{ assistantMessage: Message; stopReason: string }> {
    const preparing = this.prepareSessionInFlight.get(params.conversationId);
    if (preparing) {
      try {
        await preparing;
      } catch {
        // Proceed to connect fresh below if warm-up failed
      }
    }
    const { env, secrets } = this.resolveAgentEnv(params.agent);
    const launch = this.resolveAgentLaunchSpec(params.agent);
    const configSignature = computeAgentConfigSignature(
      {
        command: launch.command,
        args: launch.args,
        version: launch.managed?.version ?? null,
      },
      env
    );
    const contextStore = new ExecutionContextStore(this.storage);
    const executionDigest = createHash("sha256").update(JSON.stringify({
      launch: configSignature, permission: params.permissionMode ?? "ask",
    })).digest("hex");
    let live = this.liveChatClients.get(params.conversationId);
    let recoveryMode: ContextRecoveryMode = live?.contextRecoveryMode ?? "continued";
    const liveRecord = live ? this.storage.db.select().from(agentSessionsTable).where(eq(agentSessionsTable.id, live.sessionId)).get() : undefined;
    const incompatibleLive = !!live && (!!liveRecord?.configDigest && liveRecord.configDigest !== executionDigest || contextStore.uncertain(live.sessionId)
      || (!liveRecord?.generation && this.listMessages(params.conversationId).some(m => m.role === "assistant")));


    // If agent/cwd/config changed or connection closed, return healthy old client to warm pool
    if (
      live &&
      (incompatibleLive || live.agentId !== params.agent.id ||
        !live.client.isConnected ||
        live.cwd !== params.project.canonicalPath ||
        live.configSignature !== configSignature)
    ) {
      const displaced = live;
      this.liveChatClients.delete(params.conversationId);
      live = undefined;
      if (displaced.client.isConnected) {
        await this.releaseWarmClient({
          agentId: displaced.agentId,
          cwd: displaced.cwd,
          scope: `chat:${params.conversationId}`,
          configSignature: displaced.configSignature,
          client: displaced.client,
          initResult: displaced.client.initializeResult,
        });
      } else {
        await displaced.client.close();
      }
    }

    const segments: TurnSegment[] = [];
    let replayingHistory = false;
    let activeSessionLocalId = live?.sessionId ?? "";
    let turnFinished = false;
    let turnReceivedUsageUpdate = false;
    let lastUsageUpdateMeta: Record<string, unknown> | null = null;
    let outputTimer: ReturnType<typeof createTurnOutputTimer> | null = null;

    // Collect toolCallIds already recorded in earlier turns of this conversation so that
    // neither `session/load` history replay nor ACP adapters that re-emit prior session tool calls
    // can duplicate previous turns' tool cards into the new turn.
    const priorToolCallIds = this.collectPriorConversationToolCallIds(
      params.conversationId
    );

    const turnCallbacks: NonNullable<
      ConstructorParameters<typeof AcpAgentClient>[0]["callbacks"]
    > = {
      onSessionUpdate: (notification) => {
        const update = notification.update;
        if (replayingHistory) {
          if (
            (update.sessionUpdate === "tool_call" ||
              update.sessionUpdate === "tool_call_update") &&
            update.toolCallId
          ) {
            priorToolCallIds.add(update.toolCallId);
          }
          return; // Never leak replayed history chunks, tools, or plans into the live turn
        }
        // Always accept session metadata updates (title, config options, mode, context usage)
        if (update.sessionUpdate === "session_info_update") {
          this.applyAcpSessionTitle({
            conversationId: params.conversationId,
            agentId: params.agent.id,
            rawTitle: update.title,
            secrets,
            allowUpdate: true,
          });
          return;
        }
        if (update.sessionUpdate === "available_commands_update") {
          const parsed = parseAcpAvailableCommands(
            (update as { availableCommands?: unknown }).availableCommands
          );
          this.recordConversationSessionState({
            conversationId: params.conversationId,
            projectId: params.project.id,
            agentId: params.agent.id,
            availableCommands: parsed,
          });
          return;
        }
        if (update.sessionUpdate === "config_option_update") {
          const parsedOpts = parseAcpConfigOptions(update.configOptions);
          const modeOpt = parsedOpts.find(
            (o) => (o.category === "mode" || o.id === "mode") && o.type === "select"
          );
          const prev = this.conversationSessionStates.get(params.conversationId);
          this.recordConversationSessionState({
            conversationId: params.conversationId,
            projectId: params.project.id,
            agentId: params.agent.id,
            configOptions: parsedOpts,
            ...(modeOpt && typeof modeOpt.currentValue === "string" && prev?.modes
              ? { modes: { ...prev.modes, currentModeId: modeOpt.currentValue } }
              : {}),
          });
          return;
        }
        if (update.sessionUpdate === "current_mode_update") {
          const prev = this.conversationSessionStates.get(params.conversationId);
          if (prev?.modes || prev?.configOptions.length) {
            this.recordConversationSessionState({
              conversationId: params.conversationId,
              projectId: params.project.id,
              agentId: params.agent.id,
              ...(prev.modes
                ? {
                    modes: {
                      ...prev.modes,
                      currentModeId: update.currentModeId,
                    },
                  }
                : {}),
              ...(prev.configOptions.some(
                (o) => (o.category === "mode" || o.id === "mode") && o.type === "select"
              )
                ? {
                    configOptions: prev.configOptions.map((o) =>
                      (o.category === "mode" || o.id === "mode") && o.type === "select"
                        ? { ...o, currentValue: update.currentModeId }
                        : o
                    ),
                  }
                : {}),
            });
          }
          return;
        }
        if (update.sessionUpdate === "usage_update") {
          turnReceivedUsageUpdate = true;
          const rawMeta = (update as { _meta?: unknown })._meta;
          if (rawMeta && typeof rawMeta === "object") {
            lastUsageUpdateMeta = rawMeta as Record<string, unknown>;
          }
          const metaTurnUsage = extractUsageUpdateMetaUsage(rawMeta);
          const curState = this.conversationSessionStates.get(
            params.conversationId
          );
          const prevUsage = curState?.usage;
          const resolvedSize =
            typeof update.size === "number" && update.size > 0
              ? update.size
              : prevUsage?.size ??
                this.resolveModelContextSize(params.agent.id, curState) ??
                null;
          this.recordConversationSessionState({
            conversationId: params.conversationId,
            projectId: params.project.id,
            agentId: params.agent.id,
            usage: {
              ...prevUsage,
              used: update.used,
              size: resolvedSize,
              ...(metaTurnUsage
                ? {
                    inputTokens: metaTurnUsage.inputTokens,
                    outputTokens: metaTurnUsage.outputTokens,
                    ...(metaTurnUsage.cachedReadTokens !== undefined
                      ? { cachedReadTokens: metaTurnUsage.cachedReadTokens }
                      : {}),
                    ...(metaTurnUsage.thoughtTokens !== undefined
                      ? { thoughtTokens: metaTurnUsage.thoughtTokens }
                      : {}),
                  }
                : {}),
              ...(update.cost
                ? {
                    costAmount: update.cost.amount,
                    costCurrency: update.cost.currency,
                  }
                : {}),
              updatedAt: new Date().toISOString(),
            },
          });
          return;
        }
        if (turnFinished) {
          return;
        }
        if (update.sessionUpdate === "agent_message_chunk") {
          if (update.content.type === "text") {
            if (update.content.text.length > 0) {
              outputTimer?.markOutputChunk();
            }
            const delta = stripCodexConfigWarningChunk(
              params.agent.id,
              redactSecrets(update.content.text, secrets)
            );
            if (!delta) return;
            appendTextSegment(segments, delta);
            this.eventBus.emit({
              projectId: params.project.id,
              conversationId: params.conversationId,
              sessionId: activeSessionLocalId,
              type: "message.delta",
              payload: {
                agentId: params.agent.id,
                text: delta,
              },
            });
          }
        } else if (update.sessionUpdate === "agent_thought_chunk") {
          if (update.content.type === "text") {
            if (update.content.text.length > 0) {
              outputTimer?.markOutputChunk();
            }
            const delta = redactSecrets(update.content.text, secrets);
            appendThoughtSegment(segments, delta);
            this.eventBus.emit({
              projectId: params.project.id,
              conversationId: params.conversationId,
              sessionId: activeSessionLocalId,
              type: "thought.delta",
              payload: {
                agentId: params.agent.id,
                text: delta,
              },
            });
          }
        } else if (update.sessionUpdate === "tool_call") {
          outputTimer?.pauseSegment();
          if (update.toolCallId && priorToolCallIds.has(update.toolCallId)) {
            return;
          }
          const locations = (update.locations ?? []).map((loc) => ({
            path: loc.path,
            line: loc.line ?? null,
          }));
          const rawInputPreview = summarizeAcpValue(update.rawInput, secrets);
          const diffs = extractToolDiffs(
            update.content,
            update.rawInput,
            locations,
            update.kind ?? null,
            secrets
          );
          upsertToolSegment(segments, {
            toolCallId: update.toolCallId,
            agentId: params.agent.id,
            title: update.title,
            kind: update.kind ?? null,
            status: update.status ?? "in_progress",
            locations,
            rawInputPreview,
            diffs,
          });
          this.eventBus.emit({
            projectId: params.project.id,
            conversationId: params.conversationId,
            sessionId: activeSessionLocalId,
            type: "tool.started",
            payload: {
              agentId: params.agent.id,
              toolCallId: update.toolCallId,
              title: update.title,
              kind: update.kind ?? null,
              status: update.status ?? "in_progress",
              locations,
              rawInputPreview,
              ...(diffs.length > 0 ? { diffs } : {}),
            },
          });
        } else if (update.sessionUpdate === "tool_call_update") {
          if (update.toolCallId && priorToolCallIds.has(update.toolCallId)) {
            return;
          }
          const locations = update.locations
            ? update.locations.map((loc) => ({
                path: loc.path,
                line: loc.line ?? null,
              }))
            : undefined;
          const rawInputPreview = summarizeAcpValue(update.rawInput, secrets);
          const rawOutputPreview = summarizeAcpValue(update.rawOutput, secrets);
          const contentPreview = extractToolContentPreview(
            update.content,
            secrets
          );
          const diffs = extractToolDiffs(
            update.content,
            update.rawInput,
            locations,
            update.kind ?? null,
            secrets
          );
          upsertToolSegment(segments, {
            toolCallId: update.toolCallId,
            agentId: params.agent.id,
            title: update.title ?? null,
            kind: update.kind ?? null,
            status: update.status ?? null,
            locations,
            rawInputPreview,
            rawOutputPreview,
            contentPreview,
            diffs,
          });
          this.eventBus.emit({
            projectId: params.project.id,
            conversationId: params.conversationId,
            sessionId: activeSessionLocalId,
            type:
              update.status === "completed" || update.status === "failed"
                ? "tool.completed"
                : "tool.updated",
            payload: {
              agentId: params.agent.id,
              toolCallId: update.toolCallId,
              title: update.title ?? null,
              kind: update.kind ?? null,
              status: update.status ?? null,
              locations,
              rawInputPreview,
              rawOutputPreview,
              contentPreview,
              ...(diffs.length > 0 ? { diffs } : {}),
            },
          });
        } else if (update.sessionUpdate === "plan") {
          upsertPlanSegment(segments, params.agent.id, update.entries);
          this.eventBus.emit({
            projectId: params.project.id,
            conversationId: params.conversationId,
            sessionId: activeSessionLocalId,
            type: "plan.updated",
            payload: {
              agentId: params.agent.id,
              entries: update.entries,
            },
          });
        }
      },
      onPermissionRequest: async (acpRequest) => {
        const autoApprove = this.resolveEffectiveAutoApprove(
          params.conversationId,
          params.permissionMode
        );
        if (autoApprove && acpRequest.toolCall?.toolCallId) {
          upsertToolSegment(segments, {
            toolCallId: acpRequest.toolCall.toolCallId,
            agentId: params.agent.id,
            title: acpRequest.toolCall.title ?? null,
            kind: acpRequest.toolCall.kind ?? null,
            autoApproved: true,
          });
        }
        return await this.permissions.requestPermission({
          projectId: params.project.id,
          conversationId: params.conversationId,
          sessionId: activeSessionLocalId || "pending",
          agentId: params.agent.id,
          acpRequest,
          autoApprove,
          onWaiting: () => {
            if (params.turnControl && !params.turnControl.cancelled) {
              this.setChatTurnState(params.turnControl, "waiting_permission");
            }
          },
          onResumed: () => {
            if (params.turnControl && !params.turnControl.cancelled) {
              this.setChatTurnState(params.turnControl, "running");
            }
          },
        });
      },
      onDisconnect: ({ exitCode, reason }) => {
        this.eventBus.emit({
          projectId: params.project.id,
          conversationId: params.conversationId,
          sessionId: activeSessionLocalId || undefined,
          type: "agent.connection",
          payload: {
            agentId: params.agent.id,
            state: "disconnected",
            exitCode,
            reason,
          },
        });
      },
    };

    let contextRebuilt = false;
    if (!live) {
      const acquired = await this.acquireOrConnectClient({
        agent: params.agent,
        cwd: params.project.canonicalPath,
        scope: `chat:${params.conversationId}`,
        env,
        secrets,
        callbacks: turnCallbacks,
      });
      const client = acquired.client;
      const init = acquired.init;
      const now = new Date().toISOString();

      // Update verified metadata in DB (preserving discovered ACP auth metadata)
      const initCaps = (init.agentCapabilities ?? {}) as Record<string, unknown>;
      const initAuthMeta: StoredAgentAuthMeta = {
        authMethods: parseAcpAuthMethods(init),
        supportsLogout: detectSupportsLogout(initCaps),
        authUser: extractAcpAuthUser(init) ?? params.agent.status.authUser ?? null,
        protocolVersion: init.protocolVersion,
      };
      this.storage.db
        .update(agentsTable)
        .set({
          verification: "verified",
          installedVersion: init.agentInfo?.version ?? params.agent.installedVersion ?? null,
          capabilitiesJson: this.packCapabilitiesForAgent(
            params.agent.id,
            initCaps,
            initAuthMeta
          ),
          lastTestedAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(agentsTable.id, params.agent.id))
        .run();

      // Check if we can natively resume a previous session for this same conversation + agent + cwd
      const priorSession = this.storage.db
        .select()
        .from(agentSessionsTable)
        .where(
          and(
            eq(agentSessionsTable.conversationId, params.conversationId),
            eq(agentSessionsTable.agentId, params.agent.id),
            eq(agentSessionsTable.cwd, params.project.canonicalPath),
            isNull(agentSessionsTable.nodeRunId),
            eq(agentSessionsTable.executionKind, "single")
          )
        )
        .orderBy(desc(agentSessionsTable.updatedAt))
        .limit(1)
        .get();

      let providerSessionId: string;
      let localSessionId: string;

      let sessionResponseMeta: {
        configOptions?: unknown;
        modes?: unknown;
      } | null = null;
      let autoAppliedPermission: {
        appliedModeId?: string;
        updatedConfigOptions?: SessionConfigOptionInfo[];
      } = {};
      const hasExplicitUserMode = Boolean(
        this.pendingSessionModes.has(params.conversationId) ||
          this.pendingSessionOptions.get(params.conversationId)?.has("mode")
      );

      if (
        priorSession?.providerSessionId && priorSession.generation > 0 &&
        priorSession.configDigest === executionDigest && !contextStore.uncertain(priorSession.id) &&
        client.supportsLoadSession
      ) {
        try {
          replayingHistory = true;
          activeSessionLocalId = priorSession.id;
          const loaded = await client.loadSession(
            priorSession.providerSessionId,
            params.project.canonicalPath
          );
          if (loaded && typeof loaded === "object") {
            sessionResponseMeta = loaded as {
              configOptions?: unknown;
              modes?: unknown;
            };
          }
          await client.flushUpdates();
          replayingHistory = false;
          providerSessionId = priorSession.providerSessionId;
          localSessionId = priorSession.id;
          recoveryMode = "native_restored";
          this.storage.db
            .update(agentSessionsTable)
            .set({ state: "active", updatedAt: now })
            .where(eq(agentSessionsTable.id, localSessionId))
            .run();
        } catch {
          replayingHistory = false;
          const created = await client.newSession(params.project.canonicalPath);
          sessionResponseMeta = created;
          providerSessionId = created.sessionId;
          if (!hasExplicitUserMode) {
            autoAppliedPermission = await applyAcpPermissionModeIfAdvertised(
              client,
              providerSessionId,
              created,
              params.permissionMode ?? "ask"
            );
          }
          localSessionId = randomUUID();
          contextRebuilt = true;
          this.storage.db
            .insert(agentSessionsTable)
            .values({
              id: localSessionId,
              conversationId: params.conversationId,
              nodeRunId: null,
              agentId: params.agent.id,
              providerSessionId,
              cwd: params.project.canonicalPath,
              runtimeVersion: init.agentInfo?.version ?? null,
              canLoadSession: client.supportsLoadSession ? 1 : 0,
              state: "active",
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }
      } else {
        const created = await client.newSession(params.project.canonicalPath);
        sessionResponseMeta = created;
        providerSessionId = created.sessionId;
        if (!hasExplicitUserMode) {
          autoAppliedPermission = await applyAcpPermissionModeIfAdvertised(
            client,
            providerSessionId,
            created,
            params.permissionMode ?? "ask"
          );
        }
        localSessionId = randomUUID();
        if (priorSession) contextRebuilt = true;
        this.storage.db
          .insert(agentSessionsTable)
          .values({
            id: localSessionId,
            conversationId: params.conversationId,
            nodeRunId: null,
            agentId: params.agent.id,
            providerSessionId,
            cwd: params.project.canonicalPath,
            runtimeVersion: init.agentInfo?.version ?? null,
            canLoadSession: client.supportsLoadSession ? 1 : 0,
            state: "active",
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      if (localSessionId !== priorSession?.id) {
        recoveryMode = priorSession ? "rebuilt" : "new";
        this.storage.db.update(agentSessionsTable).set({ generation: (priorSession?.generation ?? 0) + 1, configDigest: executionDigest, recoveryMode })
          .where(eq(agentSessionsTable.id, localSessionId)).run();
      } else {
        this.storage.db.update(agentSessionsTable).set({ recoveryMode }).where(eq(agentSessionsTable.id, localSessionId)).run();
      }

      // Record discovered ACP session configOptions & modes, and apply any user selections
      if (sessionResponseMeta) {
        this.recordAgentModelContextSizes(
          params.agent.id,
          (sessionResponseMeta as { models?: unknown }).models
        );
        let parsedOptions =
          autoAppliedPermission.updatedConfigOptions ??
          parseAcpConfigOptions(sessionResponseMeta.configOptions);
        let parsedModes = parseAcpModes(sessionResponseMeta.modes);
        if (autoAppliedPermission.appliedModeId) {
          if (parsedModes) {
            parsedModes = {
              ...parsedModes,
              currentModeId: autoAppliedPermission.appliedModeId,
            };
          }
          parsedOptions = parsedOptions.map((o) =>
            (o.category === "mode" || o.id === "mode") && o.type === "select"
              ? { ...o, currentValue: autoAppliedPermission.appliedModeId! }
              : o
          );
        }

        const pendingOpts = this.pendingSessionOptions.get(params.conversationId);
        const hasPendingModeOpt = Boolean(pendingOpts?.has("mode"));
        const pendingMode = this.pendingSessionModes.get(params.conversationId);
        if (
          !hasPendingModeOpt &&
          pendingMode &&
          parsedModes &&
          parsedModes.currentModeId !== pendingMode &&
          parsedModes.availableModes.some((m) => m.id === pendingMode)
        ) {
          try {
            await client.setSessionMode(providerSessionId, pendingMode);
            parsedModes = { ...parsedModes, currentModeId: pendingMode };
            parsedOptions = parsedOptions.map((o) =>
              (o.category === "mode" || o.id === "mode") && o.type === "select"
                ? { ...o, currentValue: pendingMode }
                : o
            );
          } catch {
            // Keep server default if unsupported
          }
        }

        if (pendingOpts && pendingOpts.size > 0) {
          for (const [cfgId, cfgVal] of pendingOpts.entries()) {
            const match = parsedOptions.find((o) => o.id === cfgId);
            if (!match || match.currentValue === cfgVal) continue;
            try {
              const res = await client.setConfigOption(
                providerSessionId,
                cfgId,
                cfgVal
              );
              const next = parseAcpConfigOptions(
                (res as { configOptions?: unknown } | undefined)?.configOptions
              );
              if (next.length > 0) {
                parsedOptions = next;
              } else {
                parsedOptions = parsedOptions.map((o) =>
                  o.id === cfgId ? { ...o, currentValue: cfgVal } : o
                );
              }
              if (
                (cfgId === "mode" || match.category === "mode") &&
                typeof cfgVal === "string" &&
                parsedModes
              ) {
                parsedModes = { ...parsedModes, currentModeId: cfgVal };
              }
            } catch {
              // Ignore unsupported option value
            }
          }
        }

        if (parsedOptions.length > 0 || parsedModes) {
          this.recordConversationSessionState({
            conversationId: params.conversationId,
            projectId: params.project.id,
            agentId: params.agent.id,
            configOptions: parsedOptions,
            modes: parsedModes,
          });
        }
      }

      activeSessionLocalId = localSessionId;
      live = {
        client,
        agentId: params.agent.id,
        sessionId: localSessionId,
        providerSessionId,
        cwd: params.project.canonicalPath,
        conversationId: params.conversationId,
        configSignature: acquired.configSignature,
      };
      this.liveChatClients.set(params.conversationId, live);

    } else {
      live.client.setKnownSecrets(secrets);
      live.client.setCallbacks(turnCallbacks);
    }

    const sessionRecord = this.storage.db.select().from(agentSessionsTable).where(eq(agentSessionsTable.id, live.sessionId)).get()!;
    if (!sessionRecord.generation) this.storage.db.update(agentSessionsTable)
      .set({ generation: 1, configDigest: executionDigest, recoveryMode: "new" })
      .where(eq(agentSessionsTable.id, live.sessionId)).run();
    const ws = this.workspace.getStatus(params.project.id, params.project.canonicalPath);
    const planned = planExecutionContext({
      conversationId: params.conversationId, sessionId: live.sessionId, generation: sessionRecord.generation || 1,
      agentId: params.agent.id, requestId: params.currentUserMessageId, request: params.promptText,
      messages: this.listMessages(params.conversationId), covered: contextStore.covered(live.sessionId),
      recoveryMode: contextRebuilt ? "rebuilt" : !sessionRecord.generation ? "new" : recoveryMode,
      workspace: JSON.stringify({ canonicalPath: ws.canonicalPath, branch: ws.branch, head: ws.head, changedFiles: ws.changedFiles }),
      knownSecrets: secrets, attachments: params.attachments,
      workingState: new WorkingStateStore(this.storage).captureExplicitMessage(params.conversationId, params.currentUserMessageId, this.listMessages(params.conversationId).find(m => m.id === params.currentUserMessageId)!.content),
    });
    contextStore.prepare(planned.packet, params.currentUserMessageId, params.agent.id);
    params.promptText = planned.prompt;
    live.contextRecoveryMode = undefined;
    const emitContext = () => this.eventBus.emit({ projectId: params.project.id, conversationId: params.conversationId,
      type: "conversation.updated", payload: { contextDelivery: contextStore.latest(params.conversationId) } });
    emitContext();

    if (params.turnControl?.cancelled) {
      throw new CoreError("CANCELLED", "Conversation turn cancelled.");
    }

    let promptRes: acp.PromptResponse;
    let turnUsage: ReturnType<typeof extractTurnTokenUsage> = null;
    let turnElapsedMs: number | undefined;
    let turnDurationMs: number | undefined;
    try {
      const contentBlocks = buildPromptContentBlocks(
        params.promptText,
        params.attachments,
        params.project.canonicalPath
      );
      outputTimer = createTurnOutputTimer();
      contextStore.transition(planned.packet.id, "sent");
      emitContext();
      promptRes = await live.client.prompt(
        live.providerSessionId,
        contentBlocks
      );
      const timing = outputTimer.finish();
      turnElapsedMs = timing.elapsedMs;
      turnDurationMs = timing.durationMs;
      turnUsage = extractTurnTokenUsage({
        promptUsage: (promptRes as { usage?: unknown }).usage,
        usageUpdateMeta: lastUsageUpdateMeta,
        elapsedMs: turnElapsedMs,
        durationMs: turnDurationMs,
      });
      if (turnUsage) {
        const curState = this.conversationSessionStates.get(
          params.conversationId
        );
        const prevUsage = curState?.usage;
        const freshUsed =
          turnUsage.inputTokens > 0
            ? turnUsage.inputTokens
            : typeof turnUsage.totalTokens === "number" && turnUsage.totalTokens > 0
              ? turnUsage.totalTokens
              : null;
        const reportedUsed = turnReceivedUsageUpdate
          ? (prevUsage?.used ?? freshUsed ?? 0)
          : (freshUsed ?? prevUsage?.used ?? 0);
        const resolvedSize =
          prevUsage?.size ??
          this.resolveModelContextSize(params.agent.id, curState) ??
          null;
        if (
          reportedUsed > 0 ||
          turnUsage.inputTokens > 0 ||
          turnUsage.outputTokens > 0
        ) {
          this.recordConversationSessionState({
            conversationId: params.conversationId,
            projectId: params.project.id,
            agentId: params.agent.id,
            usage: {
              ...prevUsage,
              used: reportedUsed,
              size: resolvedSize,
              inputTokens: turnUsage.inputTokens,
              outputTokens: turnUsage.outputTokens,
              ...(turnUsage.cachedReadTokens !== undefined
                ? { cachedReadTokens: turnUsage.cachedReadTokens }
                : {}),
              ...(turnUsage.thoughtTokens !== undefined
                ? { thoughtTokens: turnUsage.thoughtTokens }
                : {}),
              lastTurnUsage: turnUsage,
              updatedAt: new Date().toISOString(),
            },
          });
        }
      }
    } catch (err) {
      contextStore.transition(planned.packet.id, "uncertain");
      emitContext();
      // Preserve any thoughts, tool calls, or partial text streamed before interruption/cancellation
      if (segments.length > 0) {
        finalizeOpenThought(segments);
        for (const seg of segments) {
          if (
            seg.type === "tool" &&
            seg.status !== "completed" &&
            seg.status !== "failed"
          ) {
            seg.status = "interrupted";
          }
        }
        const partialText = joinTextSegments(segments);
        const partialMsg = this.appendMessage({
          conversationId: params.conversationId,
          sessionId: live.sessionId,
          agentId: params.agent.id,
          role: "assistant",
          kind: "text",
          content: partialText || "",
          metadata: {
            partial: true,
            interrupted: true,
            segments,
          },
        });
        this.eventBus.emit({
          projectId: params.project.id,
          conversationId: params.conversationId,
          sessionId: live.sessionId,
          type: "message.completed",
          payload: partialMsg,
        });
      }
      throw err;
    } finally {
      turnFinished = true;
    }
    finalizeOpenThought(segments);

    const isCancelled =
      Boolean(params.turnControl?.cancelled) ||
      promptRes.stopReason === "cancelled";

    if (isCancelled) {
      for (const seg of segments) {
        if (
          seg.type === "tool" &&
          seg.status !== "completed" &&
          seg.status !== "failed"
        ) {
          seg.status = "interrupted";
        }
      }
    }

    const joinedText = joinTextSegments(segments);
    const finalText =
      joinedText ||
      (isCancelled
        ? "已停止本次生成。"
        : promptRes.stopReason === "end_turn"
          ? "(Agent completed turn without text output.)"
          : `(Turn ended with stopReason: ${promptRes.stopReason})`);

    const assistantMessage = this.appendMessage({
      conversationId: params.conversationId,
      sessionId: live.sessionId,
      agentId: params.agent.id,
      role: "assistant",
      kind:
        promptRes.stopReason === "end_turn" || isCancelled ? "text" : "error",
      content: finalText,
      metadata: {
        stopReason: promptRes.stopReason,
        ...(segments.length > 0 ? { segments } : {}),
        ...(turnUsage
          ? { turnUsage }
          : {
              ...(typeof turnElapsedMs === "number" ? { turnElapsedMs } : {}),
              ...(typeof turnDurationMs === "number" ? { turnDurationMs } : {}),
            }),
      },
    });

    contextStore.transition(planned.packet.id, !isCancelled && promptRes.stopReason === "end_turn" ? "completed" : "uncertain", assistantMessage.id);
    emitContext();

    this.eventBus.emit({
      projectId: params.project.id,
      conversationId: params.conversationId,
      sessionId: live.sessionId,
      type: "message.completed",
      payload: assistantMessage,
    });

    return { assistantMessage, stopReason: promptRes.stopReason };
  }

  async cancelConversation(conversationId: string): Promise<{ cancelled: true }> {
    const activeTurn = this.activeChatTurns.get(conversationId);
    if (activeTurn) {
      activeTurn.cancelled = true;
    }

    this.permissions.cancelAllForScope({ conversationId });

    // Cancel any active workflow run attached to this conversation
    for (const [runId] of this.activeRuns.entries()) {
      const run = this.storage.db
        .select({ conversationId: workflowRunsTable.conversationId })
        .from(workflowRunsTable)
        .where(eq(workflowRunsTable.id, runId))
        .get();
      if (run?.conversationId === conversationId) {
        await this.cancelRun(runId);
      }
    }

    const live = this.liveChatClients.get(conversationId);
    if (live) {
      await live.client.cancel(live.providerSessionId);
      await live.client.close();
      this.liveChatClients.delete(conversationId);
    }

    if (activeTurn) {
      await Promise.race([
        activeTurn.promise.catch(() => {}),
        new Promise<void>((r) => setTimeout(r, 2000)),
      ]);
    }

    return { cancelled: true };
  }

  // =========================================================================
  // Serial Workflow Runs, Checkpoints & Recovery
  // =========================================================================

  async startRun(params: {
    projectId: string;
    conversationId?: string;
    workflowId: string;
    objective: string;
    idempotencyKey?: string;
    permissionMode?: "ask" | "full_access";
    allowRestrictedAutomation?: boolean;
  }): Promise<WorkflowRun> {
    if (this.shuttingDown) {
      throw new CoreError("CANCELLED", "CodeTeams Core is shutting down.");
    }

    if (params.idempotencyKey) {
      const prev = this.storage.db
        .select()
        .from(idempotencyKeysTable)
        .where(eq(idempotencyKeysTable.key, params.idempotencyKey))
        .get();
      if (prev) {
        return JSON.parse(prev.resultJson) as WorkflowRun;
      }
    }

    const project = this.getProject(params.projectId);
    const workflow = this.getWorkflow(params.workflowId);
    const known = new Set(this.listAgents().map((a) => a.id));
    const snapshot = assertValidWorkflow(workflow.definition, known, {
      requireNonEmpty: true,
    });

    // Enforce automation authorization policy across every configured agent (lead, members, steps) BEFORE starting!
    for (const agentId of collectWorkflowAgentIds(snapshot)) {
      const agent = this.getAgent(agentId);
      if (
        agent.automationPolicy === "restricted" &&
        !params.allowRestrictedAutomation
      ) {
        throw new CoreError(
          "AUTOMATION_RESTRICTED",
          `Agent "${agent.name}" is restricted from automated workflow chains (${agent.automationNote ?? "check vendor authentication terms"}). Use interactive single-agent chat or configure an authorized automation profile.`,
          { agentId: agent.id }
        );
      }
    }

    const runId = randomUUID();
    this.workspace.acquireLock(project.id, runId);

    let conversationId = params.conversationId;
    if (!conversationId) {
      const conv = this.createConversation({
        projectId: project.id,
        title: params.objective.trim().replace(/\s+/g, " ").slice(0, 60) || workflow.name,
        mode: "workflow",
        workflowId: workflow.id,
      });
      conversationId = conv.id;
    } else {
      const conv = this.getConversationSummary(conversationId);
      if (conv.projectId !== project.id) {
        this.workspace.releaseLock(project.id, runId);
        throw new CoreError(
          "VALIDATION_ERROR",
          "Conversation does not belong to the specified project."
        );
      }
    }

    const wsStatus = this.workspace.getStatus(project.id, project.canonicalPath);
    const now = new Date().toISOString();

    this.storage.sqlite.transaction(() => {
      this.storage.db
        .insert(workflowRunsTable)
        .values({
          id: runId,
          conversationId: conversationId!,
          projectId: project.id,
          workflowId: workflow.id,
          workflowVersionId: workflow.latestVersionId,
          workflowSnapshotJson: JSON.stringify(snapshot),
          objective: params.objective,
          state: "queued",
          pauseRequested: 0,
          workspaceBaselineHead: wsStatus.head,
          errorCode: null,
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
          finishedAt: null,
        })
        .run();

      this.storage.db
        .insert(runCheckpointsTable)
        .values({
          runId,
          lastCompletedStepId: null,
          lastCompletedOrdinal: -1,
          activeNodeRunId: null,
          workspaceBaseline: wsStatus.head,
          recoveryMode: "none",
          updatedAt: now,
        })
        .run();

      // Pre-create initial pending node_runs for visibility in UI
      snapshot.steps.forEach((step, idx) => {
        this.storage.db
          .insert(nodeRunsTable)
          .values({
            id: randomUUID(),
            runId,
            stepId: step.id,
            agentId: step.agentId,
            ordinal: idx,
            attempt: 1,
            state: "pending",
            stopReason: null,
            errorCode: null,
            errorMessage: null,
            startedAt: null,
            finishedAt: null,
            createdAt: now,
          })
          .run();
      });
    })();

    const userMsg = this.appendMessage({
      conversationId,
      role: "user",
      kind: "text",
      content: params.objective,
      metadata: { runId, workflowId: workflow.id },
    });

    this.eventBus.emit({
      projectId: project.id,
      conversationId,
      runId,
      type: "message.completed",
      payload: userMsg,
    });

    const run = this.getRun(runId).run;

    if (params.idempotencyKey) {
      this.storage.db
        .insert(idempotencyKeysTable)
        .values({
          key: params.idempotencyKey,
          scope: "runs.start",
          resultJson: JSON.stringify(run),
          createdAt: now,
        })
        .onConflictDoNothing()
        .run();
    }

    // Launch DAG / serial execution asynchronously
    const control: ActiveRunControl = {
      runId,
      cancelled: false,
      pauseAfterCurrent: false,
      permissionMode: params.permissionMode ?? "ask",
      activeClients: new Map(),
      promise: Promise.resolve(),
    };
    this.activeRuns.set(runId, control);
    control.promise = this.executeRunLoop(runId, control, {
      resumeFromStepOrdinal: 0,
      isResume: false,
    }).finally(() => {
      this.activeRuns.delete(runId);
      this.workspace.releaseLock(project.id, runId);
    });

    return run;
  }

  /**
   * Waits for an active run to settle (useful in integration tests and graceful shutdown).
   */
  async waitForRun(runId: string): Promise<WorkflowRun> {
    const active = this.activeRuns.get(runId);
    if (active) {
      await active.promise;
    }
    return this.getRun(runId).run;
  }

  getRun(runId: string): {
    run: WorkflowRun;
    nodeRuns: NodeRun[];
    checkpoint: RunCheckpoint | null;
    handoffs: ContextHandoff[];
    artifacts: Artifact[];
    pendingPermissions: PermissionRequest[];
  } {
    const row = this.storage.db
      .select()
      .from(workflowRunsTable)
      .where(eq(workflowRunsTable.id, runId))
      .get();

    if (!row) {
      throw new CoreError("NOT_FOUND", `Workflow run "${runId}" not found`);
    }

    const nodeRows = this.storage.db
      .select()
      .from(nodeRunsTable)
      .where(eq(nodeRunsTable.runId, runId))
      .orderBy(asc(nodeRunsTable.ordinal), asc(nodeRunsTable.attempt))
      .all();

    const cpRow = this.storage.db
      .select()
      .from(runCheckpointsTable)
      .where(eq(runCheckpointsTable.runId, runId))
      .get();

    const artifactRows = this.storage.db
      .select()
      .from(artifactsTable)
      .where(eq(artifactsTable.runId, runId))
      .orderBy(asc(artifactsTable.createdAt))
      .all();

    const sessionByNode = new Map<string, string>();
    const sessions = this.storage.db
      .select({ id: agentSessionsTable.id, nodeRunId: agentSessionsTable.nodeRunId })
      .from(agentSessionsTable)
      .where(eq(agentSessionsTable.conversationId, row.conversationId))
      .all();
    for (const s of sessions) {
      if (s.nodeRunId) sessionByNode.set(s.nodeRunId, s.id);
    }

    return {
      run: this.hydrateRun(row),
      nodeRuns: nodeRows.map((n) => ({
        id: n.id,
        runId: n.runId,
        stepId: n.stepId,
        agentId: n.agentId,
        ordinal: n.ordinal,
        attempt: n.attempt,
        state: n.state as NodeRun["state"],
        stopReason: n.stopReason,
        errorCode: n.errorCode,
        errorMessage: n.errorMessage,
        sessionId: sessionByNode.get(n.id) ?? null,
        startedAt: n.startedAt,
        finishedAt: n.finishedAt,
        createdAt: n.createdAt,
      })),
      checkpoint: cpRow
        ? {
            runId: cpRow.runId,
            lastCompletedStepId: cpRow.lastCompletedStepId,
            lastCompletedOrdinal: cpRow.lastCompletedOrdinal,
            activeNodeRunId: cpRow.activeNodeRunId,
            workspaceBaseline: cpRow.workspaceBaseline,
            recoveryMode: cpRow.recoveryMode as RunCheckpoint["recoveryMode"],
            updatedAt: cpRow.updatedAt,
          }
        : null,
      handoffs: this.contextEngine.listHandoffsForRun(runId),
      artifacts: artifactRows.map((a) => ({
        id: a.id,
        runId: a.runId,
        nodeRunId: a.nodeRunId,
        relativePath: a.relativePath,
        kind: a.kind,
        contentHash: a.contentHash,
        size: a.size,
        createdAt: a.createdAt,
      })),
      pendingPermissions: this.permissions.listPending({ runId }),
    };
  }

  listRuns(params?: {
    projectId?: string;
    conversationId?: string;
    limit?: number;
  }): WorkflowRun[] {
    const conditions = [];
    if (params?.projectId) {
      conditions.push(eq(workflowRunsTable.projectId, params.projectId));
    }
    if (params?.conversationId) {
      conditions.push(
        eq(workflowRunsTable.conversationId, params.conversationId)
      );
    }

    const rows =
      conditions.length > 0
        ? this.storage.db
            .select()
            .from(workflowRunsTable)
            .where(and(...conditions))
            .orderBy(desc(workflowRunsTable.createdAt))
            .limit(params?.limit ?? 50)
            .all()
        : this.storage.db
            .select()
            .from(workflowRunsTable)
            .orderBy(desc(workflowRunsTable.createdAt))
            .limit(params?.limit ?? 50)
            .all();

    return rows.map((r) => this.hydrateRun(r));
  }

  async cancelRun(runId: string): Promise<WorkflowRun> {
    const detail = this.getRun(runId);
    this.permissions.cancelAllForScope({ runId });

    const control = this.activeRuns.get(runId);
    if (control) {
      control.cancelled = true;
      await Promise.allSettled(
        Array.from(control.activeClients.values()).map(async (entry) => {
          if (entry.providerSessionId) {
            await entry.client.cancel(entry.providerSessionId);
          }
        })
      );
      // Wait bounded timeout for graceful cancellation, then force close all active clients
      await Promise.race([
        control.promise,
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      await Promise.allSettled(
        Array.from(control.activeClients.values()).map((entry) =>
          entry.client.close()
        )
      );
      control.activeClients.clear();
    } else if (
      detail.run.state === "queued" ||
      detail.run.state === "running" ||
      detail.run.state === "waiting_permission" ||
      detail.run.state === "paused"
    ) {
      const now = new Date().toISOString();
      this.storage.db
        .update(workflowRunsTable)
        .set({ state: "cancelled", updatedAt: now, finishedAt: now })
        .where(eq(workflowRunsTable.id, runId))
        .run();
      this.eventBus.emit({
        projectId: detail.run.projectId,
        conversationId: detail.run.conversationId,
        runId,
        type: "run.state",
        payload: { state: "cancelled" },
      });
    }

    return this.getRun(runId).run;
  }

  pauseRunAfterCurrent(runId: string): WorkflowRun {
    const detail = this.getRun(runId);
    const control = this.activeRuns.get(runId);
    if (control) {
      control.pauseAfterCurrent = true;
    }
    this.storage.db
      .update(workflowRunsTable)
      .set({ pauseRequested: 1, updatedAt: new Date().toISOString() })
      .where(eq(workflowRunsTable.id, runId))
      .run();

    this.eventBus.emit({
      projectId: detail.run.projectId,
      conversationId: detail.run.conversationId,
      runId,
      type: "system.notice",
      payload: {
        message: "Pause scheduled at the end of the current agent step.",
      },
    });

    return this.getRun(runId).run;
  }

  async resumeRun(params: {
    runId: string;
    confirmSideEffectsReviewed?: boolean;
  }): Promise<WorkflowRun> {
    if (this.shuttingDown) {
      throw new CoreError("CANCELLED", "CodeTeams Core is shutting down.");
    }
    if (this.activeRuns.has(params.runId)) {
      throw new CoreError(
        "WORKSPACE_BUSY",
        `Run "${params.runId}" is already executing.`
      );
    }

    const detail = this.getRun(params.runId);
    const { run, checkpoint } = detail;

    if (
      run.state !== "interrupted" &&
      run.state !== "paused" &&
      run.state !== "failed"
    ) {
      throw new CoreError(
        "VALIDATION_ERROR",
        `Run "${run.id}" is in state "${run.state}" and cannot be resumed.`
      );
    }

    if (
      run.state === "interrupted" &&
      checkpoint?.recoveryMode === "needs_confirmation" &&
      !params.confirmSideEffectsReviewed
    ) {
      throw new CoreError(
        "INTERRUPTED",
        "Previous run was interrupted mid-node. Confirm that you have reviewed workspace side effects before resuming.",
        { requiresConfirmation: true }
      );
    }

    const startOrdinal = (checkpoint?.lastCompletedOrdinal ?? -1) + 1;
    if (startOrdinal >= run.workflowSnapshot.steps.length) {
      // All steps already completed before crash
      const now = new Date().toISOString();
      this.storage.db
        .update(workflowRunsTable)
        .set({ state: "completed", updatedAt: now, finishedAt: now })
        .where(eq(workflowRunsTable.id, run.id))
        .run();
      return this.getRun(run.id).run;
    }

    this.workspace.acquireLock(run.projectId, run.id);
    this.storage.db
      .update(workflowRunsTable)
      .set({
        state: "running",
        pauseRequested: 0,
        errorCode: null,
        errorMessage: null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(workflowRunsTable.id, run.id))
      .run();

    const control: ActiveRunControl = {
      runId: run.id,
      cancelled: false,
      pauseAfterCurrent: false,
      permissionMode: "ask",
      activeClients: new Map(),
      promise: Promise.resolve(),
    };
    this.activeRuns.set(run.id, control);
    control.promise = this.executeRunLoop(run.id, control, {
      resumeFromStepOrdinal: startOrdinal,
      isResume: true,
    }).finally(() => {
      this.activeRuns.delete(run.id);
      this.workspace.releaseLock(run.projectId, run.id);
    });

    return this.getRun(run.id).run;
  }

  async retryNode(params: {
    runId: string;
    nodeRunId: string;
    confirmRetry?: boolean;
  }): Promise<WorkflowRun> {
    const detail = this.getRun(params.runId);
    const targetNode = detail.nodeRuns.find((n) => n.id === params.nodeRunId);
    if (!targetNode) {
      throw new CoreError("NOT_FOUND", `Node run "${params.nodeRunId}" not found`);
    }
    if (
      targetNode.state !== "failed" &&
      targetNode.state !== "interrupted" &&
      targetNode.state !== "cancelled"
    ) {
      throw new CoreError(
        "VALIDATION_ERROR",
        `Node "${targetNode.id}" in state "${targetNode.state}" cannot be retried.`
      );
    }

    return await this.resumeRun({
      runId: params.runId,
      confirmSideEffectsReviewed: params.confirmRetry ?? true,
    });
  }

  private emitTeamSystemNotice(
    projectId: string,
    conversationId: string,
    runId: string,
    content: string,
    metadata?: Record<string, unknown>
  ): void {
    const msg = this.appendMessage({
      conversationId,
      role: "system",
      kind: "recovery_notice",
      content,
      metadata: { runId, ...(metadata ?? {}) },
    });
    this.eventBus.emit({
      projectId,
      conversationId,
      runId,
      type: "message.completed",
      payload: msg,
    });
  }

  private async executeRunLoop(
    runId: string,
    control: ActiveRunControl,
    opts: { resumeFromStepOrdinal: number; isResume: boolean }
  ): Promise<void> {
    const initial = this.getRun(runId);
    const run = initial.run;
    const project = this.getProject(run.projectId);
    const mode = resolveWorkflowMode(run.workflowSnapshot);

    if (mode === "lead_dispatch") {
      await this.executeLeadDispatchRunLoop(runId, run, project, control, opts);
      return;
    }

    await this.executeFixedFlowRunLoop(runId, run, project, control, opts);
  }

  private async executeFixedFlowRunLoop(
    runId: string,
    run: WorkflowRun,
    project: Project,
    control: ActiveRunControl,
    opts: { resumeFromStepOrdinal: number; isResume: boolean }
  ): Promise<void> {
    const steps = run.workflowSnapshot.steps;
    const edges = resolveWorkflowEdges(run.workflowSnapshot);
    const layers = computeWorkflowLayers(steps, edges) ?? steps.map((s) => [s]);
    const stepOrdinalMap = new Map(steps.map((s, idx) => [s.id, idx]));
    const stepLayerMap = new Map<string, number>();
    layers.forEach((layer, lIdx) => {
      for (const s of layer) stepLayerMap.set(s.id, lIdx);
    });
    const executionPolicy =
      run.workflowSnapshot.executionPolicy ?? "single_writer_parallel_read";

    // Pre-compute upstream ancestor step IDs so parallel branches stay scoped and merge nodes
    // receive handoffs from all their upstream branches (e.g. 2 & 3 -> 4).
    const incomingMap = new Map<string, string[]>();
    for (const e of edges) {
      const list = incomingMap.get(e.target) ?? [];
      list.push(e.source);
      incomingMap.set(e.target, list);
    }
    const getAncestorStepIds = (stepId: string): Set<string> => {
      const visited = new Set<string>();
      const queue = [...(incomingMap.get(stepId) ?? [])];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const p of incomingMap.get(cur) ?? []) {
          if (!visited.has(p)) queue.push(p);
        }
      }
      return visited;
    };

    this.setRunState(run, "running");

    const reworkCounts = new Map<string, number>();
    const pendingFeedback = new Map<
      string,
      { feedback: string; attempt: number; maxRework: number }
    >();
    const forceRerunSteps = new Set<string>();

    for (let layerIdx = 0; layerIdx < layers.length; layerIdx++) {
      if (control.cancelled) {
        this.setRunState(run, "cancelled");
        return;
      }

      const layer = layers[layerIdx]!;
      const writeStepsInLayer = layer.filter(
        (s) => (s.permission ?? "write") !== "readonly"
      );
      const useIsolatedWorktrees =
        executionPolicy === "isolated_worktrees" && writeStepsInLayer.length > 1;

      const runStepInLayer = async (
        step: WorkflowDefinition["steps"][number],
        idxInLayer: number
      ) => {
        const ordinal = stepOrdinalMap.get(step.id) ?? 0;
        const fb = pendingFeedback.get(step.id);
        const forceNewAttempt = forceRerunSteps.has(step.id);
        let wt: { worktreePath: string; gitRoot: string } | null = null;

        if (useIsolatedWorktrees && (step.permission ?? "write") !== "readonly") {
          wt = this.workspace.createIsolatedWorktree(
            project.canonicalPath,
            runId,
            step.id
          );
        }

        try {
          const res = await this.executeSingleWorkflowStep({
            runId,
            run,
            project,
            steps,
            step,
            ordinal,
            layerIdx,
            isTitleSource: layerIdx === 0 && idxInLayer === 0 && !forceNewAttempt,
            ancestorStepIds: getAncestorStepIds(step.id),
            control,
            opts,
            overrideCwd: wt?.worktreePath,
            forceNewAttempt,
            reworkFeedback: fb?.feedback,
            reworkAttempt: fb?.attempt,
            maxRework: fb?.maxRework,
          });
          if (res.ok) {
            forceRerunSteps.delete(step.id);
            pendingFeedback.delete(step.id);
            if (wt) {
              const synced = this.workspace.syncIsolatedWorktreeToMain(
                wt.worktreePath,
                project.canonicalPath
              );
              if (synced.changedFiles.length > 0) {
                this.emitTeamSystemNotice(
                  project.id,
                  run.conversationId,
                  runId,
                  `成员隔离工作区（${step.title || step.agentId}）：${synced.note}`
                );
              }
            }
          }
          return { step, res };
        } finally {
          if (wt) {
            this.workspace.removeIsolatedWorktree(wt.gitRoot, wt.worktreePath);
          }
        }
      };

      const layerResults: Array<{
        step: WorkflowDefinition["steps"][number];
        res: { ok: boolean; outputText: string; handoff?: ContextHandoff };
      }> = [];

      if (
        executionPolicy === "single_writer_parallel_read" &&
        writeStepsInLayer.length > 1 &&
        !run.workflowSnapshot.edges?.length
      ) {
        // When parallelGroupId grouped multiple write steps under single_writer_parallel_read,
        // execute readonly steps in parallel and writers sequentially.
        const readonlySteps = layer.filter((s) => s.permission === "readonly");
        if (readonlySteps.length > 0) {
          const roRes = await Promise.all(
            readonlySteps.map((s, idx) => runStepInLayer(s, idx))
          );
          layerResults.push(...roRes);
        }
        for (let i = 0; i < writeStepsInLayer.length; i++) {
          layerResults.push(await runStepInLayer(writeStepsInLayer[i]!, i));
        }
      } else {
        const parallelRes = await Promise.all(
          layer.map((step, idxInLayer) => runStepInLayer(step, idxInLayer))
        );
        layerResults.push(...parallelRes);
      }

      if (layerResults.some((item) => !item.res.ok)) {
        return;
      }

      // Check for controlled review-reject rework triggers in this wave
      let jumpToLayer: number | null = null;
      for (const { step, res } of layerResults) {
        if (!step.onRejectTargetStepId) continue;
        const maxRework = step.maxRework ?? run.workflowSnapshot.completionRules?.maxRework ?? 2;
        if (maxRework <= 0) continue;
        const verdict = parseReviewVerdict(res.outputText);
        if (verdict !== "rework") continue;

        const used = reworkCounts.get(step.id) ?? 0;
        const targetLayer = stepLayerMap.get(step.onRejectTargetStepId);
        if (targetLayer === undefined || targetLayer > layerIdx) continue;

        const targetStep = steps.find((s) => s.id === step.onRejectTargetStepId);
        if (used < maxRework) {
          const nextAttempt = used + 1;
          reworkCounts.set(step.id, nextAttempt);
          pendingFeedback.set(step.onRejectTargetStepId, {
            feedback: res.outputText.slice(0, 4000),
            attempt: nextAttempt,
            maxRework,
          });
          // Mark target layer through current layer for fresh re-execution
          for (let l = targetLayer; l <= layerIdx; l++) {
            for (const s of layers[l]!) {
              forceRerunSteps.add(s.id);
            }
          }
          this.emitTeamSystemNotice(
            project.id,
            run.conversationId,
            runId,
            `「${step.title || step.agentId}」判定需修复，退回「${targetStep?.title || targetStep?.agentId || step.onRejectTargetStepId}」返工（第 ${nextAttempt}/${maxRework} 次）。`,
            { reworkStepId: step.id, targetStepId: step.onRejectTargetStepId, attempt: nextAttempt }
          );
          jumpToLayer =
            jumpToLayer === null ? targetLayer : Math.min(jumpToLayer, targetLayer);
        } else {
          this.emitTeamSystemNotice(
            project.id,
            run.conversationId,
            runId,
            `「${step.title || step.agentId}」已达到最多返工次数（${maxRework} 次），流程继续并保留未解决问题供你确认。`,
            { reworkExhausted: true, stepId: step.id }
          );
        }
      }

      if (jumpToLayer !== null) {
        layerIdx = jumpToLayer - 1;
        continue;
      }

      // Respect pause at safe wave boundary
      if (control.pauseAfterCurrent && layerIdx < layers.length - 1) {
        this.setRunState(run, "paused");
        return;
      }
    }

    this.setRunState(run, "completed");
  }

  private async executeLeadDispatchRunLoop(
    runId: string,
    run: WorkflowRun,
    project: Project,
    control: ActiveRunControl,
    opts: { resumeFromStepOrdinal: number; isResume: boolean }
  ): Promise<void> {
    const def = run.workflowSnapshot;
    const leadAgentId = def.lead?.agentId ?? def.steps[0]?.agentId;
    if (!leadAgentId) {
      this.storage.db
        .update(workflowRunsTable)
        .set({
          errorCode: "INVALID_WORKFLOW",
          errorMessage: "Team lead agent is not configured.",
        })
        .where(eq(workflowRunsTable.id, run.id))
        .run();
      this.setRunState(run, "failed");
      return;
    }

    const members = def.members ?? [];
    const memberById = new Map(members.map((m) => [m.id, m]));
    const completionRules = def.completionRules ?? {
      requireReview: true,
      autoReworkOnReject: true,
      maxRework: 2,
    };
    const executionPolicy =
      def.executionPolicy ?? "single_writer_parallel_read";

    this.setRunState(run, "running");

    const { memory, ruleFiles } = this.getProjectMemory(project.id);
    const captureWorkspaceFingerprint = () => {
      const st = this.workspace.getStatus(project.id, project.canonicalPath);
      const diffText = st.isGitRepo
        ? this.workspace.getGitDiff(project.canonicalPath).diff
        : "";
      const filesKey = st.changedFiles
        .map((f) => `${f.status}:${f.path}`)
        .sort()
        .join("\n");
      return {
        status: st,
        fingerprint: `${filesKey}\n---\n${diffText}`,
      };
    };
    const beforeSnapshot = captureWorkspaceFingerprint();
    const wsStart = beforeSnapshot.status;
    const wsFingerprintBefore = beforeSnapshot.fingerprint;
    const leadAgent = this.getAgent(leadAgentId);
    const { secrets: leadSecrets } = this.resolveAgentEnv(leadAgent);

    let dynamicOrdinal = 0;
    const allDynamicSteps: WorkflowDefinition["steps"] = [];
    const collectedHandoffs: ContextHandoff[] = [];

    const runDynamicRoleStep = async (params: {
      stepId: string;
      agentId: string;
      title: string;
      permission: "write" | "readonly";
      promptText: string;
      isTitleSource?: boolean;
      overrideCwd?: string;
    }) => {
      const ordinal = dynamicOrdinal++;
      const stepObj: WorkflowDefinition["steps"][number] = {
        id: params.stepId,
        agentId: params.agentId,
        title: params.title,
        permission: params.permission,
      };
      allDynamicSteps.push(stepObj);
      const res = await this.executeSingleWorkflowStep({
        runId,
        run,
        project,
        steps: allDynamicSteps,
        step: stepObj,
        ordinal,
        layerIdx: ordinal,
        isTitleSource: Boolean(params.isTitleSource),
        ancestorStepIds: new Set(),
        control,
        opts,
        customPromptText: params.promptText,
        overridePermission: params.permission,
        overrideCwd: params.overrideCwd,
        forceNewAttempt: true,
      });
      if (res.handoff) {
        collectedHandoffs.push(res.handoff);
      }
      return res;
    };

    // Phase 1: Team Lead analyzes request and decides direct handling vs member dispatch
    const rosterWithNames = members.map((m) => ({
      ...m,
      agentName: this.getAgent(m.agentId).name,
    }));
    const leadPlanPrompt = this.contextEngine.buildLeadDispatchPrompt({
      objective: run.objective,
      teamName: def.name,
      leadAgentName: leadAgent.name,
      members: rosterWithNames,
      completionRules,
      ruleFiles,
      projectMemory: memory,
      workspaceStatus: wsStart,
      knownSecrets: leadSecrets,
    });

    const leadPlanRes = await runDynamicRoleStep({
      stepId: "lead-plan",
      agentId: leadAgentId,
      title: "负责人分析与调度",
      permission: "write",
      promptText: leadPlanPrompt,
      isTitleSource: true,
    });
    if (!leadPlanRes.ok || control.cancelled) return;

    const plan = parseLeadDispatchPlan(
      leadPlanRes.outputText,
      members,
      run.objective
    );

    // Phase 2: Execute delegated member tasks
    const implementerTasks: Array<{
      member: NonNullable<WorkflowDefinition["members"]>[number];
      title: string;
      instruction: string;
    }> = [];

    if (plan.strategy === "delegate" && plan.tasks.length > 0) {
      const summaryLabel = plan.tasks
        .map((t) => {
          const m = memberById.get(t.memberId);
          const name = m ? this.getAgent(m.agentId).name : t.memberId;
          return `${t.title}（${name}）`;
        })
        .join("、");
      this.emitTeamSystemNotice(
        project.id,
        run.conversationId,
        runId,
        `负责人 ${leadAgent.name} 已分派 ${plan.tasks.length} 项任务：${summaryLabel}`,
        { dispatchStrategy: "delegate", taskCount: plan.tasks.length }
      );

      // Group consecutive tasks sharing a parallelGroup (or consecutive readonly tasks) into waves
      const taskWaves: Array<typeof plan.tasks> = [];
      for (const task of plan.tasks) {
        const member = memberById.get(task.memberId);
        if (!member) continue;
        const prevWave = taskWaves.at(-1);
        const prevMember = prevWave?.[0]
          ? memberById.get(prevWave[0].memberId)
          : undefined;
        const sameGroup =
          Boolean(task.parallelGroup) &&
          prevWave?.[0]?.parallelGroup === task.parallelGroup;
        const bothReadonly =
          member.permission === "readonly" &&
          prevMember?.permission === "readonly";
        if (prevWave && (sameGroup || bothReadonly)) {
          prevWave.push(task);
        } else {
          taskWaves.push([task]);
        }
      }

      for (let wIdx = 0; wIdx < taskWaves.length; wIdx++) {
        if (control.cancelled) {
          this.setRunState(run, "cancelled");
          return;
        }
        const wave = taskWaves[wIdx]!;
        const writeTasks = wave.filter(
          (t) => (memberById.get(t.memberId)?.permission ?? "write") !== "readonly"
        );
        const useIsolated =
          executionPolicy === "isolated_worktrees" && writeTasks.length > 1;

        const execTask = async (
          task: (typeof wave)[number],
          tIdx: number
        ): Promise<boolean> => {
          const member = memberById.get(task.memberId);
          if (!member) return true;
          if (member.permission !== "readonly") {
            implementerTasks.push({
              member,
              title: task.title,
              instruction: task.instruction,
            });
          }
          const memberAgent = this.getAgent(member.agentId);
          const { secrets: mSecrets } = this.resolveAgentEnv(memberAgent);
          let wt: { worktreePath: string; gitRoot: string } | null = null;
          if (useIsolated && member.permission !== "readonly") {
            wt = this.workspace.createIsolatedWorktree(
              project.canonicalPath,
              runId,
              member.id
            );
          }
          try {
            const wsNow = this.workspace.getStatus(
              project.id,
              wt?.worktreePath ?? project.canonicalPath
            );
            const taskPrompt = this.contextEngine.buildPromptForWorkflowStep({
              objective: run.objective,
              stepIndex: wIdx,
              totalSteps: taskWaves.length,
              agentName: memberAgent.name,
              stepTitle: task.title,
              role: member.role,
              permission: member.permission,
              instruction: `${task.instruction}${member.specialty ? `\n\n你的职责擅长：${member.specialty}` : ""}`,
              inputs: ["objective", "upstream_results"],
              ruleFiles,
              projectMemory: memory,
              upstreamHandoffs: collectedHandoffs,
              workspaceStatus: wsNow,
              knownSecrets: mSecrets,
            });
            const res = await runDynamicRoleStep({
              stepId: `member-${member.id}-w${wIdx + 1}-${tIdx + 1}`,
              agentId: member.agentId,
              title: task.title,
              permission: member.permission,
              promptText: taskPrompt,
              overrideCwd: wt?.worktreePath,
            });
            if (res.ok && wt) {
              const synced = this.workspace.syncIsolatedWorktreeToMain(
                wt.worktreePath,
                project.canonicalPath
              );
              if (synced.changedFiles.length > 0) {
                this.emitTeamSystemNotice(
                  project.id,
                  run.conversationId,
                  runId,
                  `成员隔离工作区（${memberAgent.name}）：${synced.note}`
                );
              }
            }
            return res.ok;
          } finally {
            if (wt) {
              this.workspace.removeIsolatedWorktree(wt.gitRoot, wt.worktreePath);
            }
          }
        };

        if (
          executionPolicy === "single_writer_parallel_read" &&
          writeTasks.length > 1
        ) {
          const roTasks = wave.filter(
            (t) => memberById.get(t.memberId)?.permission === "readonly"
          );
          if (roTasks.length > 0) {
            const roOk = await Promise.all(
              roTasks.map((t, idx) => execTask(t, idx))
            );
            if (roOk.some((ok) => !ok)) return;
          }
          for (let i = 0; i < writeTasks.length; i++) {
            const ok = await execTask(writeTasks[i]!, i);
            if (!ok) return;
          }
        } else {
          const allOk = await Promise.all(
            wave.map((t, idx) => execTask(t, idx))
          );
          if (allOk.some((ok) => !ok)) return;
        }
      }
    }

    // Phase 3: Independent Review & Controlled Rework Loop
    const reviewers = members.filter((m) => m.role === "review");
    const afterSnapshot = captureWorkspaceFingerprint();
    const madeWorkspaceEditsThisRun =
      afterSnapshot.fingerprint !== wsFingerprintBefore;
    const shouldReview =
      completionRules.requireReview &&
      reviewers.length > 0 &&
      !plan.skipReview &&
      (plan.strategy === "delegate" || madeWorkspaceEditsThisRun);

    let unresolvedReviewFeedback: string | null = null;
    let reworkExhausted = false;

    if (shouldReview) {
      const maxRework = completionRules.autoReworkOnReject
        ? completionRules.maxRework
        : 0;

      for (let round = 0; round <= maxRework; round++) {
        if (control.cancelled) {
          this.setRunState(run, "cancelled");
          return;
        }

        const wsForReview = this.workspace.getStatus(
          project.id,
          project.canonicalPath
        );
        const diffObj = wsForReview.isGitRepo
          ? this.workspace.getGitDiff(project.canonicalPath)
          : { diff: "" };

        const reviewResults = await Promise.all(
          reviewers.map(async (rev, rIdx) => {
            const revAgent = this.getAgent(rev.agentId);
            const { secrets: rSecrets } = this.resolveAgentEnv(revAgent);
            const reviewPrompt = this.contextEngine.buildLeadReviewPrompt({
              objective: run.objective,
              reviewerName: revAgent.name,
              specialty: rev.specialty,
              upstreamHandoffs: collectedHandoffs,
              gitDiff: diffObj.diff,
              workspaceStatus: wsForReview,
              reworkRound: round,
              maxRework,
              knownSecrets: rSecrets,
            });
            const res = await runDynamicRoleStep({
              stepId: `review-${rev.id}-r${round + 1}-${rIdx + 1}`,
              agentId: rev.agentId,
              title: round === 0 ? "独立审查" : `复审（第 ${round + 1} 轮）`,
              permission: "readonly",
              promptText: reviewPrompt,
            });
            return { reviewer: rev, agent: revAgent, res };
          })
        );

        if (reviewResults.some((r) => !r.res.ok)) return;

        const rejected = reviewResults.filter(
          (r) => parseReviewVerdict(r.res.outputText) === "rework"
        );
        if (rejected.length === 0) {
          unresolvedReviewFeedback = null;
          break;
        }

        const combinedFeedback = rejected
          .map((r) => `[${r.agent.name} 审查意见]\n${r.res.outputText}`)
          .join("\n\n");
        unresolvedReviewFeedback = combinedFeedback;

        if (!completionRules.autoReworkOnReject || round >= maxRework) {
          reworkExhausted = true;
          this.emitTeamSystemNotice(
            project.id,
            run.conversationId,
            runId,
            `审查仍发现未解决问题，已达到最多返工次数（${maxRework} 次），交由负责人汇报未解决问题。`,
            { reworkExhausted: true }
          );
          break;
        }

        // Dispatch rework back to implementer (prefer delegated implementer, fallback to team implementer or lead)
        const targetImpl =
          implementerTasks.at(-1)?.member ??
          members.find((m) => m.role === "implement" && m.permission !== "readonly") ??
          members.find((m) => m.permission !== "readonly");
        const reworkAgentId = targetImpl?.agentId ?? leadAgentId;
        const reworkAgent = this.getAgent(reworkAgentId);
        const { secrets: rwSecrets } = this.resolveAgentEnv(reworkAgent);

        this.emitTeamSystemNotice(
          project.id,
          run.conversationId,
          runId,
          `审查发现问题，交回 ${reworkAgent.name} 修复（第 ${round + 1}/${maxRework} 次返工）。`,
          { reworkRound: round + 1, maxRework, agentId: reworkAgentId }
        );

        const reworkPrompt = this.contextEngine.buildPromptForWorkflowStep({
          objective: run.objective,
          stepIndex: round,
          totalSteps: maxRework,
          agentName: reworkAgent.name,
          stepTitle: `修复审查问题（第 ${round + 1} 次返工）`,
          role: "implement",
          permission: "write",
          instruction:
            implementerTasks.at(-1)?.instruction ||
            "根据审查反馈修复所有指出问题并验证。",
          inputs: ["objective", "upstream_results", "git_diff"],
          gitDiff: diffObj.diff,
          reworkFeedback: combinedFeedback,
          reworkAttempt: round + 1,
          maxRework,
          ruleFiles,
          projectMemory: memory,
          upstreamHandoffs: collectedHandoffs,
          workspaceStatus: wsForReview,
          knownSecrets: rwSecrets,
        });

        const reworkRes = await runDynamicRoleStep({
          stepId: `rework-r${round + 1}`,
          agentId: reworkAgentId,
          title: `修复返工（第 ${round + 1} 次）`,
          permission: "write",
          promptText: reworkPrompt,
        });
        if (!reworkRes.ok || control.cancelled) return;
      }
    }

    // Phase 4: Team Lead final synthesis & delivery (whenever members or reviewers participated)
    if (plan.strategy === "delegate" || shouldReview) {
      const wsFinal = this.workspace.getStatus(
        project.id,
        project.canonicalPath
      );
      const finalPrompt = this.contextEngine.buildLeadFinalDeliveryPrompt({
        objective: run.objective,
        leadAgentName: leadAgent.name,
        teamName: def.name,
        memberHandoffs: collectedHandoffs.slice(1),
        unresolvedReviewFeedback,
        reworkExhausted,
        workspaceStatus: wsFinal,
        knownSecrets: leadSecrets,
      });
      const finalRes = await runDynamicRoleStep({
        stepId: "lead-summary",
        agentId: leadAgentId,
        title: "负责人整合交付",
        permission: "write",
        promptText: finalPrompt,
      });
      if (!finalRes.ok || control.cancelled) return;
    }

    this.setRunState(run, "completed");
  }

  private async executeSingleWorkflowStep(ctx: {
    runId: string;
    run: WorkflowRun;
    project: Project;
    steps: WorkflowDefinition["steps"];
    step: WorkflowDefinition["steps"][number];
    ordinal: number;
    layerIdx: number;
    isTitleSource: boolean;
    ancestorStepIds: Set<string>;
    control: ActiveRunControl;
    opts: { resumeFromStepOrdinal: number; isResume: boolean };
    customPromptText?: string;
    overridePermission?: "write" | "readonly";
    overrideCwd?: string;
    forceNewAttempt?: boolean;
    reworkFeedback?: string;
    reworkAttempt?: number;
    maxRework?: number;
  }): Promise<{ ok: boolean; outputText: string; handoff?: ContextHandoff }> {
    const {
      runId,
      run,
      project,
      steps,
      step,
      ordinal,
      layerIdx,
      isTitleSource,
      ancestorStepIds,
      control,
      opts,
      customPromptText,
      overridePermission,
      overrideCwd,
      forceNewAttempt = false,
      reworkFeedback,
      reworkAttempt,
      maxRework,
    } = ctx;

    if (control.cancelled) {
      this.setRunState(run, "cancelled");
      return { ok: false, outputText: "" };
    }

    const agent = this.getAgent(step.agentId);
    const effectiveCwd = overrideCwd || project.canonicalPath;
    const effectivePermission =
      overridePermission ?? step.permission ?? "write";

    // Determine node_run record (use pending attempt 1 on initial run, or allocate next attempt on resume/retry/rework)
    const existingNodesForStep = this.storage.db
      .select()
      .from(nodeRunsTable)
      .where(
        and(
          eq(nodeRunsTable.runId, runId),
          eq(nodeRunsTable.stepId, step.id)
        )
      )
      .orderBy(desc(nodeRunsTable.attempt))
      .all();

    const latestForStep = existingNodesForStep[0];
    if (!forceNewAttempt && latestForStep?.state === "completed") {
      // Already committed before restart: NEVER re-run completed nodes!
      return { ok: true, outputText: "" };
    }

    let nodeRunId: string;
    let attempt: number;
    const now = new Date().toISOString();

    if (latestForStep && latestForStep.state === "pending") {
      nodeRunId = latestForStep.id;
      attempt = latestForStep.attempt;
      this.storage.db
        .update(nodeRunsTable)
        .set({ state: "running", startedAt: now })
        .where(eq(nodeRunsTable.id, nodeRunId))
        .run();
    } else {
      nodeRunId = randomUUID();
      attempt = (latestForStep?.attempt ?? 0) + 1;
      this.storage.db
        .insert(nodeRunsTable)
        .values({
          id: nodeRunId,
          runId,
          stepId: step.id,
          agentId: step.agentId,
          ordinal,
          attempt,
          state: "running",
          stopReason: null,
          errorCode: null,
          errorMessage: null,
          startedAt: now,
          finishedAt: null,
          createdAt: now,
        })
        .run();
    }

    this.storage.db
      .update(runCheckpointsTable)
      .set({ activeNodeRunId: nodeRunId, updatedAt: now })
      .where(eq(runCheckpointsTable.runId, runId))
      .run();

    this.eventBus.emit({
      projectId: project.id,
      conversationId: run.conversationId,
      runId,
      nodeRunId,
      type: "node.state",
      payload: {
        stepId: step.id,
        agentId: step.agentId,
        ordinal,
        attempt,
        state: "running",
      },
    });

    const stepStartSeq = this.eventBus.getLatestSeq();
    const { env, secrets } = this.resolveAgentEnv(agent);
    const segments: TurnSegment[] = [];
    let disconnected = false;
    let disconnectReason = "";
    let replayingHistory = false;
      const priorToolCallIds = this.collectPriorConversationToolCallIds(
        run.conversationId
      );
      let localSessionId = "";
      let client: AcpAgentClient | null = null;
      let init: acp.InitializeResponse | null = null;
      let configSignature = "";
      let stepCompletedCleanly = false;

      const stepCallbacks: NonNullable<
        ConstructorParameters<typeof AcpAgentClient>[0]["callbacks"]
      > = {
        onSessionUpdate: (notification) => {
          const update = notification.update;
          if (replayingHistory) {
            if (
              (update.sessionUpdate === "tool_call" ||
                update.sessionUpdate === "tool_call_update") &&
              update.toolCallId
            ) {
              priorToolCallIds.add(update.toolCallId);
            }
            return;
          }
          if (update.sessionUpdate === "agent_message_chunk") {
            if (update.content.type === "text") {
              const delta = stripCodexConfigWarningChunk(
                agent.id,
                redactSecrets(update.content.text, secrets)
              );
              if (!delta) return;
              appendTextSegment(segments, delta);
              this.eventBus.emit({
                projectId: project.id,
                conversationId: run.conversationId,
                runId,
                nodeRunId,
                sessionId: localSessionId || undefined,
                type: "message.delta",
                payload: { agentId: agent.id, stepId: step.id, text: delta },
              });
            }
          } else if (update.sessionUpdate === "agent_thought_chunk") {
            if (update.content.type === "text") {
              const delta = redactSecrets(update.content.text, secrets);
              appendThoughtSegment(segments, delta);
              this.eventBus.emit({
                projectId: project.id,
                conversationId: run.conversationId,
                runId,
                nodeRunId,
                sessionId: localSessionId || undefined,
                type: "thought.delta",
                payload: { agentId: agent.id, stepId: step.id, text: delta },
              });
            }
          } else if (update.sessionUpdate === "tool_call") {
            if (update.toolCallId && priorToolCallIds.has(update.toolCallId)) {
              return;
            }
            const locations = (update.locations ?? []).map((loc) => ({
              path: loc.path,
              line: loc.line ?? null,
            }));
            const rawInputPreview = summarizeAcpValue(update.rawInput, secrets);
            const diffs = extractToolDiffs(
              update.content,
              update.rawInput,
              locations,
              update.kind ?? null,
              secrets
            );
            upsertToolSegment(segments, {
              toolCallId: update.toolCallId,
              agentId: agent.id,
              title: update.title,
              kind: update.kind ?? null,
              status: update.status ?? "in_progress",
              locations,
              rawInputPreview,
              diffs,
            });
            this.eventBus.emit({
              projectId: project.id,
              conversationId: run.conversationId,
              runId,
              nodeRunId,
              sessionId: localSessionId || undefined,
              type: "tool.started",
              payload: {
                agentId: agent.id,
                toolCallId: update.toolCallId,
                title: update.title,
                kind: update.kind ?? null,
                status: update.status ?? "in_progress",
                locations,
                rawInputPreview,
                ...(diffs.length > 0 ? { diffs } : {}),
              },
            });
          } else if (update.sessionUpdate === "tool_call_update") {
            if (update.toolCallId && priorToolCallIds.has(update.toolCallId)) {
              return;
            }
            const locations = update.locations
              ? update.locations.map((loc) => ({
                  path: loc.path,
                  line: loc.line ?? null,
                }))
              : undefined;
            const rawInputPreview = summarizeAcpValue(update.rawInput, secrets);
            const rawOutputPreview = summarizeAcpValue(
              update.rawOutput,
              secrets
            );
            const contentPreview = extractToolContentPreview(
              update.content,
              secrets
            );
            const diffs = extractToolDiffs(
              update.content,
              update.rawInput,
              locations,
              update.kind ?? null,
              secrets
            );
            upsertToolSegment(segments, {
              toolCallId: update.toolCallId,
              agentId: agent.id,
              title: update.title ?? null,
              kind: update.kind ?? null,
              status: update.status ?? null,
              locations,
              rawInputPreview,
              rawOutputPreview,
              contentPreview,
              diffs,
            });
            this.eventBus.emit({
              projectId: project.id,
              conversationId: run.conversationId,
              runId,
              nodeRunId,
              sessionId: localSessionId || undefined,
              type:
                update.status === "completed" || update.status === "failed"
                  ? "tool.completed"
                  : "tool.updated",
              payload: {
                agentId: agent.id,
                toolCallId: update.toolCallId,
                title: update.title ?? null,
                kind: update.kind ?? null,
                status: update.status ?? null,
                locations,
                rawInputPreview,
                rawOutputPreview,
                contentPreview,
                ...(diffs.length > 0 ? { diffs } : {}),
              },
            });
          } else if (update.sessionUpdate === "plan") {
            upsertPlanSegment(segments, agent.id, update.entries);
            this.eventBus.emit({
              projectId: project.id,
              conversationId: run.conversationId,
              runId,
              nodeRunId,
              sessionId: localSessionId || undefined,
              type: "plan.updated",
              payload: { agentId: agent.id, entries: update.entries },
            });
          } else if (update.sessionUpdate === "session_info_update") {
            this.applyAcpSessionTitle({
              conversationId: run.conversationId,
              agentId: agent.id,
              rawTitle: update.title,
              secrets,
              allowUpdate: isTitleSource,
            });
          }
        },
        onPermissionRequest: async (acpRequest) => {
          if (
            effectivePermission === "readonly" &&
            isMutatingToolPermission(
              acpRequest.toolCall?.kind,
              acpRequest.toolCall?.title
            )
          ) {
            const rejectOpt = acpRequest.options.find(
              (o) => o.kind === "reject_once" || o.kind === "reject_always"
            );
            return rejectOpt
              ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
              : { outcome: { outcome: "cancelled" } };
          }
          const autoApprove = control.permissionMode === "full_access";
          if (autoApprove && acpRequest.toolCall?.toolCallId) {
            upsertToolSegment(segments, {
              toolCallId: acpRequest.toolCall.toolCallId,
              agentId: agent.id,
              title: acpRequest.toolCall.title ?? null,
              kind: acpRequest.toolCall.kind ?? null,
              autoApproved: true,
            });
          }
          return await this.permissions.requestPermission({
            projectId: project.id,
            conversationId: run.conversationId,
            runId,
            nodeRunId,
            sessionId: localSessionId || "pending",
            agentId: agent.id,
            acpRequest,
            autoApprove,
            onWaiting: () => {
              this.setNodeState(
                project.id,
                run.conversationId,
                runId,
                nodeRunId,
                step.id,
                agent.id,
                ordinal,
                attempt,
                "waiting_permission"
              );
              this.setRunState(run, "waiting_permission");
            },
            onResumed: () => {
              if (!control.cancelled) {
                this.setNodeState(
                  project.id,
                  run.conversationId,
                  runId,
                  nodeRunId,
                  step.id,
                  agent.id,
                  ordinal,
                  attempt,
                  "running"
                );
                this.setRunState(run, "running");
              }
            },
          });
        },
        onDisconnect: ({ exitCode, reason }) => {
          disconnected = true;
          disconnectReason = `${reason} (exit=${exitCode})`;
        },
      };

      try {
        const acquired = await this.acquireOrConnectClient({
          agent,
          cwd: effectiveCwd,
          scope: `workflow:${run.id}:${step.id}`,
          env,
          secrets,
          callbacks: stepCallbacks,
        });
        client = acquired.client;
        init = acquired.init;
        configSignature = acquired.configSignature;
        control.activeClients.set(nodeRunId, { client, providerSessionId: null });
        const connNow = new Date().toISOString();

        const wfCaps = (init.agentCapabilities ?? {}) as Record<string, unknown>;
        const wfAuthMeta: StoredAgentAuthMeta = {
          authMethods: parseAcpAuthMethods(init),
          supportsLogout: detectSupportsLogout(wfCaps),
          authUser: extractAcpAuthUser(init) ?? agent.status.authUser ?? null,
          protocolVersion: init.protocolVersion,
        };
        this.storage.db
          .update(agentsTable)
          .set({
            verification: "verified",
            installedVersion: init.agentInfo?.version ?? agent.installedVersion ?? null,
            capabilitiesJson: this.packCapabilitiesForAgent(
              agent.id,
              wfCaps,
              wfAuthMeta
            ),
            lastTestedAt: connNow,
            lastError: null,
            updatedAt: connNow,
          })
          .where(eq(agentsTable.id, agent.id))
          .run();

        // Check if resuming an interrupted node with a prior native session
        let providerSessionId: string;
        let recoveryMode: RunCheckpoint["recoveryMode"] = "none";

        const priorInterruptedSession =
          opts.isResume && ordinal === opts.resumeFromStepOrdinal && latestForStep
            ? this.storage.db
                .select()
                .from(agentSessionsTable)
                .where(eq(agentSessionsTable.nodeRunId, latestForStep.id))
                .orderBy(desc(agentSessionsTable.updatedAt))
                .limit(1)
                .get()
            : undefined;

        if (
          priorInterruptedSession?.providerSessionId &&
          client.supportsLoadSession
        ) {
          try {
            replayingHistory = true;
            localSessionId = priorInterruptedSession.id;
            await client.loadSession(
              priorInterruptedSession.providerSessionId,
              effectiveCwd
            );
            await client.flushUpdates();
            replayingHistory = false;
            providerSessionId = priorInterruptedSession.providerSessionId;
            recoveryMode = "session_resumed";
            this.storage.db
              .update(agentSessionsTable)
              .set({
                nodeRunId,
                state: "active",
                updatedAt: connNow,
              })
              .where(eq(agentSessionsTable.id, localSessionId))
              .run();

            this.appendMessage({
              conversationId: run.conversationId,
              sessionId: localSessionId,
              nodeRunId,
              agentId: agent.id,
              role: "system",
              kind: "recovery_notice",
              content: `已恢复原生会话（${agent.name} · session/load），继续执行节点 ${ordinal + 1}。`,
              metadata: { recoveryMode: "session_resumed", runId, nodeRunId },
            });
          } catch {
            replayingHistory = false;
            const created = await client.newSession(effectiveCwd);
            providerSessionId = created.sessionId;
            await applyAcpPermissionModeIfAdvertised(
              client,
              providerSessionId,
              created,
              control.permissionMode
            );
            localSessionId = randomUUID();
            recoveryMode = "context_rebuilt";
            this.storage.db
              .insert(agentSessionsTable)
              .values({
                id: localSessionId,
                conversationId: run.conversationId,
                nodeRunId,
                agentId: agent.id,
                providerSessionId,
                cwd: effectiveCwd,
                runtimeVersion: init.agentInfo?.version ?? null,
                canLoadSession: client.supportsLoadSession ? 1 : 0,
                state: "active",
                createdAt: connNow,
                updatedAt: connNow,
              })
              .run();

            this.appendMessage({
              conversationId: run.conversationId,
              sessionId: localSessionId,
              nodeRunId,
              agentId: agent.id,
              role: "system",
              kind: "recovery_notice",
              content: `原生会话不可用，已为 ${agent.name} 重建上下文并创建替代会话（非无损续跑）。`,
              metadata: { recoveryMode: "context_rebuilt", runId, nodeRunId },
            });
          }
        } else {
          const created = await client.newSession(effectiveCwd);
          providerSessionId = created.sessionId;
          await applyAcpPermissionModeIfAdvertised(
            client,
            providerSessionId,
            created,
            control.permissionMode
          );
          localSessionId = randomUUID();
          if (opts.isResume && ordinal === opts.resumeFromStepOrdinal) {
            recoveryMode = "context_rebuilt";
            this.appendMessage({
              conversationId: run.conversationId,
              sessionId: localSessionId,
              nodeRunId,
              agentId: agent.id,
              role: "system",
              kind: "recovery_notice",
              content: `已为 ${agent.name} 重建上下文并继续执行（原生 session/load 未支持或无可用会话）。`,
              metadata: { recoveryMode: "context_rebuilt", runId, nodeRunId },
            });
          }
          this.storage.db
            .insert(agentSessionsTable)
            .values({
              id: localSessionId,
              conversationId: run.conversationId,
              nodeRunId,
              agentId: agent.id,
              providerSessionId,
              cwd: effectiveCwd,
              runtimeVersion: init.agentInfo?.version ?? null,
              canLoadSession: client.supportsLoadSession ? 1 : 0,
              state: "active",
              createdAt: connNow,
              updatedAt: connNow,
            })
            .run();
        }

        control.activeClients.set(nodeRunId, { client, providerSessionId });

        if (recoveryMode !== "none") {
          this.storage.db
            .update(runCheckpointsTable)
            .set({ recoveryMode, updatedAt: new Date().toISOString() })
            .where(eq(runCheckpointsTable.runId, runId))
            .run();
        }

        // Build deterministic context prompt from objective, rules, memory, upstream handoffs & workspace.
        // For DAG graphs, filter handoffs strictly to this step's upstream ancestors (so parallel
        // branches stay focused and merge nodes receive handoffs from all converging branches).
        const { memory, ruleFiles } = this.getProjectMemory(project.id);
        const allHandoffs = this.contextEngine.listHandoffsForRun(runId);
        let upstreamHandoffs = allHandoffs;
        if (ancestorStepIds.size > 0) {
          const ancestorNodeRows = this.storage.db
            .select({ id: nodeRunsTable.id, stepId: nodeRunsTable.stepId })
            .from(nodeRunsTable)
            .where(eq(nodeRunsTable.runId, runId))
            .all();
          const ancestorNodeIds = new Set(
            ancestorNodeRows
              .filter((r) => ancestorStepIds.has(r.stepId))
              .map((r) => r.id)
          );
          upstreamHandoffs = allHandoffs.filter((h) =>
            ancestorNodeIds.has(h.sourceNodeRunId)
          );
        } else if (layerIdx === 0) {
          upstreamHandoffs = [];
        }
        const wsBefore = this.workspace.getStatus(
          project.id,
          effectiveCwd
        );
        const stepGitDiff =
          step.inputs?.includes("git_diff") && wsBefore.isGitRepo
            ? this.workspace.getGitDiff(effectiveCwd).diff
            : undefined;

        const promptText =
          customPromptText ??
          this.contextEngine.buildPromptForWorkflowStep({
            objective: run.objective,
            stepIndex: ordinal,
            totalSteps: steps.length,
            agentName: agent.name,
            stepTitle: step.title,
            role: step.role,
            permission: effectivePermission,
            instruction: step.instruction,
            inputs: step.inputs,
            doneCriteria: step.doneCriteria,
            gitDiff: stepGitDiff,
            reworkFeedback,
            reworkAttempt,
            maxRework,
            ruleFiles,
            projectMemory: memory,
            upstreamHandoffs,
            workspaceStatus: wsBefore,
            knownSecrets: secrets,
          });

        const promptRes = await client.prompt(providerSessionId, [
          { type: "text", text: promptText },
        ]);

        finalizeOpenThought(segments);
        const outputText = joinTextSegments(segments);

        // NEVER treat non-end_turn stopReason, cancellation, or disconnect as normal completion!
        if (control.cancelled || promptRes.stopReason === "cancelled") {
          this.failOrInterruptNode({
            project,
            run,
            nodeRunId,
            stepId: step.id,
            agentId: agent.id,
            ordinal,
            attempt,
            localSessionId,
            nodeState: "cancelled",
            runState: "cancelled",
            stopReason: promptRes.stopReason,
            errorCode: "CANCELLED",
            errorMessage: "Execution cancelled by user.",
            partialOutput: outputText,
          });
          return { ok: false, outputText };
        }

        if (disconnected || promptRes.stopReason !== "end_turn") {
          const isRefusal = promptRes.stopReason === "refusal";
          this.failOrInterruptNode({
            project,
            run,
            nodeRunId,
            stepId: step.id,
            agentId: agent.id,
            ordinal,
            attempt,
            localSessionId,
            nodeState: disconnected ? "interrupted" : "failed",
            runState: disconnected ? "interrupted" : "failed",
            stopReason: promptRes.stopReason,
            errorCode: isRefusal
              ? "PERMISSION_DENIED"
              : disconnected
                ? "INTERRUPTED"
                : "ACP_PROTOCOL_ERROR",
            errorMessage: disconnected
              ? `Agent disconnected mid-turn: ${disconnectReason}`
              : `Agent stopped with non-normal stopReason "${promptRes.stopReason}". Downstream steps were NOT scheduled.`,
            partialOutput: outputText,
          });
          return { ok: false, outputText };
        }

        // Clean internal orchestration control tags before persisting user-visible text/handoff
        const displayOutputText = stripTeamControlTags(outputText);
        const displaySegments = segments
          .map((seg) =>
            seg.type === "text"
              ? { ...seg, text: stripTeamControlTags(seg.text) }
              : seg
          )
          .filter((seg) => seg.type !== "text" || seg.text.length > 0);

        // Persist transcript artifact atomically to disk BEFORE DB commit
        const transcriptArtifact = this.storage.writeArtifactFile(
          project.id,
          runId,
          `step-${ordinal + 1}-${agent.id}-attempt-${attempt}.md`,
          `# Step ${ordinal + 1}: ${agent.name}\n\n${displayOutputText || "(No text output)"}\n`
        );

        // Optional fault injection hook for durability testing (before atomic commit)
        if (this.options.onBeforeNodeCommit) {
          await this.options.onBeforeNodeCommit(step.id, nodeRunId);
        }

        const wsAfter = this.workspace.getStatus(
          project.id,
          effectiveCwd
        );
        const stepEndSeq = this.eventBus.getLatestSeq();
        const doneNow = new Date().toISOString();

        // Persist assistant message first
        const assistantMsg = this.appendMessage({
          conversationId: run.conversationId,
          sessionId: localSessionId,
          nodeRunId,
          agentId: agent.id,
          role: "assistant",
          kind: "text",
          content:
            displayOutputText.trim() ||
            `(${agent.name} completed its turn without text output.)`,
          metadata: {
            runId,
            stepId: step.id,
            ordinal,
            attempt,
            stopReason: promptRes.stopReason,
            ...(displaySegments.length > 0 ? { segments: displaySegments } : {}),
          },
        });

        let savedHandoff!: ContextHandoff & { id: string; createdAt: string };

        // ATOMIC COMMIT: artifact + context_handoff + node_run completed + checkpoint!
        this.storage.sqlite.transaction(() => {
          this.storage.db
            .insert(artifactsTable)
            .values({
              id: randomUUID(),
              runId,
              nodeRunId,
              relativePath: transcriptArtifact.relativePath,
              kind: "step_transcript",
              contentHash: transcriptArtifact.contentHash,
              size: transcriptArtifact.size,
              createdAt: doneNow,
            })
            .run();

          const handoffPayload = this.contextEngine.buildHandoffPayload({
            runId,
            sourceNodeRunId: nodeRunId,
            sourceAgentId: agent.id,
            objective: run.objective,
            rawOutputText: displayOutputText,
            workspaceStatus: wsAfter,
            sourceEventRange: [stepStartSeq, stepEndSeq],
            knownSecrets: secrets,
          });
          savedHandoff = this.contextEngine.persistHandoff(handoffPayload);

          this.storage.db
            .update(nodeRunsTable)
            .set({
              state: "completed",
              stopReason: promptRes.stopReason,
              finishedAt: doneNow,
            })
            .where(eq(nodeRunsTable.id, nodeRunId))
            .run();

          this.storage.db
            .update(agentSessionsTable)
            .set({ state: "idle", updatedAt: doneNow })
            .where(eq(agentSessionsTable.id, localSessionId))
            .run();

          this.storage.db
            .update(runCheckpointsTable)
            .set({
              lastCompletedStepId: step.id,
              lastCompletedOrdinal: ordinal,
              activeNodeRunId: null,
              workspaceBaseline: wsAfter.head,
              updatedAt: doneNow,
            })
            .where(eq(runCheckpointsTable.runId, runId))
            .run();
        })();

        this.eventBus.emit({
          projectId: project.id,
          conversationId: run.conversationId,
          runId,
          nodeRunId,
          sessionId: localSessionId,
          type: "message.completed",
          payload: assistantMsg,
        });

        this.eventBus.emit({
          projectId: project.id,
          conversationId: run.conversationId,
          runId,
          nodeRunId,
          type: "context.handoff.saved",
          payload: savedHandoff,
        });

        this.eventBus.emit({
          projectId: project.id,
          conversationId: run.conversationId,
          runId,
          nodeRunId,
          type: "node.state",
          payload: {
            stepId: step.id,
            agentId: agent.id,
            ordinal,
            attempt,
            state: "completed",
            stopReason: promptRes.stopReason,
          },
        });

        this.eventBus.emit({
          projectId: project.id,
          conversationId: run.conversationId,
          runId,
          type: "workspace.changed",
          payload: wsAfter,
        });

        stepCompletedCleanly = true;
        return { ok: true, outputText, handoff: savedHandoff };
      } catch (err) {
        const rawErrMsg = err instanceof Error ? err.message : String(err);
        const transportDropped =
          disconnected ||
          !client?.isConnected ||
          /closed|disconnect|aborted|eof|broken pipe|exited/i.test(rawErrMsg);
        const errCode =
          err instanceof CoreError
            ? err.code
            : transportDropped
              ? "INTERRUPTED"
              : "ACP_PROTOCOL_ERROR";
        const errMsg = redactSecrets(rawErrMsg, secrets);
        const isInterrupted =
          transportDropped ||
          errCode === "INTERRUPTED" ||
          errCode === "SESSION_UNAVAILABLE";

        this.failOrInterruptNode({
          project,
          run,
          nodeRunId,
          stepId: step.id,
          agentId: agent.id,
          ordinal,
          attempt,
          localSessionId: localSessionId || null,
          nodeState: control.cancelled
            ? "cancelled"
            : isInterrupted
              ? "interrupted"
              : "failed",
          runState: control.cancelled
            ? "cancelled"
            : isInterrupted
              ? "interrupted"
              : "failed",
          stopReason: null,
          errorCode: control.cancelled ? "CANCELLED" : errCode,
          errorMessage: errMsg,
          partialOutput: joinTextSegments(segments),
        });
        return { ok: false, outputText: joinTextSegments(segments) };
      } finally {
        const completedProviderSessionId =
          control.activeClients.get(nodeRunId)?.providerSessionId ?? null;
        control.activeClients.delete(nodeRunId);
        if (client) {
          if (
            !overrideCwd &&
            stepCompletedCleanly &&
            !control.cancelled &&
            !disconnected &&
            client.isConnected &&
            init
          ) {
            await this.releaseWarmClient({
              agentId: agent.id,
              cwd: project.canonicalPath,
              scope: `workflow:${run.id}:${step.id}`,
              configSignature,
              client,
              initResult: init,
              onIdleSessionUpdate:
                isTitleSource && completedProviderSessionId
                  ? (notification) => {
                      if (
                        notification.sessionId === completedProviderSessionId &&
                        notification.update.sessionUpdate ===
                          "session_info_update"
                      ) {
                        this.applyAcpSessionTitle({
                          conversationId: run.conversationId,
                          agentId: agent.id,
                          rawTitle: notification.update.title,
                          secrets,
                          allowUpdate: true,
                        });
                      }
                    }
                  : undefined,
            });
          } else {
            await client.close();
          }
        }
      }
  }

  private failOrInterruptNode(params: {
    project: Project;
    run: WorkflowRun;
    nodeRunId: string;
    stepId: string;
    agentId: string;
    ordinal: number;
    attempt: number;
    localSessionId: string | null;
    nodeState: "failed" | "interrupted" | "cancelled";
    runState: "failed" | "interrupted" | "cancelled";
    stopReason: string | null;
    errorCode: string;
    errorMessage: string;
    partialOutput: string;
  }): void {
    const now = new Date().toISOString();

    this.storage.sqlite.transaction(() => {
      this.storage.db
        .update(nodeRunsTable)
        .set({
          state: params.nodeState,
          stopReason: params.stopReason,
          errorCode: params.errorCode,
          errorMessage: params.errorMessage,
          finishedAt: now,
        })
        .where(eq(nodeRunsTable.id, params.nodeRunId))
        .run();

      this.storage.db
        .update(workflowRunsTable)
        .set({
          state: params.runState,
          errorCode: params.errorCode,
          errorMessage: params.errorMessage,
          updatedAt: now,
          finishedAt: params.runState === "interrupted" ? null : now,
        })
        .where(eq(workflowRunsTable.id, params.run.id))
        .run();

      if (params.localSessionId) {
        this.storage.db
          .update(agentSessionsTable)
          .set({
            state: params.nodeState === "interrupted" ? "interrupted" : "failed",
            updatedAt: now,
          })
          .where(eq(agentSessionsTable.id, params.localSessionId))
          .run();
      }

      if (params.runState === "interrupted") {
        this.storage.db
          .update(runCheckpointsTable)
          .set({
            recoveryMode: "needs_confirmation",
            updatedAt: now,
          })
          .where(eq(runCheckpointsTable.runId, params.run.id))
          .run();
      }
    })();

    if (params.partialOutput.trim().length > 0) {
      this.appendMessage({
        conversationId: params.run.conversationId,
        sessionId: params.localSessionId,
        nodeRunId: params.nodeRunId,
        agentId: params.agentId,
        role: "assistant",
        kind: "text",
        content: params.partialOutput.trim(),
        metadata: { partial: true, state: params.nodeState },
      });
    }

    if (params.runState !== "cancelled" && params.errorCode !== "CANCELLED") {
      const errMsg = this.appendMessage({
        conversationId: params.run.conversationId,
        sessionId: params.localSessionId,
        nodeRunId: params.nodeRunId,
        agentId: params.agentId,
        role: "system",
        kind: params.runState === "interrupted" ? "recovery_notice" : "error",
        content: params.errorMessage,
        metadata: {
          errorCode: params.errorCode,
          stopReason: params.stopReason,
          nodeRunId: params.nodeRunId,
        },
      });

      this.eventBus.emit({
        projectId: params.project.id,
        conversationId: params.run.conversationId,
        runId: params.run.id,
        nodeRunId: params.nodeRunId,
        type: "message.completed",
        payload: errMsg,
      });
    }

    this.eventBus.emit({
      projectId: params.project.id,
      conversationId: params.run.conversationId,
      runId: params.run.id,
      nodeRunId: params.nodeRunId,
      type: "node.state",
      payload: {
        stepId: params.stepId,
        agentId: params.agentId,
        ordinal: params.ordinal,
        attempt: params.attempt,
        state: params.nodeState,
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
      },
    });

    this.eventBus.emit({
      projectId: params.project.id,
      conversationId: params.run.conversationId,
      runId: params.run.id,
      type: "run.state",
      payload: {
        state: params.runState,
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
      },
    });
  }

  private setNodeState(
    projectId: string,
    conversationId: string,
    runId: string,
    nodeRunId: string,
    stepId: string,
    agentId: string,
    ordinal: number,
    attempt: number,
    state: NodeRun["state"]
  ): void {
    this.storage.db
      .update(nodeRunsTable)
      .set({ state })
      .where(eq(nodeRunsTable.id, nodeRunId))
      .run();

    this.eventBus.emit({
      projectId,
      conversationId,
      runId,
      nodeRunId,
      type: "node.state",
      payload: { stepId, agentId, ordinal, attempt, state },
    });
  }

  private setRunState(run: WorkflowRun, state: WorkflowRun["state"]): void {
    const now = new Date().toISOString();
    const isTerminal =
      state === "completed" || state === "cancelled" || state === "failed";
    this.storage.db
      .update(workflowRunsTable)
      .set({
        state,
        updatedAt: now,
        ...(isTerminal ? { finishedAt: now } : {}),
      })
      .where(eq(workflowRunsTable.id, run.id))
      .run();

    this.eventBus.emit({
      projectId: run.projectId,
      conversationId: run.conversationId,
      runId: run.id,
      type: "run.state",
      payload: { state },
    });
  }

  private hydrateRun(row: typeof workflowRunsTable.$inferSelect): WorkflowRun {
    return {
      id: row.id,
      conversationId: row.conversationId,
      projectId: row.projectId,
      workflowId: row.workflowId,
      workflowVersionId: row.workflowVersionId,
      workflowSnapshot: JSON.parse(
        row.workflowSnapshotJson
      ) as WorkflowDefinition,
      objective: row.objective,
      state: row.state as WorkflowRun["state"],
      pauseRequested: row.pauseRequested === 1,
      workspaceBaselineHead: row.workspaceBaselineHead,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      finishedAt: row.finishedAt,
    };
  }

  // =========================================================================
  // Settings, Storage, Export & Shutdown
  // =========================================================================

  getAllSettings(): Record<string, unknown> {
    const rows = this.storage.db.select().from(settingsTable).all();
    const out: Record<string, unknown> = {
      language: "zh-CN",
      theme: "light",
    };
    for (const r of rows) {
      if (r.key === "agent_env_store") continue;
      try {
        out[r.key] = JSON.parse(r.valueJson);
      } catch {
        out[r.key] = r.valueJson;
      }
    }
    return out;
  }

  setSetting(key: string, value: unknown): Record<string, unknown> {
    const now = new Date().toISOString();
    this.storage.db
      .insert(settingsTable)
      .values({ key, valueJson: JSON.stringify(value), updatedAt: now })
      .onConflictDoUpdate({
        target: settingsTable.key,
        set: { valueJson: JSON.stringify(value), updatedAt: now },
      })
      .run();
    return this.getAllSettings();
  }

  exportRecords(projectId?: string) {
    const projects = projectId
      ? [this.getProject(projectId)]
      : this.listProjects(true);
    const conversations = this.listConversations({
      projectId,
      includeArchived: true,
    });
    const workflows = this.listWorkflows(projectId);
    const runs = this.listRuns({ projectId, limit: 200 });
    return {
      exportedAt: new Date().toISOString(),
      schemaVersion: 1,
      projects,
      workflows,
      conversations: conversations.map((c) => ({
        ...c,
        messages: this.listMessages(c.id),
      })),
      runs: runs.map((r) => this.getRun(r.id)),
    };
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;

    // Mark active single-agent turns cancelled and release any pending permissions
    const activeTurns = Array.from(this.activeChatTurns.values());
    for (const turn of activeTurns) {
      turn.cancelled = true;
    }
    this.permissions.cancelAll();

    // Cancel active workflow runs gracefully with bounded timeout
    const runIds = Array.from(this.activeRuns.keys());
    await Promise.allSettled(runIds.map((id) => this.cancelRun(id)));

    // Close live chat ACP clients
    const chatClients = Array.from(this.liveChatClients.values());
    this.liveChatClients.clear();
    await Promise.allSettled(
      chatClients.map(async (c) => {
        await c.client.cancel(c.providerSessionId);
        await c.client.close();
      })
    );

    if (activeTurns.length > 0) {
      await Promise.race([
        Promise.allSettled(activeTurns.map((t) => t.promise)),
        new Promise<void>((r) => setTimeout(r, 2000)),
      ]);
    }

    // Cancel any active headless browser-auth processes
    const authAgentIds = Array.from(this.activeBrowserAuthProcs.keys());
    await Promise.allSettled(
      authAgentIds.map((id) => this.cancelBrowserAuth(id))
    );

    // Close all warm pooled ACP clients
    const warmClients = Array.from(this.warmPool.values());
    this.warmPool.clear();
    await Promise.allSettled(
      warmClients.map(async (entry) => {
        clearTimeout(entry.idleTimer);
        await entry.client.close();
      })
    );

    this.storage.close();
  }
}
