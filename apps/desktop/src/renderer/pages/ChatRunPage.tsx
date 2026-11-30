import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useAtom, useAtomValue } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  FileText,
  GitBranch,
  Image as ImageIcon,
  PanelRight,
  Paperclip,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  X,
} from "lucide-react";
import {
  duoFolder,
  duoShield,
  duoShieldCheck,
  duoZap,
  KubaiIcon,
} from "../components/kubai";
import type {
  ActiveChatTurn,
  AgentSession,
  AgentWithStatus,
  Artifact,
  ChatAttachment,
  ContextHandoff,
  Conversation,
  ConversationSessionState,
  CoreEvent,
  Message,
  NodeRun,
  PermissionRequest,
  Project,
  RunCheckpoint,
  SessionConfigOptionInfo,
  SessionContextUsage,
  TurnSegment,
  WorkflowRecord,
  WorkflowRun,
  WorkspaceStatus,
} from "@codeteams/shared";
import { getBridge, rpc } from "../lib/bridge";
import {
  readCachedAgentSessionState,
  readCachedConversationDetail,
  writeCachedAgentSessionState,
  writeCachedConversationDetail,
} from "../lib/startup-cache";
import {
  formatApprovalOptionDisplay,
  formatConfigChoiceDisplay,
  formatConfigOptionGroupTitle,
  formatModelCreditSubtitle,
  getApprovalTriggerBadgeSuffix,
  splitSessionControls,
  type PermissionRiskTier,
} from "../lib/acp-permissions";
import {
  acpPermissionModeAtom,
  conversationDraftsAtom,
  liveEventsAtom,
  liveStreamMapAtom,
  pendingChatTurnsAtom,
} from "../store/atoms";
import { AgentLogo } from "../components/AgentLogo";
import { ChatTurnNavigation, chatTurnAnchorId } from "../components/ChatTurnNavigation";
import { StatusBadge } from "../components/StatusBadge";
import {
  AcpActivityPanel,
  InlinePlanCard,
  InlineThoughtCard,
  InlineToolCallCard,
} from "../components/AcpActivityPanel";
import {
  extractDiffsFromPermissionInput,
  InlineDiffList,
} from "../components/InlineDiffView";
import {
  WorkspaceInspectorDrawer,
  type InspectorDrawerTab,
} from "../components/WorkspaceInspectorDrawer";
import {
  ComposerAutocompletePopover,
  getParentDirLabel,
  useComposerAutocomplete,
  workspaceEntryToAttachment,
} from "../components/ComposerAutocomplete";
import {
  FileTypeIconBox,
  resolveFileTypeVisual,
} from "../components/FileTypeIcon";

interface ConversationDetail {
  conversation: Conversation;
  messages: Message[];
  sessions: AgentSession[];
  runs: WorkflowRun[];
  pendingPermissions: PermissionRequest[];
  activeTurn?: ActiveChatTurn | null;
  sessionState?: ConversationSessionState | null;
}

const TEXT_ATTACHMENT_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "md", "txt", "py", "go", "rs",
  "java", "kt", "c", "cpp", "h", "hpp", "cs", "rb", "php", "swift", "css", "scss",
  "html", "xml", "svg", "yml", "yaml", "toml", "ini", "env", "sql", "sh", "bash",
  "zsh", "ps1", "bat", "cmd", "csv", "log", "dockerfile", "makefile",
]);

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(n);
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

async function createImagePreviewDataUrl(dataUrl: string): Promise<string> {
  if (dataUrl.length <= 60_000) return dataUrl;
  return await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 640;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(dataUrl.length <= 200_000 ? dataUrl : "");
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const compressed = canvas.toDataURL("image/jpeg", 0.82);
        resolve(compressed.length <= 200_000 ? compressed : "");
      } catch {
        resolve(dataUrl.length <= 200_000 ? dataUrl : "");
      }
    };
    img.onerror = () => resolve("");
    img.src = dataUrl;
  });
}

function readFileAsChatAttachment(file: File): Promise<ChatAttachment> {
  const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const isImage = file.type.startsWith("image/");
  const isText =
    !isImage &&
    (file.type.startsWith("text/") ||
      file.type === "application/json" ||
      file.type === "application/xml" ||
      TEXT_ATTACHMENT_EXTS.has(ext));

  if (isImage) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const base64 = result.includes(",") ? result.split(",")[1] ?? "" : result;
        void createImagePreviewDataUrl(result).then((previewDataUrl) => {
          resolve({
            id,
            name: file.name || "screenshot.png",
            mimeType: file.type || "image/png",
            size: file.size,
            kind: "image",
            data: base64,
            ...(previewDataUrl ? { previewDataUrl } : {}),
          });
        });
      };
      reader.onerror = () => reject(new Error(`无法读取图片 ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  if (isText) {
    return file.text().then((text) => ({
      id,
      name: file.name,
      mimeType: file.type || "text/plain",
      size: file.size,
      kind: "text",
      data: text.slice(0, 120_000),
    }));
  }

  return Promise.resolve({
    id,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    kind: "file",
    data: "",
  });
}

function findConfigOptionLabel(opt: SessionConfigOptionInfo): string {
  if (opt.type === "boolean") {
    return opt.currentValue ? opt.name : "";
  }
  const found = opt.options?.find((o) => o.value === opt.currentValue);
  return found?.name ?? String(opt.currentValue ?? "");
}

const ContextUsageIndicator: React.FC<{
  usage: SessionContextUsage | null;
}> = ({ usage }) => {
  const hasRealUsage = Boolean(usage);
  const used = usage?.used ?? 0;
  const hasSize = Boolean(
    usage && typeof usage.size === "number" && usage.size > 0
  );
  const ratio = hasSize
    ? Math.min(1, Math.max(0, used / usage!.size!))
    : hasRealUsage && used > 0
      ? Math.min(1, used / 200_000)
      : 0;
  const pct = hasSize ? Math.round(ratio * 100) : null;
  const r = 6;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - ratio);
  const strokeColor =
    pct !== null && pct >= 90
      ? "#EF4444"
      : pct !== null && pct >= 75
        ? "#F59E0B"
        : hasRealUsage
          ? "#475569"
          : "#94A3B8";

  const tooltipLines = hasRealUsage
    ? [
        hasSize
          ? `上下文窗口：${used.toLocaleString()} / ${usage!.size!.toLocaleString()} tokens (${pct}%)`
          : `上下文用量：${used.toLocaleString()} tokens`,
        usage?.inputTokens != null
          ? `输入：${usage.inputTokens.toLocaleString()}`
          : null,
        usage?.outputTokens != null
          ? `输出：${usage.outputTokens.toLocaleString()}`
          : null,
        usage?.cachedReadTokens != null && usage.cachedReadTokens > 0
          ? `缓存命中：${usage.cachedReadTokens.toLocaleString()}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "上下文用量：0%（等待 Agent 返回真实 Token 统计）";

  const label = hasSize
    ? `${formatCompactTokens(used)} / ${formatCompactTokens(usage!.size!)}`
    : hasRealUsage
      ? `${formatCompactTokens(used)} tok`
      : "0%";

  return (
    <span
      title={tooltipLines}
      className="inline-flex items-center gap-1.5 h-8 px-2 rounded-[8px] text-[12px] font-medium text-[#64748B] hover:bg-slate-900/[0.045] hover:text-[#141518] tabular-nums transition select-none"
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        className="-rotate-90 shrink-0"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke="rgba(15,23,42,0.12)"
          strokeWidth="2"
        />
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
        />
      </svg>
      <span>{label}</span>
    </span>
  );
};

function isRpcTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("RPC_TIMEOUT") || /timed out after \d+ms/i.test(msg);
}

function formatPermissionInputPreview(rawInput: unknown): string | null {
  if (rawInput === undefined || rawInput === null) return null;
  if (typeof rawInput === "string") {
    const s = rawInput.trim();
    return s ? (s.length > 4000 ? `${s.slice(0, 4000)}\n… (已截断)` : s) : null;
  }
  if (typeof rawInput === "object") {
    const obj = rawInput as Record<string, unknown>;
    for (const key of [
      "command",
      "cmd",
      "script",
      "CommandLine",
      "file_path",
      "path",
    ]) {
      if (typeof obj[key] === "string" && obj[key]!.trim()) {
        const s = obj[key]!.trim();
        return s.length > 4000 ? `${s.slice(0, 4000)}\n… (已截断)` : s;
      }
    }
    try {
      const json = JSON.stringify(rawInput, null, 2).trim();
      if (!json || json === "{}") return null;
      return json.length > 4000 ? `${json.slice(0, 4000)}\n… (已截断)` : json;
    } catch {
      return null;
    }
  }
  return String(rawInput);
}

function getPermissionActionLabel(toolKind?: string | null): string {
  const k = (toolKind ?? "").toLowerCase();
  if (k === "execute" || k === "command" || k === "shell" || k === "terminal") {
    return "执行终端命令";
  }
  if (k === "edit" || k === "write" || k === "move") return "编辑或写入文件";
  if (k === "delete") return "删除文件";
  if (k === "read") return "读取文件";
  if (k === "fetch") return "访问网络资源";
  return "执行工具操作";
}

interface RunDetail {
  run: WorkflowRun;
  nodeRuns: NodeRun[];
  checkpoint: RunCheckpoint | null;
  handoffs: ContextHandoff[];
  artifacts: Artifact[];
  pendingPermissions: PermissionRequest[];
}

const ChatCodeBlock: React.FC<{ language?: string; code: string }> = ({
  language,
  code,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3.5 rounded-[13px] overflow-hidden bg-[#F7F7F8] border border-[#E4E4E7] shadow-[0_2px_10px_rgba(39,39,42,0.04)]">
      <div className="h-[36px] px-4 bg-[#EFEFF1] border-b border-[#E4E4E7]/80 flex items-center justify-between text-[12px] font-semibold text-[#27272A]">
        <span>{language || "Code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="复制代码"
          className="inline-flex items-center gap-1.5 px-2 py-1 -mr-1.5 rounded-[6px] font-medium text-[#27272A] hover:text-[#18181B] hover:bg-white/60 transition"
        >
          {copied ? (
            <>
              <Check size={13} className="text-[#059669]" />
              <span className="text-[#059669]">已复制</span>
            </>
          ) : (
            <>
              <Copy size={13} />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-4 overflow-x-auto text-[14px] leading-[1.7] font-mono text-[#27272A]">
        <code>{code}</code>
      </pre>
    </div>
  );
};

const MarkdownTextBlock: React.FC<{ text: string }> = ({ text }) => (
  <ReactMarkdown
    remarkPlugins={[remarkGfm]}
    components={{
      pre({ children }) {
        const arr = React.Children.toArray(children);
        const first = arr[0];
        if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(first)) {
          const cls = first.props?.className ?? "";
          const langMatch = cls.match(/language-([\w-]+)/);
          const lang = langMatch
            ? langMatch[1]!
                .replace(/^ts$/i, "TypeScript")
                .replace(/^js$/i, "JavaScript")
            : undefined;
          const rawCode = String(first.props?.children ?? "").replace(/\n$/, "");
          return <ChatCodeBlock language={lang} code={rawCode} />;
        }
        return <ChatCodeBlock code={String(children ?? "").replace(/\n$/, "")} />;
      },
      table({ children }) {
        return (
          <div className="ct-md-table-wrap">
            <table>{children}</table>
          </div>
        );
      },
    }}
  >
    {text}
  </ReactMarkdown>
);

/** Compact, refined 3-dot waiting indicator shown while waiting for Agent output */
const ThinkingDotsBlock: React.FC<{
  agentId: string;
  agentName: string;
  stepNum?: number;
  statusText: string;
}> = ({ agentId, agentName, stepNum, statusText }) => (
  <div className="ct-thinking-wave py-4 space-y-2">
    <div className="flex items-center gap-3">
      <span className="w-[32px] h-[32px] rounded-full bg-[#F8FAFC] inline-flex items-center justify-center shrink-0">
        <AgentLogo agentId={agentId} name={agentName} size={21} />
      </span>
      <span className="text-[17px] font-bold text-[#141518] tracking-[-0.015em]">
        {agentName}
      </span>
      {stepNum && (
        <span className="px-2 py-0.5 rounded-[6px] bg-[#F1F3F7] text-[#64748B] text-[12px] font-medium">
          步骤 {stepNum}
        </span>
      )}
    </div>

    <div className="pl-[44px] flex items-center gap-2.5 text-[13.5px] text-[#64748B]">
      <span className="ct-dots-wave" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span>{statusText}</span>
    </div>
  </div>
);

export const ChatRunPage: React.FC = () => {
  const { id: conversationId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const approvalPickerRef = useRef<HTMLDivElement>(null);
  const modelPickerRef = useRef<HTMLDivElement>(null);
  const modelMenuCardRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);

  const liveStreams = useAtomValue(liveStreamMapAtom);
  const liveEvents = useAtomValue(liveEventsAtom);
  const [pendingChatTurns, setPendingChatTurns] = useAtom(pendingChatTurnsAtom);
  const [permissionMode, setPermissionMode] = useAtom(acpPermissionModeAtom);
  const [conversationDrafts, setConversationDrafts] = useAtom(
    conversationDraftsAtom
  );

  const currentDraft = conversationId
    ? conversationDrafts[conversationId]
    : undefined;
  const followUp = currentDraft?.text ?? "";
  const attachments = currentDraft?.attachments ?? [];

  const setFollowUp = useCallback(
    (next: string | ((prev: string) => string)) => {
      if (!conversationId) return;
      setConversationDrafts((prev) => {
        const existing = prev[conversationId] ?? { text: "", attachments: [] };
        const nextText =
          typeof next === "function" ? next(existing.text) : next;
        if (!nextText && existing.attachments.length === 0) {
          if (!(conversationId in prev)) return prev;
          const copy = { ...prev };
          delete copy[conversationId];
          return copy;
        }
        if (existing.text === nextText && conversationId in prev) return prev;
        return {
          ...prev,
          [conversationId]: { ...existing, text: nextText },
        };
      });
    },
    [conversationId, setConversationDrafts]
  );

  const setAttachments = useCallback(
    (
      next:
        | ChatAttachment[]
        | ((prev: ChatAttachment[]) => ChatAttachment[])
    ) => {
      if (!conversationId) return;
      setConversationDrafts((prev) => {
        const existing = prev[conversationId] ?? { text: "", attachments: [] };
        const nextAttachments =
          typeof next === "function" ? next(existing.attachments) : next;
        if (!existing.text && nextAttachments.length === 0) {
          if (!(conversationId in prev)) return prev;
          const copy = { ...prev };
          delete copy[conversationId];
          return copy;
        }
        return {
          ...prev,
          [conversationId]: { ...existing, attachments: nextAttachments },
        };
      });
    },
    [conversationId, setConversationDrafts]
  );
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    name: string;
  } | null>(null);
  const [approvalPickerOpen, setApprovalPickerOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [hoveredModel, setHoveredModel] = useState<{
    value: string;
    top: number;
    flipLeft: boolean;
  } | null>(null);
  const [preparingSession, setPreparingSession] = useState(false);
  const [updatingOption, setUpdatingOption] = useState(false);
  const [sending, setSending] = useState(false);
  const [drawerTab, setDrawerTab] = useState<InspectorDrawerTab | null>(null);
  const [confirmReviewed, setConfirmReviewed] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    kind: "error" | "timeout";
    message: string;
  } | null>(null);
  const [respondingPermIds, setRespondingPermIds] = useState<
    Record<string, boolean>
  >({});

  const syncedConvIdRef = useRef<string | null>(null);

  const { data: agents = [] } = useQuery<AgentWithStatus[]>({
    queryKey: ["agents"],
    queryFn: () => rpc("agents.list"),
    staleTime: 60_000,
  });

  const agentMap = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents]
  );

  const { data: detail, isLoading } = useQuery<ConversationDetail>({
    queryKey: ["conversation", conversationId],
    queryFn: async () => {
      const res = await rpc<"conversations.get", ConversationDetail>(
        "conversations.get",
        { conversationId: conversationId! }
      );
      writeCachedConversationDetail(conversationId!, res);
      return res;
    },
    initialData: () =>
      readCachedConversationDetail<ConversationDetail>(conversationId),
    initialDataUpdatedAt: 0,
    enabled: Boolean(conversationId),
  });

  // Avoid flashing the full-screen loading indicator on sub-150ms local SQLite loads
  const [showDelayedLoader, setShowDelayedLoader] = useState(false);
  useEffect(() => {
    if (!isLoading && detail) {
      setShowDelayedLoader(false);
      return;
    }
    setShowDelayedLoader(false);
    const timer = window.setTimeout(() => setShowDelayedLoader(true), 150);
    return () => window.clearTimeout(timer);
  }, [conversationId, isLoading, detail]);

  const projectId = detail?.conversation.projectId;

  const { data: workflows = [] } = useQuery<WorkflowRecord[]>({
    queryKey: ["workflows", projectId],
    queryFn: () => rpc("workflows.list", projectId ? { projectId } : {}),
    enabled: Boolean(projectId),
  });

  const latestRun = detail?.runs[0] ?? null;

  const { data: runDetail } = useQuery<RunDetail>({
    queryKey: ["run", latestRun?.id],
    queryFn: () => rpc("runs.get", { runId: latestRun!.id }),
    enabled: Boolean(latestRun?.id),
  });

  const { data: project } = useQuery<Project>({
    queryKey: ["project", projectId],
    queryFn: () => rpc("projects.get", { projectId: projectId! }),
    enabled: Boolean(projectId),
  });

  const { data: wsStatus } = useQuery<WorkspaceStatus>({
    queryKey: ["workspace", projectId],
    queryFn: () =>
      rpc("projects.workspaceStatus", {
        projectId: projectId!,
      }),
    enabled: Boolean(projectId),
    staleTime: 10_000,
  });

  // Always load persisted conversation events so ACP tool calls & execution plans stay visible after reload
  const { data: persistedEventsResp } = useQuery<{
    latestSeq: number;
    events: CoreEvent[];
  }>({
    queryKey: ["events", conversationId],
    queryFn: () =>
      rpc("events.snapshotAfterCursor", {
        afterSeq: 0,
        conversationId: conversationId!,
        limit: 500,
      }),
    enabled: Boolean(conversationId),
  });

  // Reset transient notices when switching to a different conversation
  useEffect(() => {
    const conv = detail?.conversation;
    if (!conv || syncedConvIdRef.current === conv.id) return;
    syncedConvIdRef.current = conv.id;
    setActionNotice(null);
  }, [detail]);

  const activeStreamsForConv = useMemo(() => {
    if (!conversationId) return [];
    return Object.entries(liveStreams)
      .filter(([key]) => key.startsWith(`${conversationId}:`))
      .map(([, val]) => val);
  }, [liveStreams, conversationId]);

  // Merge persisted & live events for this conversation (deduplicated by eventId)
  const mergedConversationEvents = useMemo(() => {
    const byId = new Map<string, CoreEvent>();
    for (const ev of persistedEventsResp?.events ?? []) {
      byId.set(ev.eventId, ev);
    }
    for (const ev of liveEvents) {
      if (ev.conversationId === conversationId) {
        byId.set(ev.eventId, ev);
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.seq - b.seq);
  }, [persistedEventsResp?.events, liveEvents, conversationId]);

  // Group orphan ACP tool/plan events (from interrupted/pre-segment turns with no persisted assistant message)
  // directly under the exact user message they belong to, so historical turns keep chronological order & Agent avatars.
  const orphanEventsAfterMsgId = useMemo(() => {
    const map = new Map<string, CoreEvent[]>();
    const msgs = detail?.messages ?? [];
    if (mergedConversationEvents.length === 0 || msgs.length === 0) return map;

    const hasAssistantAfter = new Set<string>();
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i]!;
      if (m.role !== "user") continue;
      for (let j = i + 1; j < msgs.length; j++) {
        if (msgs[j]!.role === "user") break;
        if (msgs[j]!.role === "assistant") {
          hasAssistantAfter.add(m.id);
          break;
        }
      }
    }

    let currentUserMsgId: string | null = null;
    for (const ev of mergedConversationEvents) {
      if (ev.type === "message.completed") {
        const p = ev.payload as { id?: string; role?: string } | undefined;
        if (p?.role === "user" && p.id) {
          currentUserMsgId = p.id;
        } else if (p?.role === "assistant") {
          currentUserMsgId = null;
        }
        continue;
      }
      if (
        currentUserMsgId &&
        !hasAssistantAfter.has(currentUserMsgId) &&
        (ev.type === "tool.started" ||
          ev.type === "tool.updated" ||
          ev.type === "tool.completed" ||
          ev.type === "plan.updated" ||
          ev.type === "permission.resolved")
      ) {
        const list = map.get(currentUserMsgId) ?? [];
        list.push(ev);
        map.set(currentUserMsgId, list);
      }
    }
    return map;
  }, [mergedConversationEvents, detail?.messages]);
  const handoffByNodeRunId = useMemo(() => {
    const map = new Map<string, ContextHandoff>();
    for (const h of runDetail?.handoffs ?? []) {
      map.set(h.sourceNodeRunId, h);
    }
    return map;
  }, [runDetail?.handoffs]);

  const nodeRunOrdinalById = useMemo(() => {
    const map = new Map<string, number>();
    for (const nr of runDetail?.nodeRuns ?? []) {
      map.set(nr.id, nr.ordinal + 1);
    }
    return map;
  }, [runDetail?.nodeRuns]);

  const allHandoffChangedFiles = useMemo(() => {
    const set = new Set<string>();
    for (const h of runDetail?.handoffs ?? []) {
      for (const f of h.changedFiles) set.add(f);
    }
    return Array.from(set);
  }, [runDetail?.handoffs]);

  const summaryBullets = useMemo(() => {
    const items: string[] = [];
    for (const h of runDetail?.handoffs ?? []) {
      for (const c of h.completed) {
        if (c.trim() && !items.includes(c.trim())) items.push(c.trim());
      }
      for (const d of h.decisions) {
        if (d.trim() && !items.includes(d.trim())) items.push(d.trim());
      }
    }
    if (items.length > 0) return items.slice(0, 5);
    const fallback: string[] = [];
    for (const h of runDetail?.handoffs ?? []) {
      if (h.summary.trim()) fallback.push(h.summary.trim());
    }
    return fallback.slice(0, 4);
  }, [runDetail?.handoffs]);

  const run = runDetail?.run ?? latestRun;
  const isRunActive = Boolean(
    run &&
      (run.state === "running" ||
        run.state === "queued" ||
        run.state === "waiting_permission")
  );
  const activeChatTurn =
    detail?.activeTurn ?? detail?.conversation.activeTurn ?? null;
  const isSingleActive = Boolean(activeChatTurn);
  const pendingTurn = conversationId
    ? pendingChatTurns[conversationId]
    : undefined;
  const isBusy =
    isRunActive || isSingleActive || sending || Boolean(pendingTurn);

  const liveStreamUpdatedAt = activeStreamsForConv.reduce(
    (max, s) => (s.updatedAt > max ? s.updatedAt : max),
    0
  );

  // Smoothly follow streaming output when the user is near the bottom (without yanking if scrolled up)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !isNearBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [detail?.messages.length, activeStreamsForConv.length, liveStreamUpdatedAt, isBusy]);

  // Reset sticky-bottom and transient pickers when switching to a different conversation
  // (Per-conversation drafts in conversationDraftsAtom switch automatically without losing unsent input)
  useEffect(() => {
    isNearBottomRef.current = true;
    setApprovalPickerOpen(false);
    setModelPickerOpen(false);
    setHoveredModel(null);
    setLightboxImage(null);
  }, [conversationId]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxImage(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxImage]);

  useEffect(() => {
    if (!modelPickerOpen) {
      setHoveredModel(null);
    }
  }, [modelPickerOpen]);

  // Dismiss approval/model popovers on outside click or Escape
  useEffect(() => {
    if (!modelPickerOpen && !approvalPickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        modelPickerOpen &&
        !(target && modelPickerRef.current?.contains(target))
      ) {
        setModelPickerOpen(false);
      }
      if (
        approvalPickerOpen &&
        !(target && approvalPickerRef.current?.contains(target))
      ) {
        setApprovalPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelPickerOpen(false);
        setApprovalPickerOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [modelPickerOpen, approvalPickerOpen]);

  // Proactively warm up the ACP session on conversation open so Model / Reasoning Effort
  // and Approval modes stay synced, while localStorage + SQLite persisted defaults paint on Frame 1.
  const preparedConvIdRef = useRef<string | null>(null);
  const convIdForPrepare = detail?.conversation.id ?? null;
  const convModeForPrepare = detail?.conversation.mode ?? null;
  const convAgentIdForCache = detail?.conversation.agentId ?? null;
  const liveSessionStateForCache = detail?.sessionState ?? null;

  useEffect(() => {
    if (
      convModeForPrepare === "single" &&
      convAgentIdForCache &&
      liveSessionStateForCache &&
      (liveSessionStateForCache.configOptions.length > 0 ||
        liveSessionStateForCache.modes ||
        (liveSessionStateForCache.availableCommands &&
          liveSessionStateForCache.availableCommands.length > 0))
    ) {
      writeCachedAgentSessionState(convAgentIdForCache, {
        configOptions: liveSessionStateForCache.configOptions,
        modes: liveSessionStateForCache.modes,
        ...(liveSessionStateForCache.availableCommands &&
        liveSessionStateForCache.availableCommands.length > 0
          ? { availableCommands: liveSessionStateForCache.availableCommands }
          : {}),
      });
    }
  }, [convModeForPrepare, convAgentIdForCache, liveSessionStateForCache]);

  useEffect(() => {
    if (
      !convIdForPrepare ||
      convModeForPrepare !== "single" ||
      isBusy ||
      preparedConvIdRef.current === convIdForPrepare
    ) {
      return;
    }
    preparedConvIdRef.current = convIdForPrepare;
    let active = true;
    setPreparingSession(true);
    void rpc<
      "conversations.prepareSession",
      { ok: boolean; sessionState: ConversationSessionState | null; error?: string }
    >("conversations.prepareSession", { conversationId: convIdForPrepare })
      .then((res) => {
        if (!active) return;
        if (res.sessionState) {
          queryClient.setQueryData<ConversationDetail | undefined>(
            ["conversation", convIdForPrepare],
            (prev) => (prev ? { ...prev, sessionState: res.sessionState } : prev)
          );
        }
      })
      .catch(() => {
        // Non-fatal; user can still send messages or click refresh in the selector
      })
      .finally(() => {
        if (active) setPreparingSession(false);
      });
    return () => {
      active = false;
    };
  }, [
    convIdForPrepare,
    convModeForPrepare,
    isBusy,
    queryClient,
  ]);

  const {
    data: chatAgentDefaults = null,
    isFetching: loadingChatAgentDefaults,
    refetch: refetchChatAgentDefaults,
  } = useQuery<ConversationSessionState | null>({
    queryKey: ["agent-session-defaults", convAgentIdForCache],
    queryFn: () =>
      convAgentIdForCache
        ? rpc("agents.getSessionDefaults", {
            agentId: convAgentIdForCache,
            autoFetch: true,
          })
        : Promise.resolve(null),
    enabled:
      convModeForPrepare === "single" &&
      Boolean(convAgentIdForCache) &&
      !(detail?.sessionState?.availableCommands?.length),
    staleTime: 60_000,
  });

  const availableSlashCommands = useMemo(() => {
    const liveCmds = detail?.sessionState?.availableCommands;
    if (liveCmds && liveCmds.length > 0) return liveCmds;
    const defaultCmds = chatAgentDefaults?.availableCommands;
    if (defaultCmds && defaultCmds.length > 0) return defaultCmds;
    if (convModeForPrepare === "single" && convAgentIdForCache) {
      return readCachedAgentSessionState(convAgentIdForCache)?.availableCommands ?? [];
    }
    return [];
  }, [
    detail?.sessionState?.availableCommands,
    chatAgentDefaults?.availableCommands,
    convModeForPrepare,
    convAgentIdForCache,
  ]);

  const composerAutocomplete = useComposerAutocomplete({
    text: followUp,
    setText: setFollowUp,
    textareaRef,
    projectId: detail?.conversation.projectId ?? null,
    commands: availableSlashCommands,
    loadingCommands:
      (preparingSession || loadingChatAgentDefaults) &&
      availableSlashCommands.length === 0,
    enableSlash: convModeForPrepare === "single",
    enableMention: true,
    onTriggerSlashEmpty: () => {
      if (convAgentIdForCache) {
        void refetchChatAgentDefaults();
      }
    },
    onSelectWorkspaceEntry: (entry) => {
      const nextAtt = workspaceEntryToAttachment(entry);
      setAttachments((prev) => {
        if (prev.some((a) => a.id === nextAtt.id)) return prev;
        if (prev.length >= 10) return prev;
        return [...prev, nextAtt];
      });
    },
  });

  const closeAutocomplete = composerAutocomplete.close;
  useEffect(() => {
    closeAutocomplete();
  }, [conversationId, closeAutocomplete]);

  if (isLoading || !detail) {
    if (!showDelayedLoader) {
      return <div className="h-full bg-white" />;
    }
    return (
      <div className="h-full flex items-center justify-center text-[#64748B] bg-white gap-2.5">
        <span className="ct-dots-wave" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="text-[14px]">加载对话记录...</span>
      </div>
    );
  }

  const { conversation, messages } = detail;
  // Merge conversation-level and run-level pending permissions deduplicated by id
  // so single-agent permissions are NEVER shadowed by an older workflow run in the same conversation.
  const pendingPermissions = (() => {
    const byId = new Map<string, PermissionRequest>();
    for (const p of detail.pendingPermissions ?? []) byId.set(p.id, p);
    for (const p of runDetail?.pendingPermissions ?? []) byId.set(p.id, p);
    return Array.from(byId.values());
  })();

  const isWaitingPermission =
    pendingPermissions.length > 0 ||
    activeChatTurn?.state === "waiting_permission" ||
    run?.state === "waiting_permission";

  const lockedMode = conversation.mode;
  const lockedAgentId =
    conversation.agentId ??
    detail.runs[0]?.workflowSnapshot.steps.at(-1)?.agentId ??
    "codex";
  const activeAgent = agentMap.get(lockedAgentId) ?? null;
  const activeWorkflow =
    workflows.find((w) => w.id === conversation.workflowId) ?? null;
  const lockedTeamSteps =
    activeWorkflow?.definition.steps ?? run?.workflowSnapshot.steps ?? [];
  const lockedTeamAgentIds = Array.from(
    new Set(lockedTeamSteps.map((s) => s.agentId))
  );
  const lockedTeamName =
    activeWorkflow?.name ?? run?.workflowSnapshot.name ?? "团队";

  const latestNodeByStep = new Map<string, NodeRun>();
  for (const nr of runDetail?.nodeRuns ?? []) {
    const prev = latestNodeByStep.get(nr.stepId);
    if (!prev || nr.attempt > prev.attempt) {
      latestNodeByStep.set(nr.stepId, nr);
    }
  }

  const activeWorkflowStep = (() => {
    if (!run || !isRunActive) return null;
    for (let i = 0; i < run.workflowSnapshot.steps.length; i++) {
      const step = run.workflowSnapshot.steps[i]!;
      const nr = latestNodeByStep.get(step.id);
      if (
        !nr ||
        nr.state === "running" ||
        nr.state === "pending" ||
        nr.state === "waiting_permission"
      ) {
        return {
          step,
          nodeRun: nr,
          stepNum: i + 1,
        };
      }
    }
    return null;
  })();

  const latestActiveToolKind = (() => {
    for (let i = mergedConversationEvents.length - 1; i >= 0; i--) {
      const ev = mergedConversationEvents[i]!;
      if (ev.type === "tool.started" || ev.type === "tool.updated") {
        const p = ev.payload as { kind?: string | null; status?: string };
        if (p.status !== "completed" && p.status !== "failed") {
          return p.kind || "other";
        }
      }
      if (ev.type === "tool.completed") break;
    }
    return null;
  })();

  const activeToolWaitLabel = (kind: string | null): string => {
    if (!kind) return "思考中";
    const k = kind.toLowerCase();
    if (k === "execute" || k === "command" || k === "shell" || k === "terminal") {
      return "正在执行终端命令";
    }
    if (k === "read") return "正在读取文件";
    if (k === "edit" || k === "write" || k === "move") return "正在编辑文件";
    if (k === "search") return "正在检索代码";
    if (k === "fetch") return "正在获取网络信息";
    return "正在调用工具";
  };

  const hasAnySegmentedContent =
    messages.some((m) => {
      const segs = (m.metadata as { segments?: unknown } | null)?.segments;
      return Array.isArray(segs) && segs.length > 0;
    }) || activeStreamsForConv.some((s) => s.segments.length > 0);

  // Show the compact 3-dot waiting indicator whenever busy and no live stream segment has started yet
  const thinkingInfo = (() => {
    if (activeStreamsForConv.length > 0) return null;
    if (activeWorkflowStep) {
      const a = agentMap.get(activeWorkflowStep.step.agentId);
      return {
        agentId: activeWorkflowStep.step.agentId,
        agentName: a?.name ?? activeWorkflowStep.step.agentId,
        stepNum: activeWorkflowStep.stepNum,
        statusText: isWaitingPermission
          ? "等待授权"
          : activeToolWaitLabel(latestActiveToolKind),
      };
    }
    if (activeChatTurn) {
      const a = agentMap.get(activeChatTurn.agentId);
      return {
        agentId: activeChatTurn.agentId,
        agentName: a?.name ?? activeChatTurn.agentId,
        stepNum: undefined,
        statusText: isWaitingPermission
          ? "等待授权"
          : activeToolWaitLabel(latestActiveToolKind),
      };
    }
    if (pendingTurn || sending) {
      const targetId = pendingTurn?.agentId ?? activeAgent?.id ?? "codex";
      const a = agentMap.get(targetId);
      return {
        agentId: targetId,
        agentName: a?.name ?? targetId,
        stepNum: undefined,
        statusText: isWaitingPermission
          ? "等待授权"
          : activeToolWaitLabel(latestActiveToolKind),
      };
    }
    return null;
  })();

  const refreshAll = async () => {
    await queryClient.invalidateQueries({
      queryKey: ["conversation", conversationId],
    });
    await queryClient.invalidateQueries({
      queryKey: ["events", conversationId],
    });
    if (run?.id) {
      await queryClient.invalidateQueries({ queryKey: ["run", run.id] });
    }
    await queryClient.invalidateQueries({ queryKey: ["conversations"] });
  };

  const reportActionError = (err: unknown) => {
    if (isRpcTimeoutError(err)) {
      setActionNotice({
        kind: "timeout",
        message:
          "与本地 Core 通信等待超时，后台任务可能仍在运行或等待你的授权批准，请先刷新查看状态，勿重复发送。",
      });
      void refreshAll();
    } else {
      setActionNotice({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handlePermissionDecision = async (
    perm: PermissionRequest,
    outcome: "selected" | "cancelled",
    optionId?: string
  ) => {
    setActionNotice(null);
    setRespondingPermIds((prev) => ({ ...prev, [perm.id]: true }));
    try {
      await rpc("permissions.respond", {
        permissionId: perm.id,
        outcome,
        optionId,
      });
      await refreshAll();
    } catch (err) {
      reportActionError(err);
    } finally {
      setRespondingPermIds((prev) => {
        if (!(perm.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[perm.id];
        return copy;
      });
    }
  };

  const handleStop = async () => {
    setActionNotice(null);
    try {
      if (run && isRunActive) {
        await rpc("runs.cancel", { runId: run.id });
      } else {
        await rpc("conversations.cancel", { conversationId: conversation.id });
      }
      setPendingChatTurns((prev) => {
        if (!(conversation.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[conversation.id];
        return copy;
      });
      await refreshAll();
    } catch (err) {
      reportActionError(err);
    }
  };

  const handlePauseAfterCurrent = async () => {
    if (!run) return;
    setActionNotice(null);
    try {
      await rpc("runs.pauseAfterCurrent", { runId: run.id });
      await refreshAll();
    } catch (err) {
      reportActionError(err);
    }
  };

  const handleResume = async () => {
    if (!run) return;
    setActionNotice(null);
    try {
      await rpc("runs.resume", {
        runId: run.id,
        confirmSideEffectsReviewed:
          run.state === "interrupted" ? confirmReviewed : true,
      });
      setConfirmReviewed(false);
      await refreshAll();
    } catch (err) {
      reportActionError(err);
    }
  };

  const addFilesToAttachments = async (files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;
    const remainingSlots = Math.max(0, 6 - attachments.length);
    if (remainingSlots === 0) {
      setActionNotice({ kind: "error", message: "单次最多附加 6 个文件或图片。" });
      return;
    }
    const next: ChatAttachment[] = [];
    for (const file of incoming.slice(0, remainingSlots)) {
      if (file.size > 8 * 1024 * 1024) {
        setActionNotice({
          kind: "error",
          message: `文件「${file.name}」超过 8MB 限制，已跳过。`,
        });
        continue;
      }
      try {
        next.push(await readFileAsChatAttachment(file));
      } catch (err) {
        setActionNotice({
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (next.length > 0) {
      setAttachments((prev) => [...prev, ...next]);
    }
  };

  const handleFileInputChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    if (e.target.files && e.target.files.length > 0) {
      await addFilesToAttachments(e.target.files);
    }
    e.target.value = "";
  };

  const handleTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData.items ?? []);
    const imageFiles = items
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (imageFiles.length > 0) {
      e.preventDefault();
      void addFilesToAttachments(imageFiles);
    }
  };

  const handleSelectSessionOption = async (
    configId: string,
    value: string | boolean
  ) => {
    setUpdatingOption(true);
    setActionNotice(null);
    try {
      const res = await rpc<
        "conversations.setSessionOption",
        { ok: true; sessionState: ConversationSessionState | null }
      >("conversations.setSessionOption", {
        conversationId: conversation.id,
        configId,
        value,
      });
      if (res.sessionState) {
        queryClient.setQueryData<ConversationDetail | undefined>(
          ["conversation", conversation.id],
          (prev) => (prev ? { ...prev, sessionState: res.sessionState } : prev)
        );
      }
    } catch (err) {
      reportActionError(err);
    } finally {
      setUpdatingOption(false);
    }
  };

  const handleSelectModelAndEffort = async (params: {
    modelConfigId: string;
    targetModelValue: string;
    currentModelValue: string | boolean;
    effortConfigId: string;
    targetEffortValue: string;
  }) => {
    setUpdatingOption(true);
    setActionNotice(null);
    try {
      let latestState: ConversationSessionState | null = null;
      if (params.targetModelValue !== params.currentModelValue) {
        const resModel = await rpc<
          "conversations.setSessionOption",
          { ok: true; sessionState: ConversationSessionState | null }
        >("conversations.setSessionOption", {
          conversationId: conversation.id,
          configId: params.modelConfigId,
          value: params.targetModelValue,
        });
        if (resModel.sessionState) latestState = resModel.sessionState;
      }
      const resEffort = await rpc<
        "conversations.setSessionOption",
        { ok: true; sessionState: ConversationSessionState | null }
      >("conversations.setSessionOption", {
        conversationId: conversation.id,
        configId: params.effortConfigId,
        value: params.targetEffortValue,
      });
      if (resEffort.sessionState) latestState = resEffort.sessionState;
      if (latestState) {
        queryClient.setQueryData<ConversationDetail | undefined>(
          ["conversation", conversation.id],
          (prev) => (prev ? { ...prev, sessionState: latestState } : prev)
        );
      }
    } catch (err) {
      reportActionError(err);
    } finally {
      setUpdatingOption(false);
    }
  };

  const handleSelectSessionMode = async (modeId: string) => {
    setUpdatingOption(true);
    setActionNotice(null);
    try {
      const res = await rpc<
        "conversations.setSessionMode",
        { ok: true; sessionState: ConversationSessionState | null }
      >("conversations.setSessionMode", {
        conversationId: conversation.id,
        modeId,
      });
      if (res.sessionState) {
        queryClient.setQueryData<ConversationDetail | undefined>(
          ["conversation", conversation.id],
          (prev) => (prev ? { ...prev, sessionState: res.sessionState } : prev)
        );
      }
    } catch (err) {
      reportActionError(err);
    } finally {
      setUpdatingOption(false);
    }
  };

  const handleSendFollowUp = async () => {
    const trimmed = followUp.trim();
    const pendingAttachments = [...attachments];
    if ((!trimmed && pendingAttachments.length === 0) || isBusy) return;

    const targetWorkflowId = activeWorkflow?.id ?? conversation.workflowId;
    if (lockedMode === "single" && !lockedAgentId) {
      setActionNotice({ kind: "error", message: t("home.needTargetWarning") });
      return;
    }
    if (lockedMode === "workflow" && !targetWorkflowId) {
      setActionNotice({ kind: "error", message: t("home.needTargetWarning") });
      return;
    }

    setActionNotice(null);
    setSending(true);
    setFollowUp("");
    setAttachments([]);

    const displayPrompt =
      trimmed || pendingAttachments.map((a) => `[附件: ${a.name}]`).join(" ");
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    const optimisticMsgId = `optimistic-user-${conversation.id}-${startedAtMs}`;
    const optimisticAttachments = pendingAttachments.map((a) => ({
      id: a.id,
      name: a.name,
      mimeType: a.mimeType,
      size: a.size,
      kind: a.kind,
      ...(a.path ? { path: a.path } : {}),
      ...(a.kind === "image"
        ? {
            previewDataUrl:
              a.previewDataUrl ||
              (a.data ? `data:${a.mimeType};base64,${a.data}` : undefined),
          }
        : {}),
    }));
    const optimisticUserMsg: Message = {
      id: optimisticMsgId,
      conversationId: conversation.id,
      sessionId: null,
      nodeRunId: null,
      agentId: null,
      role: "user",
      seq: (messages.at(-1)?.seq ?? 0) + 1,
      kind: "text",
      content: displayPrompt,
      metadata:
        optimisticAttachments.length > 0
          ? {
              attachments: optimisticAttachments,
              ...(trimmed ? {} : { attachmentOnly: true }),
            }
          : null,
      createdAt: startedAtIso,
    };

    // Paint the user's message (and attachments) in the chat transcript immediately at 0ms
    queryClient.setQueryData<ConversationDetail | undefined>(
      ["conversation", conversation.id],
      (prev) => {
        if (!prev) return prev;
        const nextTurn: ActiveChatTurn | null =
          lockedMode === "single" && lockedAgentId
            ? prev.activeTurn ?? {
                agentId: lockedAgentId,
                state: "running",
                startedAt: startedAtIso,
              }
            : prev.activeTurn ?? null;
        return {
          ...prev,
          messages: [...prev.messages, optimisticUserMsg],
          activeTurn: nextTurn,
          conversation: {
            ...prev.conversation,
            activeTurn: nextTurn,
          },
        };
      }
    );

    // Force scroll to bottom immediately so the sent message is always in view
    isNearBottomRef.current = true;
    window.requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });

    if (lockedMode === "single" && lockedAgentId) {
      setPendingChatTurns((prev) => ({
        ...prev,
        [conversation.id]: {
          agentId: lockedAgentId,
          startedAt: startedAtMs,
          optimisticPrompt: displayPrompt,
        },
      }));
    }

    try {
      const sendRes = await rpc<
        "conversations.send",
        { accepted?: boolean; userMessage?: Message }
      >("conversations.send", {
        conversationId: conversation.id,
        content: trimmed,
        ...(pendingAttachments.length > 0
          ? { attachments: pendingAttachments }
          : {}),
        idempotencyKey: `followup-${conversation.id}-${startedAtMs}`,
        mode: lockedMode,
        permissionMode,
        async: true,
        ...(lockedMode === "single"
          ? { agentId: lockedAgentId }
          : { workflowId: targetWorkflowId! }),
      });

      if (sendRes?.userMessage) {
        const persisted = sendRes.userMessage;
        queryClient.setQueryData<ConversationDetail | undefined>(
          ["conversation", conversation.id],
          (prev) => {
            if (!prev) return prev;
            const list = [...prev.messages];
            const alreadyIdx = list.findIndex((m) => m.id === persisted.id);
            if (alreadyIdx !== -1) {
              // Remove any leftover optimistic placeholder if event already inserted the real one
              return {
                ...prev,
                messages: list.filter((m) => m.id !== optimisticMsgId),
              };
            }
            const optIdx = list.findIndex((m) => m.id === optimisticMsgId);
            if (optIdx !== -1) {
              list[optIdx] = persisted;
              return { ...prev, messages: list };
            }
            return { ...prev, messages: [...list, persisted] };
          }
        );
      }

      void refreshAll();
    } catch (err) {
      // Roll back optimistic message and restore draft so the user never loses input on failure
      queryClient.setQueryData<ConversationDetail | undefined>(
        ["conversation", conversation.id],
        (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: prev.messages.filter((m) => m.id !== optimisticMsgId),
            activeTurn: null,
            conversation: { ...prev.conversation, activeTurn: null },
          };
        }
      );
      setConversationDrafts((prev) => {
        const existing = prev[conversation.id] ?? { text: "", attachments: [] };
        return {
          ...prev,
          [conversation.id]: {
            text: existing.text || trimmed,
            attachments:
              existing.attachments.length > 0
                ? existing.attachments
                : pendingAttachments,
          },
        };
      });
      reportActionError(err);
    } finally {
      setPendingChatTurns((prev) => {
        if (!(conversation.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[conversation.id];
        return copy;
      });
      setSending(false);
    }
  };

  return (
    <div className="ct-chat h-full flex flex-col bg-white overflow-hidden">
      {/* Minimal Frameless Header Strip with Project Breadcrumb, Conversation Title & Workspace Inspector Trigger */}
      <div className="ct-drag h-[46px] shrink-0 px-6 pr-[152px] flex items-center justify-between gap-3">
        <div className="min-w-0 flex items-center gap-1.5">
          {project && (
            <button
              type="button"
              data-kubai-trigger
              onClick={() => navigate(`/projects/${project.id}`)}
              title={project.canonicalPath}
              className="ct-no-drag inline-flex items-center gap-1.5 h-[28px] px-2 rounded-[8px] text-[12.5px] font-medium text-[#475569] hover:text-[#141518] hover:bg-[#F3F5F9] transition shrink-0"
            >
              <KubaiIcon
                icon={duoFolder}
                size={15.5}
                trigger="parent"
                className="text-[#52525B]"
              />
              <span className="truncate max-w-[140px]">{project.name}</span>
              {wsStatus?.isGitRepo && wsStatus.branch && (
                <span className="hidden md:inline-flex items-center gap-1 text-[11.5px] text-[#94A3B8] font-mono">
                  <GitBranch size={11} />
                  <span className="truncate max-w-[90px]">{wsStatus.branch}</span>
                </span>
              )}
            </button>
          )}
          {project && conversation.title && (
            <span
              className="text-[#CBD5E1] text-[13px] select-none shrink-0"
              aria-hidden="true"
            >
              /
            </span>
          )}
          {conversation.title && (
            <span
              data-testid="chat-header-title"
              title={conversation.title}
              className="text-[14px] font-semibold text-[#141518] tracking-[-0.015em] truncate min-w-0 px-1"
            >
              {conversation.title}
            </span>
          )}
        </div>

        <div className="ct-no-drag flex items-center gap-1.5 shrink-0">
          {wsStatus?.isGitRepo && wsStatus.changedFiles.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setDrawerTab(drawerTab === "diff" ? null : "diff")
              }
              title="查看 Git 变更差异"
              className={`inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-[8px] text-[12px] font-medium transition ${
                drawerTab === "diff"
                  ? "bg-[#F0F0F2] text-[#27272A]"
                  : "bg-[#F3F5F9] text-[#475569] hover:text-[#141518]"
              }`}
            >
              <span>{wsStatus.changedFiles.length} 变更</span>
            </button>
          )}
          {projectId && (
            <button
              type="button"
              onClick={() =>
                setDrawerTab(drawerTab ? null : "files")
              }
              aria-pressed={Boolean(drawerTab)}
              title={drawerTab ? "收起工作区面板" : "打开工作区文件与 Diff 面板"}
              className={`inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-[8px] text-[12px] font-medium transition ${
                drawerTab
                  ? "bg-[#141518] text-white"
                  : "text-[#475569] hover:text-[#141518] hover:bg-[#F3F5F9]"
              }`}
            >
              <PanelRight size={14} strokeWidth={1.9} />
              <span>工作区</span>
            </button>
          )}
        </div>
      </div>

      {/* Full-Width Conversation Area + Optional Floating Drawer */}
      <div className={`flex-1 flex min-h-0 pb-5 overflow-hidden ${drawerTab ? "pr-5 gap-5" : ""}`}>
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="flex-1 flex flex-col min-h-0 w-full">
            {/* Airy Borderless Horizontal Workflow Progress Stepper (supports parallel DAG waves) */}
            {run && (() => {
              const wfSteps = run.workflowSnapshot.steps;
              const wfEdges =
                run.workflowSnapshot.edges ??
                wfSteps.slice(0, -1).map((s, i) => ({
                  id: `e-${i}`,
                  source: s.id,
                  target: wfSteps[i + 1]!.id,
                }));
              const byId = new Map(wfSteps.map((s) => [s.id, s]));
              const inDeg = new Map(wfSteps.map((s) => [s.id, 0]));
              const out = new Map<string, string[]>(wfSteps.map((s) => [s.id, []]));
              for (const e of wfEdges) {
                if (!byId.has(e.source) || !byId.has(e.target)) continue;
                out.get(e.source)!.push(e.target);
                inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
              }
              const waves: typeof wfSteps[] = [];
              let ready = wfSteps.filter((s) => (inDeg.get(s.id) ?? 0) === 0);
              const visited = new Set<string>();
              while (ready.length > 0) {
                waves.push(ready);
                for (const r of ready) visited.add(r.id);
                const next: typeof wfSteps = [];
                for (const r of ready) {
                  for (const nxtId of out.get(r.id) ?? []) {
                    const d = (inDeg.get(nxtId) ?? 0) - 1;
                    inDeg.set(nxtId, d);
                    if (d === 0) next.push(byId.get(nxtId)!);
                  }
                }
                ready = next;
              }
              const displayWaves =
                visited.size === wfSteps.length ? waves : wfSteps.map((s) => [s]);

              const renderStepChip = (step: (typeof wfSteps)[number]) => {
                const nr = latestNodeByStep.get(step.id);
                const state = nr?.state ?? "pending";
                const agent = agentMap.get(step.agentId);
                const isStepActive =
                  state === "running" || state === "waiting_permission";
                return (
                  <span key={step.id} className="inline-flex items-center gap-2">
                    <span
                      className={`w-[28px] h-[28px] rounded-full inline-flex items-center justify-center shrink-0 ${
                        isStepActive ? "bg-[#EFF6FF]" : "bg-[#F8FAFC]"
                      }`}
                    >
                      <AgentLogo
                        agentId={step.agentId}
                        name={agent?.name}
                        size={19}
                      />
                    </span>
                    <span className="text-[14px] font-bold text-[#141518] tracking-[-0.02em]">
                      {agent?.name ?? step.agentId}
                    </span>
                    {state === "completed" ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[11.5px] font-semibold text-[#15803D]">
                        <Check size={11.5} strokeWidth={2.6} />
                        <span>{t("states.completed")}</span>
                      </span>
                    ) : isStepActive ? (
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#F0F0F2] text-[11.5px] font-semibold text-[#27272A]">
                        <span className="ct-dots-wave-sm" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                        <span>思考中</span>
                      </span>
                    ) : (
                      <StatusBadge state={state} compact dot />
                    )}
                  </span>
                );
              };

              return (
                <div className="shrink-0 mb-3 px-8 flex justify-center">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDrawerTab(drawerTab === "handoff" ? null : "handoff");
                    }}
                    aria-label={t("chat.drawerHandoff")}
                    title="点击查看上下文交接、工作区变更与事件日志"
                    className="ct-workflow-pill px-4 py-2 rounded-[14px] hover:bg-[#F8FAFC] inline-flex items-center gap-3.5 flex-wrap justify-center transition"
                  >
                    {displayWaves.map((wave, wIdx) => {
                      const waveDone = wave.every(
                        (s) => latestNodeByStep.get(s.id)?.state === "completed"
                      );
                      return (
                        <React.Fragment key={wIdx}>
                          {wave.length > 1 ? (
                            <span className="inline-flex items-center gap-3 px-3 py-1 rounded-[11px] bg-[#F8FAFC] border border-slate-900/[0.07]">
                              {wave.map((step, sIdx) => (
                                <React.Fragment key={step.id}>
                                  {renderStepChip(step)}
                                  {sIdx < wave.length - 1 && (
                                    <span
                                      aria-hidden="true"
                                      className="h-4 w-px bg-slate-900/[0.1]"
                                    />
                                  )}
                                </React.Fragment>
                              ))}
                            </span>
                          ) : (
                            renderStepChip(wave[0]!)
                          )}

                          {wIdx < displayWaves.length - 1 && (
                            <span
                              aria-hidden="true"
                              className={`w-8 h-[1.5px] rounded-full shrink-0 ${
                                waveDone ? "bg-[#93C5FD]" : "bg-slate-900/[0.1]"
                              }`}
                            />
                          )}
                        </React.Fragment>
                      );
                    })}
                  </button>
                </div>
              );
            })()}

            {/* Full-Width Card-less Editorial Messages Stream (scrollbar at far right edge) */}
            <div className="ct-chat-transcript relative flex-1 min-h-0">
            <div
              ref={scrollContainerRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                isNearBottomRef.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 96;
              }}
              className="ct-chat-scrollport h-full overflow-y-auto px-8"
            >
              <div data-chat-transcript-content className="space-y-2">
              {/* Paused / Failed Resume Bar */}
              {run && (run.state === "paused" || run.state === "failed") && (
                <div className="mb-4 rounded-[14px] border border-slate-900/[0.08] bg-[#F8FAFC] px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 text-[13.5px] text-[#374151]">
                    <StatusBadge state={run.state} compact dot />
                    <span>
                      {run.state === "paused"
                        ? "团队执行已暂停，可从当前成员继续执行"
                        : "上次运行未能完成，可重试恢复执行"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleResume}
                    className="ct-btn-primary inline-flex items-center gap-1.5 h-[34px] px-3.5 text-[13px] font-semibold shrink-0"
                  >
                    <Play size={12} fill="currentColor" />
                    <span>{t("chat.resume")}</span>
                  </button>
                </div>
              )}

              {/* Interrupted Recovery Banner */}
              {run && run.state === "interrupted" && (
                <div className="mb-4 rounded-[14px] border border-[#FED7AA] bg-[#FFF7ED] p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      size={17}
                      className="text-[#EA580C] shrink-0 mt-0.5"
                    />
                    <div className="space-y-1">
                      <h3 className="text-[14.5px] font-semibold text-[#9A3412]">
                        {t("chat.interruptedBannerTitle")}
                      </h3>
                      <p className="text-[13.5px] text-[#C2410C] leading-relaxed">
                        {t("chat.interruptedBannerDesc")}
                      </p>
                      {runDetail?.checkpoint && (
                        <p className="text-[13px] text-[#9A3412] font-medium">
                          已提交检查点：已完成{" "}
                          {runDetail.checkpoint.lastCompletedOrdinal + 1} /{" "}
                          {run.workflowSnapshot.steps.length} 个节点
                          {runDetail.checkpoint.recoveryMode ===
                          "session_resumed"
                            ? " · 原生会话已恢复"
                            : runDetail.checkpoint.recoveryMode ===
                                "context_rebuilt"
                              ? " · 已重建上下文"
                              : ""}
                        </p>
                      )}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-[13.5px] text-[#9A3412] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmReviewed}
                      onChange={(e) => setConfirmReviewed(e.target.checked)}
                      className="rounded border-[#FB923C]"
                    />
                    <span>{t("chat.confirmResume")}</span>
                  </label>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={!confirmReviewed}
                      onClick={handleResume}
                      className="ct-btn-primary inline-flex items-center gap-1.5 h-[36px] px-4 text-[13.5px] font-semibold disabled:opacity-40"
                    >
                      <RotateCcw size={13} />
                      <span>{t("chat.resume")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDrawerTab("diff")}
                      className="h-[36px] px-3.5 rounded-[10px] border border-[#FDBA74] bg-white text-[13.5px] font-medium text-[#9A3412] hover:bg-[#FFEDD5]"
                    >
                      查看工作区变更
                    </button>
                  </div>
                </div>
              )}

              {/* Empty Conversation State */}
              {messages.length === 0 && !isBusy && (
                <div className="py-16 text-center space-y-2.5" role="status">
                  <h2 className="text-[21px] font-bold text-[#141518] tracking-[-0.025em]">
                    {t("chat.emptyTitle")}
                  </h2>
                  <p className="text-[14px] text-[#64748B] max-w-md mx-auto leading-relaxed">
                    {t("chat.emptyHint")}
                  </p>
                </div>
              )}

              {/* Persisted Messages */}
              {messages.map((msg, idx) => {
                if (msg.role === "user") {
                  const isLastMessage = idx === messages.length - 1;
                  const orphanEvents =
                    !(isLastMessage && activeStreamsForConv.length > 0)
                      ? orphanEventsAfterMsgId.get(msg.id)
                      : undefined;
                  const msgMeta = msg.metadata as {
                    attachmentOnly?: boolean;
                    attachments?: Array<{
                      id: string;
                      name: string;
                      mimeType?: string;
                      kind: "image" | "text" | "file" | "workspace_ref";
                      size: number;
                      path?: string;
                      previewDataUrl?: string;
                    }>;
                  } | null;
                  const msgAttachments = msgMeta?.attachments ?? [];
                  const imageAttachments = msgAttachments.filter(
                    (a) => a.kind === "image"
                  );
                  const fileAttachments = msgAttachments.filter(
                    (a) => a.kind !== "image"
                  );
                  const isSyntheticAttachmentText =
                    msgMeta?.attachmentOnly === true ||
                    (msgAttachments.length > 0 &&
                      /^(\[附件:\s*[^\]]+\]\s*)+$/.test(msg.content.trim()));
                  const visibleUserText = isSyntheticAttachmentText
                    ? ""
                    : msg.content;

                  return (
                    <React.Fragment key={msg.id}>
                      <div id={chatTurnAnchorId(msg.id)} className="flex justify-end py-2.5">
                        <div className="max-w-[78%] flex flex-col items-end gap-2">
                          {/* Image Previews — Clean Floating Thumbnails Above Bubble */}
                          {imageAttachments.length > 0 && (
                            <div className="flex flex-wrap justify-end gap-2">
                              {imageAttachments.map((att) =>
                                att.previewDataUrl ? (
                                  <button
                                    key={att.id}
                                    type="button"
                                    onClick={() =>
                                      setLightboxImage({
                                        src: att.previewDataUrl!,
                                        name: att.name,
                                      })
                                    }
                                    title={`点击查看大图 · ${att.name}`}
                                    className={`group relative overflow-hidden rounded-[14px] border border-slate-900/[0.08] bg-[#F8FAFC] shadow-[0_2px_10px_rgba(15,23,42,0.06)] hover:shadow-[0_4px_16px_rgba(15,23,42,0.1)] transition cursor-zoom-in ${
                                      imageAttachments.length === 1
                                        ? "max-w-[240px] max-h-[200px]"
                                        : "w-[112px] h-[112px]"
                                    }`}
                                  >
                                    <img
                                      src={att.previewDataUrl}
                                      alt={att.name}
                                      className={
                                        imageAttachments.length === 1
                                          ? "block max-w-[240px] max-h-[200px] w-auto h-auto object-cover"
                                          : "w-full h-full object-cover"
                                      }
                                    />
                                  </button>
                                ) : (
                                  <div
                                    key={att.id}
                                    className="inline-flex items-center gap-2.5 px-3 py-2 rounded-[12px] bg-white border border-slate-900/[0.08] shadow-[0_1px_3px_rgba(15,23,42,0.04)] max-w-[240px]"
                                  >
                                    <span className="w-8 h-8 rounded-[8px] bg-[#EEF2FF] text-[#4F46E5] inline-flex items-center justify-center shrink-0">
                                      <ImageIcon size={15} />
                                    </span>
                                    <div className="min-w-0">
                                      <div className="text-[12.5px] font-medium text-[#141518] truncate">
                                        {att.name}
                                      </div>
                                      <div className="text-[11px] text-[#94A3B8]">
                                        图片 · {formatFileSize(att.size)}
                                      </div>
                                    </div>
                                  </div>
                                )
                              )}
                            </div>
                          )}

                          {/* Document / Code File Cards — Clean Floating Cards Above Bubble */}
                          {fileAttachments.length > 0 && (
                            <div className="flex flex-wrap justify-end gap-2">
                              {fileAttachments.map((att) => {
                                if (att.kind === "workspace_ref") {
                                  const isDir = att.mimeType === "inode/directory";
                                  const parentDir = getParentDirLabel(att.path);
                                  return (
                                    <div
                                      key={att.id}
                                      title={att.path ?? att.name}
                                      className="inline-flex items-center gap-2.5 pl-2.5 pr-3.5 py-2 rounded-[12px] bg-white border border-slate-900/[0.08] shadow-[0_1px_3px_rgba(15,23,42,0.04)] max-w-[240px]"
                                    >
                                      <FileTypeIconBox
                                        name={att.name}
                                        isDir={isDir}
                                        mimeType={att.mimeType}
                                        boxClassName="w-8 h-8 rounded-[8px]"
                                        iconSize={16.5}
                                      />
                                      <div className="min-w-0">
                                        <div className="text-[12.5px] font-medium text-[#141518] truncate leading-tight">
                                          {att.name}
                                        </div>
                                        <div className="text-[11px] text-[#94A3B8] truncate mt-0.5 leading-tight">
                                          {parentDir}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                }
                                const meta = resolveFileTypeVisual(att.name, {
                                  mimeType: att.mimeType,
                                });
                                return (
                                  <div
                                    key={att.id}
                                    title={att.name}
                                    className="inline-flex items-center gap-2.5 pl-2.5 pr-3.5 py-2 rounded-[12px] bg-white border border-slate-900/[0.08] shadow-[0_1px_3px_rgba(15,23,42,0.04)] max-w-[240px]"
                                  >
                                    <FileTypeIconBox
                                      name={att.name}
                                      mimeType={att.mimeType}
                                      boxClassName="w-8 h-8 rounded-[8px]"
                                      iconSize={16.5}
                                    />
                                    <div className="min-w-0">
                                      <div className="text-[12.5px] font-medium text-[#141518] truncate leading-tight">
                                        {att.name}
                                      </div>
                                      <div className="text-[11px] text-[#94A3B8] mt-0.5 leading-tight">
                                        {meta.label} · {formatFileSize(att.size)}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* User Text Bubble (only rendered when user actually wrote text) */}
                          {visibleUserText && (
                            <div className="ct-chat-user-message rounded-[18px] bg-[#F3F4F8] px-4.5 py-2.5 text-[16px] text-[#141518] whitespace-pre-wrap leading-[1.8]">
                              {visibleUserText}
                            </div>
                          )}
                        </div>
                      </div>
                      {orphanEvents && orphanEvents.length > 0 && (
                        <AcpActivityPanel
                          events={orphanEvents}
                          agentMap={agentMap}
                          isActive={isLastMessage && isBusy}
                        />
                      )}
                    </React.Fragment>
                  );
                }

                if (msg.role === "system") {
                  const metaErrorCode = (
                    msg.metadata as { errorCode?: string } | null
                  )?.errorCode;
                  if (
                    metaErrorCode === "CANCELLED" ||
                    msg.content.trim() === "Execution cancelled by user."
                  ) {
                    return null;
                  }
                  const isErr = msg.kind === "error";
                  if (isErr) {
                    const errAgentId = msg.agentId ?? lockedAgentId;
                    const errAgent = errAgentId
                      ? agentMap.get(errAgentId)
                      : null;
                    const errStepNum = msg.nodeRunId
                      ? nodeRunOrdinalById.get(msg.nodeRunId)
                      : undefined;
                    const nextMsgAfterErr = messages[idx + 1];
                    const isEndOfErrTurn = nextMsgAfterErr?.role === "user";
                    const isAuthFailure =
                      /auth.?required|-32000|unauthenticated|login required|subscription|sign in|api.?key|unauthorized/i.test(
                        msg.content
                      );
                    const parts = msg.content.split(/(https?:\/\/[^\s"'<>)\]]+)/g);

                    return (
                      <article
                        key={msg.id}
                        className={`ct-chat-assistant space-y-2.5 py-5 ${
                          isEndOfErrTurn
                            ? "border-b border-slate-900/[0.08] mb-2"
                            : ""
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          {errAgentId && (
                            <span className="w-[32px] h-[32px] rounded-full bg-[#F8FAFC] inline-flex items-center justify-center shrink-0">
                              <AgentLogo
                                agentId={errAgentId}
                                name={errAgent?.name}
                                size={21}
                              />
                            </span>
                          )}
                          <span className="text-[17px] font-bold text-[#141518] tracking-[-0.015em]">
                            {errAgent?.name ?? errAgentId ?? "Agent"}
                          </span>
                          {errStepNum && (
                            <span className="px-2 py-0.5 rounded-[6px] bg-[#F1F3F7] text-[#64748B] text-[12px] font-medium">
                              步骤 {errStepNum}
                            </span>
                          )}
                        </div>

                        <div className="pl-[44px] space-y-2">
                          <div className="rounded-[12px] border border-[#FECACA]/85 bg-[#FEF2F2]/75 px-3.5 py-2.5 text-[14px] leading-relaxed text-[#B91C1C] flex items-start gap-2.5">
                            <AlertTriangle
                              size={15.5}
                              className="text-[#DC2626] shrink-0 mt-0.5"
                            />
                            <div className="min-w-0 break-words">
                              {parts.map((part, pIdx) =>
                                /^https?:\/\//i.test(part) ? (
                                  <button
                                    key={pIdx}
                                    type="button"
                                    onClick={() =>
                                      void getBridge().openExternalUrl(part)
                                    }
                                    className="underline decoration-[#DC2626]/50 hover:decoration-[#DC2626] text-[#B91C1C] hover:text-[#991B1B] font-medium break-all text-left"
                                  >
                                    {part}
                                  </button>
                                ) : (
                                  <React.Fragment key={pIdx}>{part}</React.Fragment>
                                )
                              )}
                            </div>
                          </div>

                          {isAuthFailure && (
                            <div>
                              <button
                                type="button"
                                onClick={() => navigate("/agents")}
                                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#2563EB] hover:text-[#1D4ED8] transition"
                              >
                                <span>前往 Agents 页面检查登录与鉴权 →</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  }

                  return (
                    <div
                      key={msg.id}
                      className="my-2 rounded-[12px] border border-slate-900/[0.07] bg-[#F8FAFC] px-4 py-3 text-[13.5px] text-[#475569]"
                    >
                      {msg.content}
                    </div>
                  );
                }

                const agent = msg.agentId ? agentMap.get(msg.agentId) : null;
                const nodeHandoff = msg.nodeRunId
                  ? handoffByNodeRunId.get(msg.nodeRunId)
                  : undefined;
                const stepNum = msg.nodeRunId
                  ? nodeRunOrdinalById.get(msg.nodeRunId)
                  : undefined;
                const nextMsg = messages[idx + 1];
                const isFollowedBySameTurnStep =
                  nextMsg?.role === "assistant" ||
                  (idx === messages.length - 1 &&
                    (activeStreamsForConv.length > 0 || Boolean(thinkingInfo)));
                const isEndOfUserTurn = nextMsg?.role === "user";

                const rawSegments = (
                  msg.metadata as { segments?: TurnSegment[] } | null
                )?.segments;
                const persistedSegments =
                  Array.isArray(rawSegments) && rawSegments.length > 0
                    ? rawSegments
                    : null;

                return (
                  <article
                    key={msg.id}
                    className={`ct-chat-assistant space-y-2.5 ${
                      isFollowedBySameTurnStep ? "pt-4 pb-2" : "py-5"
                    } ${
                      isEndOfUserTurn ? "border-b border-slate-900/[0.08] mb-2" : ""
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      {msg.agentId && (
                        <span className="w-[32px] h-[32px] rounded-full bg-[#F8FAFC] inline-flex items-center justify-center shrink-0">
                          <AgentLogo
                            agentId={msg.agentId}
                            name={agent?.name}
                            size={21}
                          />
                        </span>
                      )}
                      <span className="text-[17px] font-bold text-[#141518] tracking-[-0.015em]">
                        {agent?.name ?? msg.agentId ?? "Agent"}
                      </span>
                      {stepNum && (
                        <span className="px-2 py-0.5 rounded-[6px] bg-[#F1F3F7] text-[#64748B] text-[12px] font-medium">
                          步骤 {stepNum}
                        </span>
                      )}
                    </div>

                    <div className="pl-[44px] ct-markdown space-y-2">
                      {persistedSegments ? (
                        persistedSegments.map((seg, sIdx) => {
                          if (seg.type === "text") {
                            return (
                              <div key={`txt-${sIdx}`}>
                                <MarkdownTextBlock text={seg.text} />
                              </div>
                            );
                          }
                          if (seg.type === "thought") {
                            return (
                              <InlineThoughtCard
                                key={`thought-${sIdx}`}
                                segment={seg}
                                isActive={false}
                              />
                            );
                          }
                          if (seg.type === "tool") {
                            return (
                              <InlineToolCallCard
                                key={`tool-${seg.toolCallId}-${sIdx}`}
                                segment={seg}
                                agentMap={agentMap}
                                allowRunningIndicator={false}
                              />
                            );
                          }
                          return (
                            <InlinePlanCard
                              key={`plan-${sIdx}`}
                              segment={seg}
                            />
                          );
                        })
                      ) : (
                        <MarkdownTextBlock text={msg.content} />
                      )}

                      {nodeHandoff && nodeHandoff.changedFiles.length > 0 && (
                        <div className="mt-4 pt-3 border-t border-slate-900/[0.06] space-y-2">
                          <div className="text-[12px] font-semibold text-[#64748B]">
                            变更文件
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {nodeHandoff.changedFiles.map((filePath) => (
                              <span
                                key={filePath}
                                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-[9px] bg-[#F8FAFC] border border-slate-900/[0.08] font-mono text-[12.5px] text-[#141518]"
                              >
                                <FileText
                                  size={13.5}
                                  className="text-[#475569] shrink-0"
                                />
                                <span>{filePath}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}

              {/* Live Streaming Output (True Chronological Interleaving: thought -> tool -> real-time markdown) */}
              {activeStreamsForConv.map((stream, i) => {
                const agent = agentMap.get(stream.agentId);
                return (
                  <article key={i} className="py-5 space-y-2.5">
                    <div className="flex items-center gap-3">
                      <span className="w-[32px] h-[32px] rounded-full bg-[#F8FAFC] inline-flex items-center justify-center shrink-0">
                        <AgentLogo
                          agentId={stream.agentId}
                          name={agent?.name}
                          size={21}
                        />
                      </span>
                      <span className="text-[17px] font-bold text-[#141518] tracking-[-0.015em]">
                        {agent?.name ?? stream.agentId}
                      </span>
                    </div>
                    <div className="pl-[44px] ct-markdown space-y-2">
                      {stream.segments.map((seg, sIdx) => {
                        const isLatestSeg = sIdx === stream.segments.length - 1;
                        if (seg.type === "text") {
                          return (
                            <div key={`live-txt-${sIdx}`}>
                              <MarkdownTextBlock text={seg.text} />
                            </div>
                          );
                        }
                        if (seg.type === "thought") {
                          return (
                            <InlineThoughtCard
                              key={`live-thought-${sIdx}`}
                              segment={seg}
                              isActive={isLatestSeg}
                            />
                          );
                        }
                        if (seg.type === "tool") {
                          return (
                            <InlineToolCallCard
                              key={`live-tool-${seg.toolCallId}-${sIdx}`}
                              segment={seg}
                              agentMap={agentMap}
                            />
                          );
                        }
                        return (
                          <InlinePlanCard
                            key={`live-plan-${sIdx}`}
                            segment={seg}
                          />
                        );
                      })}
                    </div>
                  </article>
                );
              })}

              {/* Compact 3-Dot Waiting Indicator (before first segment arrives) */}
              {thinkingInfo && (
                <ThinkingDotsBlock
                  agentId={thinkingInfo.agentId}
                  agentName={thinkingInfo.agentName}
                  stepNum={thinkingInfo.stepNum}
                  statusText={thinkingInfo.statusText}
                />
              )}

              {/* Legacy fallback ONLY if conversation has ACP events that could not be matched to any user message */}
              {!hasAnySegmentedContent && orphanEventsAfterMsgId.size === 0 && (
                <AcpActivityPanel
                  events={mergedConversationEvents}
                  agentMap={agentMap}
                  isActive={isBusy}
                />
              )}

              {actionNotice && (
                <div
                  role="alert"
                  className={`my-2 rounded-[12px] border px-4 py-3 text-[13.5px] flex items-center justify-between gap-3 ${
                    actionNotice.kind === "timeout"
                      ? "border-[#FCD34D] bg-[#FFFBEB] text-[#92400E]"
                      : "border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]"
                  }`}
                >
                  <span>{actionNotice.message}</span>
                  {actionNotice.kind === "timeout" && (
                    <button
                      type="button"
                      onClick={() => {
                        setActionNotice(null);
                        void refreshAll();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-white border border-[#FCD34D] text-[12.5px] font-semibold text-[#92400E] hover:bg-[#FEF3C7] shrink-0 transition"
                    >
                      <RefreshCw size={12.5} />
                      <span>刷新状态</span>
                    </button>
                  )}
                </div>
              )}

              <div ref={bottomAnchorRef} className="h-2" />
              </div>
            </div>
            <ChatTurnNavigation
              key={conversation.id}
              messages={messages}
              scrollRef={scrollContainerRef}
              onNavigate={() => { isNearBottomRef.current = false; }}
            />
            </div>

            {/* Compact, Strictly-Bounded Permission Approval Card pinned directly above the composer */}
            {pendingPermissions.length > 0 && (() => {
              const perm = pendingPermissions[0]!;
              const permAgent = agentMap.get(perm.agentId);
              const rawPreview = formatPermissionInputPreview(perm.rawInput);
              const rawTitle = (perm.toolTitle ?? "").trim();
              const isLongTitle = rawTitle.length > 88 || rawTitle.includes("\n");
              const displayTitle = isLongTitle
                ? getPermissionActionLabel(perm.toolKind)
                : rawTitle || getPermissionActionLabel(perm.toolKind);
              const permDiffs = extractDiffsFromPermissionInput(
                perm.rawInput,
                perm.locations
              );
              const codePreview =
                permDiffs.length > 0
                  ? null
                  : rawPreview ?? (isLongTitle ? rawTitle : null);
              const isResponding = Boolean(respondingPermIds[perm.id]);

              return (
                <div className="shrink-0 px-7 pt-2.5">
                  <div
                    data-testid="permission-approval-card"
                    className="ct-popover-in w-full max-w-[780px] mx-auto max-h-[340px] flex flex-col rounded-[16px] bg-white border border-slate-900/[0.1] shadow-[0_8px_28px_rgba(15,23,42,0.08)] overflow-hidden"
                  >
                    <div
                      data-kubai-trigger
                      className="shrink-0 px-4.5 pt-3.5 pb-2.5 flex items-center gap-2.5"
                    >
                      <span className="w-7 h-7 rounded-[9px] bg-[#F4F4F5] text-[#27272A] inline-flex items-center justify-center shrink-0">
                        <KubaiIcon icon={duoShield} size={16} trigger="parent" />
                      </span>
                      <span className="text-[14px] font-bold text-[#141518] tracking-[-0.015em]">
                        {t("chat.permissionTitle")}
                      </span>
                      {pendingPermissions.length > 1 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#F1F5F9] text-[11px] font-semibold text-[#475569] tabular-nums">
                          1 / {pendingPermissions.length}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#475569] ml-auto">
                        <AgentLogo
                          agentId={perm.agentId}
                          name={permAgent?.name}
                          size={15}
                        />
                        <span>{permAgent?.name ?? perm.agentId}</span>
                      </span>
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto px-4.5 pb-3">
                      {permDiffs.length > 0 ? (
                        <InlineDiffList
                          diffs={permDiffs}
                          maxHeightClass="max-h-[190px]"
                        />
                      ) : (
                        <div className="rounded-[11px] bg-[#F8FAFC] border border-slate-900/[0.07] px-3.5 py-2.5 space-y-2">
                          <div className="text-[13px] font-semibold text-[#141518] line-clamp-2 leading-snug">
                            {displayTitle}
                          </div>
                          {codePreview && (
                            <pre className="rounded-[9px] bg-[#F7F7F8] border border-[#E4E4E7] text-[#27272A] px-3 py-2 font-mono text-[12px] leading-[1.55] max-h-[120px] overflow-y-auto whitespace-pre-wrap break-all">
                              {codePreview}
                            </pre>
                          )}
                          {perm.locations && perm.locations.length > 0 && (
                            <div className="text-[11.5px] text-[#64748B] font-mono break-all">
                              范围：{perm.locations.join(", ")}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="shrink-0 px-4.5 py-2.5 bg-[#FAFBFD] border-t border-slate-900/[0.06] flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={isResponding}
                        onClick={() =>
                          void handlePermissionDecision(perm, "cancelled")
                        }
                        className="mr-auto h-[33px] px-2.5 rounded-[8px] text-[12.5px] font-medium text-[#64748B] hover:text-[#141518] hover:bg-slate-900/[0.04] disabled:opacity-50 transition"
                      >
                        取消
                      </button>
                      {perm.options.map((opt) => {
                        const isAllowOnce = opt.kind === "allow_once";
                        const isAllowAlways = opt.kind === "allow_always";
                        return (
                          <button
                            key={opt.optionId}
                            type="button"
                            disabled={isResponding}
                            onClick={() =>
                              void handlePermissionDecision(
                                perm,
                                "selected",
                                opt.optionId
                              )
                            }
                            className={`h-[33px] px-3.5 rounded-[9px] text-[12.5px] disabled:opacity-50 transition ${
                              isAllowOnce
                                ? "ct-btn-primary font-semibold"
                                : isAllowAlways
                                  ? "bg-[#F4F4F5] text-[#27272A] hover:bg-[#E4E4E7] font-semibold"
                                  : "bg-white border border-slate-900/[0.1] text-[#475569] hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#DC2626] font-medium"
                            }`}
                          >
                            {opt.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Sleek Floating Bottom ACP Composer */}
            <div className="shrink-0 pt-3 px-7">
              <div
                onClick={(e) => e.stopPropagation()}
                className="ct-chat-composer relative w-full max-w-[780px] mx-auto rounded-[20px] bg-white border border-slate-900/[0.1] shadow-[0_6px_28px_rgba(15,23,42,0.06)] focus-within:border-[#71717A] focus-within:shadow-[0_0_0_3px_rgba(39,39,42,0.08),0_6px_28px_rgba(15,23,42,0.06)] transition"
              >
                <ComposerAutocompletePopover
                  open={composerAutocomplete.open && !isBusy}
                  trigger={composerAutocomplete.trigger}
                  query={composerAutocomplete.query}
                  agentName={activeAgent?.name ?? lockedAgentId ?? undefined}
                  activeIndex={composerAutocomplete.activeIndex}
                  onHoverIndex={composerAutocomplete.setActiveIndex}
                  commandItems={composerAutocomplete.commandItems}
                  fileItems={composerAutocomplete.fileItems}
                  loadingCommands={composerAutocomplete.loadingCommands}
                  loadingFiles={composerAutocomplete.loadingFiles}
                  onSelect={composerAutocomplete.selectItem}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleFileInputChange(e)}
                />

                {/* Pending File / Image / Workspace Reference Preview Tray */}
                {attachments.length > 0 && (
                  <div className="px-4 pt-3.5 pb-1 flex flex-wrap items-center gap-2.5">
                    {attachments.map((att) => {
                      if (att.kind === "image" && att.data) {
                        const imgSrc = `data:${att.mimeType};base64,${att.data}`;
                        return (
                          <div
                            key={att.id}
                            className="group relative w-14 h-14 shrink-0"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({ src: imgSrc, name: att.name })
                              }
                              title={`${att.name} · 点击预览`}
                              className="w-full h-full rounded-[12px] overflow-hidden border border-slate-900/[0.09] bg-[#F8FAFC] shadow-[0_1px_4px_rgba(15,23,42,0.06)] hover:brightness-[0.97] transition block cursor-zoom-in"
                            >
                              <img
                                src={imgSrc}
                                alt={att.name}
                                className="w-full h-full object-cover"
                              />
                            </button>
                            <button
                              type="button"
                              aria-label={`移除 ${att.name}`}
                              onClick={() =>
                                setAttachments((prev) =>
                                  prev.filter((item) => item.id !== att.id)
                                )
                              }
                              className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#141518] text-white shadow-sm inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-[#334155] transition"
                            >
                              <X size={11} strokeWidth={2.4} />
                            </button>
                          </div>
                        );
                      }

                      if (att.kind === "workspace_ref") {
                        const isDir = att.mimeType === "inode/directory";
                        const parentDir = getParentDirLabel(att.path);
                        return (
                          <div
                            key={att.id}
                            title={att.path ?? att.name}
                            className="group relative flex items-center gap-2.5 h-14 pl-2.5 pr-3.5 rounded-[12px] bg-[#F8FAFC] border border-slate-900/[0.08] hover:border-slate-900/[0.15] max-w-[232px] transition"
                          >
                            <FileTypeIconBox
                              name={att.name}
                              isDir={isDir}
                              mimeType={att.mimeType}
                              boxClassName="w-9 h-9 rounded-[9px]"
                              iconSize={17.5}
                            />
                            <div className="min-w-0">
                              <div className="text-[12.5px] font-medium text-[#141518] truncate leading-tight">
                                {att.name}
                              </div>
                              <div className="text-[11px] text-[#94A3B8] truncate mt-0.5 leading-tight">
                                {parentDir}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label={`移除 ${att.name}`}
                              onClick={() =>
                                setAttachments((prev) =>
                                  prev.filter((item) => item.id !== att.id)
                                )
                              }
                              className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#141518] text-white shadow-sm inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-[#334155] transition"
                            >
                              <X size={11} strokeWidth={2.4} />
                            </button>
                          </div>
                        );
                      }

                      const meta = resolveFileTypeVisual(att.name, {
                        mimeType: att.mimeType,
                      });
                      return (
                        <div
                          key={att.id}
                          title={att.name}
                          className="group relative flex items-center gap-2.5 h-14 pl-2.5 pr-3.5 rounded-[12px] bg-[#F8FAFC] border border-slate-900/[0.08] hover:border-slate-900/[0.15] max-w-[220px] transition"
                        >
                          <FileTypeIconBox
                            name={att.name}
                            mimeType={att.mimeType}
                            boxClassName="w-9 h-9 rounded-[9px]"
                            iconSize={17.5}
                          />
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-[#141518] truncate leading-tight">
                              {att.name}
                            </div>
                            <div className="text-[11px] text-[#94A3B8] mt-0.5 leading-tight">
                              {meta.label} · {formatFileSize(att.size)}
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-label={`移除 ${att.name}`}
                            onClick={() =>
                              setAttachments((prev) =>
                                prev.filter((item) => item.id !== att.id)
                              )
                            }
                            className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#141518] text-white shadow-sm inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-[#334155] transition"
                          >
                            <X size={11} strokeWidth={2.4} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <textarea
                  ref={textareaRef}
                  aria-label={t("chat.followUpPlaceholder")}
                  name="follow-up"
                  rows={2}
                  value={followUp}
                  disabled={isBusy}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setFollowUp(nextVal);
                    composerAutocomplete.syncTriggerFromInput(
                      nextVal,
                      e.target.selectionStart ?? nextVal.length
                    );
                  }}
                  onClick={(e) => {
                    composerAutocomplete.syncTriggerFromInput(
                      e.currentTarget.value,
                      e.currentTarget.selectionStart ?? e.currentTarget.value.length
                    );
                  }}
                  onBlur={() => {
                    composerAutocomplete.close();
                  }}
                  onPaste={handleTextareaPaste}
                  onKeyDown={(e) => {
                    if (composerAutocomplete.handleKeyDown(e)) {
                      return;
                    }
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      void handleSendFollowUp();
                    }
                  }}
                  placeholder={
                    isWaitingPermission
                      ? "请先处理权限授权弹窗，或点击停止..."
                      : isBusy
                        ? "Agent 正在执行中，可等待完成或点击停止..."
                        : t("chat.followUpPlaceholder")
                  }
                  className="w-full resize-none px-5 pt-3.5 pb-1.5 text-[15.5px] leading-[1.65] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none max-h-36 bg-transparent rounded-t-[20px]"
                />

                {/* Minimal Borderless Composer Footer Bar */}
                {(() => {
                  const rawSessionState = detail.sessionState ?? null;
                  const cachedDefaults =
                    lockedMode === "single" && lockedAgentId
                      ? readCachedAgentSessionState(lockedAgentId)
                      : null;
                  const sessionState: ConversationSessionState | null = (() => {
                    if (
                      rawSessionState &&
                      (rawSessionState.configOptions.length > 0 ||
                        rawSessionState.modes)
                    ) {
                      // If rawSessionState came from an older snapshot missing per-model effortOptions,
                      // hydrate effortOptions from latest cachedDefaults for this agent immediately.
                      const cachedModelOpt = cachedDefaults?.configOptions.find(
                        (o) =>
                          (o.category === "model" || /model/i.test(o.id)) &&
                          o.type === "select"
                      );
                      const cachedEffortByModel = new Map(
                        (cachedModelOpt?.options ?? [])
                          .filter(
                            (c) =>
                              Array.isArray(c.effortOptions) &&
                              c.effortOptions.length > 0
                          )
                          .map((c) => [c.value, c.effortOptions!])
                      );
                      if (cachedEffortByModel.size > 0) {
                        return {
                          ...rawSessionState,
                          configOptions: rawSessionState.configOptions.map((o) =>
                            (o.category === "model" || /model/i.test(o.id)) &&
                            o.type === "select" &&
                            o.options
                              ? {
                                  ...o,
                                  options: o.options.map((c) =>
                                    c.effortOptions && c.effortOptions.length > 0
                                      ? c
                                      : cachedEffortByModel.has(c.value)
                                        ? {
                                            ...c,
                                            effortOptions:
                                              cachedEffortByModel.get(c.value),
                                          }
                                        : c
                                  ),
                                }
                              : o
                          ),
                        };
                      }
                      return rawSessionState;
                    }
                    if (cachedDefaults) {
                      return {
                        configOptions: cachedDefaults.configOptions,
                        modes: cachedDefaults.modes,
                        usage: rawSessionState?.usage ?? null,
                      };
                    }
                    return rawSessionState;
                  })();
                  const {
                    primaryApproval,
                    extraApprovalOptions,
                    modelOptions,
                  } = splitSessionControls(sessionState);

                  const useNativeApproval =
                    lockedMode === "single" &&
                    (Boolean(primaryApproval) || extraApprovalOptions.length > 0);

                  // Resolve current approval display label, description & risk tier
                  const activeApprovalInfo: {
                    label: string;
                    description: string;
                    tier: PermissionRiskTier;
                  } = (() => {
                    if (lockedMode === "single" && primaryApproval) {
                      if (primaryApproval.kind === "config") {
                        const opt = primaryApproval.option;
                        const val = String(opt.currentValue ?? "");
                        const choice = opt.options?.find((c) => c.value === val);
                        return formatApprovalOptionDisplay(
                          lockedAgentId,
                          val,
                          choice?.name ?? val,
                          choice?.description ?? null
                        );
                      }
                      const m = primaryApproval.availableModes.find(
                        (item) => item.id === primaryApproval.currentModeId
                      );
                      return formatApprovalOptionDisplay(
                        lockedAgentId,
                        primaryApproval.currentModeId,
                        m?.name ?? primaryApproval.currentModeId,
                        m?.description ?? null
                      );
                    }
                    return permissionMode === "full_access"
                      ? {
                          label: "最高权限",
                          description:
                            "自动放行文件写入、命令执行等权限请求",
                          tier: "danger",
                        }
                      : {
                          label: "默认审批",
                          description: "高风险操作前弹窗由你确认",
                          tier: "safe",
                        };
                  })();

                  const approvalExtraSuffix =
                    lockedMode === "single"
                      ? getApprovalTriggerBadgeSuffix(extraApprovalOptions)
                      : "";

                  const modelOpt =
                    modelOptions.find((o) => o.category === "model") ??
                    modelOptions.find((o) => /model/i.test(o.id)) ??
                    null;
                  const effortOpt =
                    modelOptions.find((o) => o.category === "thought_level") ??
                    modelOptions.find((o) =>
                      /effort|thought|reason/i.test(o.id)
                    ) ??
                    null;
                  const hasSelectableModelControls =
                    lockedMode === "single" && modelOptions.length > 0;
                  const modelLabel = modelOpt
                    ? findConfigOptionLabel(modelOpt)
                    : "";
                  const secondaryLabel = effortOpt
                    ? (() => {
                        const rawVal = String(effortOpt.currentValue ?? "");
                        const found = effortOpt.options?.find(
                          (o) => o.value === rawVal
                        );
                        return formatConfigChoiceDisplay(
                          effortOpt,
                          rawVal,
                          found?.name ?? rawVal,
                          found?.description ?? null
                        ).label;
                      })()
                    : "";
                  const canSend =
                    followUp.trim().length > 0 || attachments.length > 0;

                  const handleRefreshSessionOptions = async () => {
                    setPreparingSession(true);
                    try {
                      const res = await rpc<
                        "conversations.prepareSession",
                        {
                          ok: boolean;
                          sessionState: ConversationSessionState | null;
                          error?: string;
                        }
                      >("conversations.prepareSession", {
                        conversationId: conversation.id,
                      });
                      if (res.sessionState) {
                        queryClient.setQueryData<ConversationDetail | undefined>(
                          ["conversation", conversation.id],
                          (prev) =>
                            prev ? { ...prev, sessionState: res.sessionState } : prev
                        );
                      }
                    } catch {
                      // Ignore
                    } finally {
                      setPreparingSession(false);
                    }
                  };

                  const approvalBtnClass =
                    activeApprovalInfo.tier === "danger"
                      ? "text-[#E11D48] bg-[#FFF1F2]/85 hover:bg-[#FFE4E6]"
                      : activeApprovalInfo.tier === "plan"
                        ? "text-[#4F46E5] bg-[#EEF2FF]/80 hover:bg-[#E0E7FF]"
                        : activeApprovalInfo.tier === "balanced"
                          ? "text-[#334155] hover:text-[#141518] hover:bg-slate-900/[0.05]"
                          : "text-[#64748B] hover:text-[#141518] hover:bg-slate-900/[0.05]";

                  const tierDotClass = (tier: PermissionRiskTier) =>
                    tier === "danger"
                      ? "bg-[#F43F5E]"
                      : tier === "plan"
                        ? "bg-[#6366F1]"
                        : tier === "balanced"
                          ? "bg-[#3B82F6]"
                          : "bg-[#94A3B8]";

                  return (
                    <div className="px-3.5 pb-3 pt-1 flex items-center justify-between gap-2">
                      {/* Left: Upload File + Per-Agent Adapted Approval / Permission Popover */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => fileInputRef.current?.click()}
                          aria-label="上传文件或图片"
                          title="上传文件或图片（也支持在输入框直接粘贴截图）"
                          className="w-8 h-8 rounded-[9px] inline-flex items-center justify-center text-[#64748B] hover:text-[#141518] hover:bg-slate-900/[0.05] disabled:opacity-40 transition"
                        >
                          <Paperclip size={16} strokeWidth={1.9} />
                        </button>

                        <div ref={approvalPickerRef} className="relative">
                          <button
                            type="button"
                            data-kubai-trigger
                            disabled={isBusy || updatingOption}
                            onClick={() => {
                              setModelPickerOpen(false);
                              setApprovalPickerOpen((v) => !v);
                            }}
                            title={
                              activeApprovalInfo.description
                                ? `${activeApprovalInfo.label}：${activeApprovalInfo.description}`
                                : activeApprovalInfo.label
                            }
                            className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[9px] text-[12.5px] font-medium disabled:opacity-40 transition ${approvalBtnClass}`}
                          >
                            {activeApprovalInfo.tier === "danger" ? (
                              <KubaiIcon
                                icon={duoZap}
                                size={14.5}
                                trigger="parent"
                                className="text-[#F43F5E]"
                              />
                            ) : activeApprovalInfo.tier === "plan" ? (
                              <Compass
                                size={14.5}
                                strokeWidth={2}
                                className="text-[#4F46E5] shrink-0"
                              />
                            ) : (
                              <KubaiIcon
                                icon={duoShieldCheck}
                                size={15}
                                trigger="parent"
                                className={
                                  activeApprovalInfo.tier === "balanced"
                                    ? "text-[#3B82F6]"
                                    : "text-[#64748B]"
                                }
                              />
                            )}
                            {preparingSession &&
                            lockedMode === "single" &&
                            !useNativeApproval ? (
                              <span className="text-[#94A3B8]">加载权限...</span>
                            ) : (
                              <>
                                <span className="max-w-28 truncate">
                                  {activeApprovalInfo.label}
                                </span>
                                {approvalExtraSuffix && (
                                  <span className="text-[11.5px] opacity-75">
                                    · {approvalExtraSuffix}
                                  </span>
                                )}
                              </>
                            )}
                            <ChevronDown
                              size={12.5}
                              className="opacity-60 shrink-0"
                            />
                          </button>

                          {approvalPickerOpen && (
                            <div className="ct-popover-in absolute left-0 bottom-full mb-2 w-[308px] max-h-[400px] overflow-y-auto rounded-[14px] bg-white border border-slate-900/[0.09] shadow-[0_14px_38px_rgba(15,23,42,0.12)] p-2 z-40 space-y-2.5">
                              {useNativeApproval ? (
                                <>
                                  {primaryApproval && (
                                    <div className="space-y-1">
                                      <div className="px-2 pt-0.5 flex items-center justify-between gap-2">
                                        <span className="text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                                          {activeAgent?.name ?? "Agent"} 审批模式
                                        </span>
                                      </div>
                                      <div className="space-y-0.5">
                                        {primaryApproval.kind === "config"
                                          ? (
                                              primaryApproval.option.options ?? []
                                            ).map((choice) => {
                                              const selected =
                                                choice.value ===
                                                primaryApproval.option
                                                  .currentValue;
                                              const disp =
                                                formatApprovalOptionDisplay(
                                                  lockedAgentId,
                                                  choice.value,
                                                  choice.name,
                                                  choice.description
                                                );
                                              return (
                                                <button
                                                  key={choice.value}
                                                  type="button"
                                                  onClick={() => {
                                                    void handleSelectSessionOption(
                                                      primaryApproval.option.id,
                                                      choice.value
                                                    );
                                                    setApprovalPickerOpen(false);
                                                  }}
                                                  className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-start justify-between gap-2 transition ${
                                                    selected
                                                      ? disp.tier === "danger"
                                                        ? "bg-[#FFF1F2] text-[#BE123C]"
                                                        : "bg-[#EEF4FF] text-[#1D4ED8]"
                                                      : "text-[#334155] hover:bg-[#F8FAFC]"
                                                  }`}
                                                >
                                                  <span className="min-w-0 flex items-start gap-2">
                                                    <span
                                                      className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${tierDotClass(
                                                        disp.tier
                                                      )}`}
                                                    />
                                                    <span className="min-w-0">
                                                      <span className="block text-[13px] font-medium leading-snug">
                                                        {disp.label}
                                                      </span>
                                                      {disp.description && (
                                                        <span className="block text-[11.5px] text-[#64748B] leading-snug mt-0.5">
                                                          {disp.description}
                                                        </span>
                                                      )}
                                                    </span>
                                                  </span>
                                                  {selected && (
                                                    <Check
                                                      size={14}
                                                      className={`shrink-0 mt-0.5 ${
                                                        disp.tier === "danger"
                                                          ? "text-[#E11D48]"
                                                          : "text-[#2563EB]"
                                                      }`}
                                                    />
                                                  )}
                                                </button>
                                              );
                                            })
                                          : primaryApproval.availableModes.map(
                                              (modeItem) => {
                                                const selected =
                                                  modeItem.id ===
                                                  primaryApproval.currentModeId;
                                                const disp =
                                                  formatApprovalOptionDisplay(
                                                    lockedAgentId,
                                                    modeItem.id,
                                                    modeItem.name,
                                                    modeItem.description
                                                  );
                                                return (
                                                  <button
                                                    key={modeItem.id}
                                                    type="button"
                                                    onClick={() => {
                                                      void handleSelectSessionMode(
                                                        modeItem.id
                                                      );
                                                      setApprovalPickerOpen(
                                                        false
                                                      );
                                                    }}
                                                    className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-start justify-between gap-2 transition ${
                                                      selected
                                                        ? disp.tier === "danger"
                                                          ? "bg-[#FFF1F2] text-[#BE123C]"
                                                          : "bg-[#EEF4FF] text-[#1D4ED8]"
                                                        : "text-[#334155] hover:bg-[#F8FAFC]"
                                                    }`}
                                                  >
                                                    <span className="min-w-0 flex items-start gap-2">
                                                      <span
                                                        className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${tierDotClass(
                                                          disp.tier
                                                        )}`}
                                                      />
                                                      <span className="min-w-0">
                                                        <span className="block text-[13px] font-medium leading-snug">
                                                          {disp.label}
                                                        </span>
                                                        {disp.description && (
                                                          <span className="block text-[11.5px] text-[#64748B] leading-snug mt-0.5">
                                                            {disp.description}
                                                          </span>
                                                        )}
                                                      </span>
                                                    </span>
                                                    {selected && (
                                                      <Check
                                                        size={14}
                                                        className={`shrink-0 mt-0.5 ${
                                                          disp.tier === "danger"
                                                            ? "text-[#E11D48]"
                                                            : "text-[#2563EB]"
                                                        }`}
                                                      />
                                                    )}
                                                  </button>
                                                );
                                              }
                                            )}
                                      </div>
                                    </div>
                                  )}

                                  {extraApprovalOptions.map((opt) => (
                                    <div
                                      key={opt.id}
                                      className="space-y-1 pt-1.5 border-t border-slate-900/[0.06]"
                                    >
                                      <div className="px-2 pt-0.5 text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                                        {formatConfigOptionGroupTitle(opt)}
                                      </div>
                                      {opt.type === "boolean" ? (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            void handleSelectSessionOption(
                                              opt.id,
                                              !opt.currentValue
                                            );
                                            setApprovalPickerOpen(false);
                                          }}
                                          className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[13px] flex items-center justify-between hover:bg-[#F8FAFC] text-[#141518]"
                                        >
                                          <span>{opt.description || opt.name}</span>
                                          <span className="text-[12px] font-medium text-[#2563EB]">
                                            {opt.currentValue ? "已开启" : "已关闭"}
                                          </span>
                                        </button>
                                      ) : (
                                        <div className="space-y-0.5">
                                          {(opt.options ?? []).map((choice) => {
                                            const selected =
                                              choice.value === opt.currentValue;
                                            const disp =
                                              formatConfigChoiceDisplay(
                                                opt,
                                                choice.value,
                                                choice.name,
                                                choice.description
                                              );
                                            return (
                                              <button
                                                key={choice.value}
                                                type="button"
                                                onClick={() => {
                                                  void handleSelectSessionOption(
                                                    opt.id,
                                                    choice.value
                                                  );
                                                  setApprovalPickerOpen(false);
                                                }}
                                                className={`w-full px-2.5 py-1.5 rounded-[8px] text-left flex items-start justify-between gap-2 transition ${
                                                  selected
                                                    ? "bg-[#EEF4FF] text-[#1D4ED8]"
                                                    : "text-[#334155] hover:bg-[#F8FAFC]"
                                                }`}
                                              >
                                                <span className="min-w-0">
                                                  <span className="block text-[13px] font-medium leading-snug">
                                                    {disp.label}
                                                  </span>
                                                  {disp.description && (
                                                    <span className="block text-[11.5px] text-[#64748B] leading-snug mt-0.5">
                                                      {disp.description}
                                                    </span>
                                                  )}
                                                </span>
                                                {selected && (
                                                  <Check
                                                    size={13.5}
                                                    className="shrink-0 mt-0.5 text-[#2563EB]"
                                                  />
                                                )}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </>
                              ) : (
                                <div className="space-y-1">
                                  <div className="px-2 pt-0.5 text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                                    {lockedMode === "workflow"
                                      ? "团队审批策略"
                                      : "审批策略"}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPermissionMode("ask");
                                      setApprovalPickerOpen(false);
                                    }}
                                    className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-start justify-between gap-2 transition ${
                                      permissionMode === "ask"
                                        ? "bg-[#EEF4FF] text-[#1D4ED8]"
                                        : "text-[#334155] hover:bg-[#F8FAFC]"
                                    }`}
                                  >
                                    <span className="min-w-0 flex items-start gap-2">
                                      <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 bg-[#94A3B8]" />
                                      <span className="min-w-0">
                                        <span className="block text-[13px] font-medium leading-snug">
                                          默认审批
                                        </span>
                                        <span className="block text-[11.5px] text-[#64748B] leading-snug mt-0.5">
                                          高风险文件修改或命令执行前弹窗确认
                                        </span>
                                      </span>
                                    </span>
                                    {permissionMode === "ask" && (
                                      <Check
                                        size={14}
                                        className="shrink-0 mt-0.5 text-[#2563EB]"
                                      />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPermissionMode("full_access");
                                      setApprovalPickerOpen(false);
                                    }}
                                    className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-start justify-between gap-2 transition ${
                                      permissionMode === "full_access"
                                        ? "bg-[#FFF1F2] text-[#BE123C]"
                                        : "text-[#334155] hover:bg-[#F8FAFC]"
                                    }`}
                                  >
                                    <span className="min-w-0 flex items-start gap-2">
                                      <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 bg-[#F43F5E]" />
                                      <span className="min-w-0">
                                        <span className="block text-[13px] font-medium leading-snug">
                                          最高权限
                                        </span>
                                        <span className="block text-[11.5px] text-[#64748B] leading-snug mt-0.5">
                                          自动放行所有文件写入与命令执行请求
                                        </span>
                                      </span>
                                    </span>
                                    {permissionMode === "full_access" && (
                                      <Check
                                        size={14}
                                        className="shrink-0 mt-0.5 text-[#E11D48]"
                                      />
                                    )}
                                  </button>
                                  {lockedMode === "single" && (
                                    <div className="pt-1.5 mt-1 border-t border-slate-900/[0.06] px-2">
                                      <button
                                        type="button"
                                        disabled={preparingSession}
                                        onClick={() =>
                                          void handleRefreshSessionOptions()
                                        }
                                        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#2563EB] hover:text-[#1D4ED8] disabled:opacity-50"
                                      >
                                        <RefreshCw
                                          size={11.5}
                                          className={
                                            preparingSession ? "animate-spin" : ""
                                          }
                                        />
                                        <span>
                                          {preparingSession
                                            ? "正在获取该 Agent 的审批档位..."
                                            : "重新获取该 Agent 的专属审批档位"}
                                        </span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Right: Always-visible Context Usage + Always-visible Model/Effort Switcher + Circular Send */}
                      <div className="flex items-center gap-1 shrink-0">
                        <ContextUsageIndicator
                          usage={sessionState?.usage ?? null}
                        />

                        {lockedMode === "single" && (
                          <div ref={modelPickerRef} className="relative">
                            <button
                              type="button"
                              disabled={isBusy || updatingOption}
                              onClick={() => {
                                setApprovalPickerOpen(false);
                                setModelPickerOpen((v) => !v);
                              }}
                              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[9px] text-[13px] text-[#475569] hover:text-[#141518] hover:bg-slate-900/[0.05] disabled:opacity-50 transition"
                              title="切换模型与思考程度"
                            >
                              {lockedAgentId && (
                                <AgentLogo
                                  agentId={lockedAgentId}
                                  name={activeAgent?.name ?? lockedAgentId}
                                  size={15}
                                />
                              )}
                              {preparingSession && !hasSelectableModelControls ? (
                                <span className="text-[12.5px] text-[#94A3B8]">
                                  加载模型...
                                </span>
                              ) : modelLabel || secondaryLabel ? (
                                <>
                                  {modelLabel && (
                                    <span className="font-medium text-[#141518] max-w-36 truncate">
                                      {modelLabel}
                                    </span>
                                  )}
                                  {secondaryLabel && (
                                    <span className="text-[#64748B] max-w-20 truncate">
                                      {secondaryLabel}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <span className="font-medium text-[#475569]">
                                  默认模型
                                </span>
                              )}
                              <ChevronDown
                                size={13}
                                className="text-[#94A3B8] shrink-0"
                              />
                            </button>

                            {modelPickerOpen && (() => {
                              const extraModelOptions = modelOptions.filter(
                                (o) =>
                                  o.id !== modelOpt?.id &&
                                  o.id !== effortOpt?.id
                              );
                              return (
                                <div
                                  ref={modelMenuCardRef}
                                  onMouseLeave={() => setHoveredModel(null)}
                                  className="ct-popover-in absolute right-0 bottom-full mb-2 w-[232px] rounded-[14px] bg-white border border-slate-900/[0.09] shadow-[0_14px_38px_rgba(15,23,42,0.12)] p-1.5 z-40"
                                >
                                  {hasSelectableModelControls ? (
                                    <>
                                      {modelOpt && modelOpt.type === "select" ? (
                                        <div>
                                          <div className="px-2.5 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                                            模型
                                          </div>
                                          <div className="max-h-[300px] overflow-y-auto space-y-0.5 pr-0.5">
                                            {(modelOpt.options ?? []).map((choice) => {
                                              const selected =
                                                choice.value === modelOpt.currentValue;
                                              const isHovered =
                                                hoveredModel?.value === choice.value;
                                              const creditInfo =
                                                formatModelCreditSubtitle(
                                                  choice.description
                                                );
                                              const rowEffortChoices =
                                                choice.effortOptions &&
                                                choice.effortOptions.length > 0
                                                  ? choice.effortOptions
                                                  : effortOpt?.options ?? [];
                                              const rowHasEffortSubmenu =
                                                Boolean(
                                                  modelOpt &&
                                                    effortOpt &&
                                                    effortOpt.type === "select" &&
                                                    rowEffortChoices.length > 0
                                                );
                                              return (
                                                <button
                                                  key={choice.value}
                                                  type="button"
                                                  onMouseEnter={(e) => {
                                                    if (!rowHasEffortSubmenu) {
                                                      setHoveredModel(null);
                                                      return;
                                                    }
                                                    const cardRect =
                                                      modelMenuCardRef.current?.getBoundingClientRect();
                                                    const rowRect =
                                                      e.currentTarget.getBoundingClientRect();
                                                    const rawTop = cardRect
                                                      ? rowRect.top - cardRect.top
                                                      : 0;
                                                    const cardHeight = cardRect
                                                      ? cardRect.height
                                                      : 280;
                                                    const estSubmenuHeight = Math.min(
                                                      280,
                                                      rowEffortChoices.length * 32 +
                                                        36
                                                    );
                                                    const clampedTop = Math.max(
                                                      0,
                                                      Math.min(
                                                        rawTop - 26,
                                                        Math.max(
                                                          0,
                                                          cardHeight - estSubmenuHeight
                                                        )
                                                      )
                                                    );
                                                    const flipLeft = cardRect
                                                      ? cardRect.right + 156 >
                                                        window.innerWidth - 12
                                                      : false;
                                                    setHoveredModel({
                                                      value: choice.value,
                                                      top: clampedTop,
                                                      flipLeft,
                                                    });
                                                  }}
                                                  onClick={() => {
                                                    const curEffortVal = String(
                                                      effortOpt?.currentValue ?? ""
                                                    );
                                                    const needsEffortSync =
                                                      Boolean(
                                                        effortOpt &&
                                                          rowEffortChoices.length >
                                                            0 &&
                                                          !rowEffortChoices.some(
                                                            (e) =>
                                                              e.value ===
                                                              curEffortVal
                                                          )
                                                      );
                                                    if (
                                                      needsEffortSync &&
                                                      effortOpt
                                                    ) {
                                                      const fallbackEffort =
                                                        rowEffortChoices.find(
                                                          (e) =>
                                                            e.value === "high"
                                                        )?.value ??
                                                        rowEffortChoices[0]!.value;
                                                      void handleSelectModelAndEffort(
                                                        {
                                                          modelConfigId:
                                                            modelOpt.id,
                                                          targetModelValue:
                                                            choice.value,
                                                          currentModelValue:
                                                            modelOpt.currentValue,
                                                          effortConfigId:
                                                            effortOpt.id,
                                                          targetEffortValue:
                                                            fallbackEffort,
                                                        }
                                                      );
                                                    } else {
                                                      void handleSelectSessionOption(
                                                        modelOpt.id,
                                                        choice.value
                                                      );
                                                    }
                                                    setModelPickerOpen(false);
                                                  }}
                                                  className={`w-full px-2.5 ${
                                                    creditInfo ? "py-1.5" : "py-2"
                                                  } rounded-[8px] text-left text-[13px] flex items-center justify-between gap-2 transition ${
                                                    selected
                                                      ? "bg-[#EEF4FF] text-[#1D4ED8] font-medium"
                                                      : isHovered
                                                        ? "bg-[#F4F6FA] text-[#141518]"
                                                        : "text-[#334155] hover:bg-[#F4F6FA]"
                                                  }`}
                                                >
                                                  <span className="min-w-0 flex-1">
                                                    <span className="block truncate leading-snug">
                                                      {choice.name}
                                                    </span>
                                                    {creditInfo && (
                                                      <span
                                                        className={`block truncate text-[11px] leading-tight mt-0.5 font-normal ${
                                                          creditInfo.isFree
                                                            ? "text-[#059669]"
                                                            : selected
                                                              ? "text-[#3B82F6]"
                                                              : "text-[#94A3B8]"
                                                        }`}
                                                      >
                                                        {creditInfo.text}
                                                      </span>
                                                    )}
                                                  </span>
                                                  <span className="inline-flex items-center gap-1 shrink-0">
                                                    {selected && (
                                                      <Check
                                                        size={13.5}
                                                        className="text-[#2563EB]"
                                                      />
                                                    )}
                                                    {rowHasEffortSubmenu && (
                                                      <ChevronRight
                                                        size={13}
                                                        className={
                                                          isHovered || selected
                                                            ? "text-[#64748B]"
                                                            : "text-[#CBD5E1]"
                                                        }
                                                      />
                                                    )}
                                                  </span>
                                                </button>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      ) : effortOpt && effortOpt.type === "select" ? (
                                        <div>
                                          <div className="px-2.5 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                                            思考深度
                                          </div>
                                          <div className="space-y-0.5">
                                            {(effortOpt.options ?? []).map((choice) => {
                                              const selected =
                                                choice.value === effortOpt.currentValue;
                                              const disp = formatConfigChoiceDisplay(
                                                effortOpt,
                                                choice.value,
                                                choice.name,
                                                choice.description
                                              );
                                              return (
                                                <button
                                                  key={choice.value}
                                                  type="button"
                                                  onClick={() => {
                                                    void handleSelectSessionOption(
                                                      effortOpt.id,
                                                      choice.value
                                                    );
                                                    setModelPickerOpen(false);
                                                  }}
                                                  className={`w-full px-2.5 py-1.5 rounded-[8px] text-left text-[13px] flex items-center justify-between gap-2 transition ${
                                                    selected
                                                      ? "bg-[#EEF4FF] text-[#1D4ED8] font-medium"
                                                      : "text-[#334155] hover:bg-[#F4F6FA]"
                                                  }`}
                                                >
                                                  <span className="truncate">
                                                    {disp.label}
                                                  </span>
                                                  {selected && (
                                                    <Check
                                                      size={13.5}
                                                      className="shrink-0 text-[#2563EB]"
                                                    />
                                                  )}
                                                </button>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      ) : null}

                                      {/* Compact inline footer toggles for extra non-effort options (e.g. Fast mode / Multitask) */}
                                      {extraModelOptions.length > 0 && (
                                        <div
                                          onMouseEnter={() => setHoveredModel(null)}
                                          className="mt-1.5 pt-1.5 border-t border-slate-900/[0.06] space-y-0.5"
                                        >
                                          {extraModelOptions.map((opt) => {
                                            if (opt.type === "boolean") {
                                              return (
                                                <button
                                                  key={opt.id}
                                                  type="button"
                                                  onClick={() => {
                                                    void handleSelectSessionOption(
                                                      opt.id,
                                                      !opt.currentValue
                                                    );
                                                    setModelPickerOpen(false);
                                                  }}
                                                  className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12.5px] flex items-center justify-between hover:bg-[#F4F6FA] text-[#334155]"
                                                >
                                                  <span className="truncate">
                                                    {formatConfigOptionGroupTitle(opt)}
                                                  </span>
                                                  <span
                                                    className={`text-[11.5px] font-medium shrink-0 ${
                                                      opt.currentValue
                                                        ? "text-[#2563EB]"
                                                        : "text-[#94A3B8]"
                                                    }`}
                                                  >
                                                    {opt.currentValue
                                                      ? "已开启"
                                                      : "已关闭"}
                                                  </span>
                                                </button>
                                              );
                                            }
                                            const choices = opt.options ?? [];
                                            if (choices.length === 2) {
                                              const nextChoice =
                                                choices.find(
                                                  (c) => c.value !== opt.currentValue
                                                ) ?? choices[0];
                                              const curChoice = choices.find(
                                                (c) => c.value === opt.currentValue
                                              );
                                              const curDisp = curChoice
                                                ? formatConfigChoiceDisplay(
                                                    opt,
                                                    curChoice.value,
                                                    curChoice.name,
                                                    curChoice.description
                                                  )
                                                : null;
                                              const isActive =
                                                String(opt.currentValue).toLowerCase() ===
                                                "on";
                                              return (
                                                <button
                                                  key={opt.id}
                                                  type="button"
                                                  onClick={() => {
                                                    if (nextChoice) {
                                                      void handleSelectSessionOption(
                                                        opt.id,
                                                        nextChoice.value
                                                      );
                                                    }
                                                    setModelPickerOpen(false);
                                                  }}
                                                  className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12.5px] flex items-center justify-between hover:bg-[#F4F6FA] text-[#334155]"
                                                >
                                                  <span className="truncate">
                                                    {formatConfigOptionGroupTitle(opt)}
                                                  </span>
                                                  <span
                                                    className={`text-[11.5px] font-medium shrink-0 ${
                                                      isActive
                                                        ? "text-[#2563EB]"
                                                        : "text-[#94A3B8]"
                                                    }`}
                                                  >
                                                    {curDisp?.label ??
                                                      String(opt.currentValue ?? "")}
                                                  </span>
                                                </button>
                                              );
                                            }
                                            return null;
                                          })}
                                        </div>
                                      )}

                                      {/* Cascading Hover Submenu for Thinking Depth (思考深度) */}
                                      {hoveredModel &&
                                        modelOpt &&
                                        effortOpt &&
                                        (() => {
                                          const hoveredChoice = (
                                            modelOpt.options ?? []
                                          ).find(
                                            (c) =>
                                              c.value === hoveredModel.value
                                          );
                                          const submenuEfforts =
                                            hoveredChoice?.effortOptions &&
                                            hoveredChoice.effortOptions.length >
                                              0
                                              ? hoveredChoice.effortOptions
                                              : effortOpt.options ?? [];
                                          if (submenuEfforts.length === 0) {
                                            return null;
                                          }
                                          return (
                                            <div
                                              style={{ top: hoveredModel.top }}
                                              className={`absolute z-50 ${
                                                hoveredModel.flipLeft
                                                  ? "right-full pr-1.5"
                                                  : "left-full pl-1.5"
                                              }`}
                                            >
                                              <div className="ct-popover-in w-[136px] rounded-[12px] bg-white border border-slate-900/[0.09] shadow-[0_12px_32px_rgba(15,23,42,0.12)] p-1.5">
                                                <div className="px-2 pt-0.5 pb-1 text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                                                  思考深度
                                                </div>
                                                <div className="space-y-0.5">
                                                  {submenuEfforts.map(
                                                    (choice) => {
                                                      const isCurrentEffort =
                                                        choice.value ===
                                                        effortOpt.currentValue;
                                                      const isCurrentModel =
                                                        hoveredModel.value ===
                                                        modelOpt.currentValue;
                                                      const disp =
                                                        formatConfigChoiceDisplay(
                                                          effortOpt,
                                                          choice.value,
                                                          choice.name,
                                                          choice.description
                                                        );
                                                      return (
                                                        <button
                                                          key={choice.value}
                                                          type="button"
                                                          onClick={() => {
                                                            void handleSelectModelAndEffort(
                                                              {
                                                                modelConfigId:
                                                                  modelOpt.id,
                                                                targetModelValue:
                                                                  hoveredModel.value,
                                                                currentModelValue:
                                                                  modelOpt.currentValue,
                                                                effortConfigId:
                                                                  effortOpt.id,
                                                                targetEffortValue:
                                                                  choice.value,
                                                              }
                                                            );
                                                            setModelPickerOpen(
                                                              false
                                                            );
                                                          }}
                                                          className={`w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12.5px] flex items-center justify-between gap-2 transition ${
                                                            isCurrentEffort &&
                                                            isCurrentModel
                                                              ? "bg-[#EEF4FF] text-[#1D4ED8] font-medium"
                                                              : isCurrentEffort
                                                                ? "bg-[#F8FAFC] text-[#141518] font-medium hover:bg-[#EEF4FF] hover:text-[#1D4ED8]"
                                                                : "text-[#334155] hover:bg-[#F4F6FA]"
                                                          }`}
                                                        >
                                                          <span className="truncate">
                                                            {disp.label}
                                                          </span>
                                                          {isCurrentEffort && (
                                                            <Check
                                                              size={13}
                                                              className={
                                                                isCurrentModel
                                                                  ? "shrink-0 text-[#2563EB]"
                                                                  : "shrink-0 text-[#94A3B8]"
                                                              }
                                                            />
                                                          )}
                                                        </button>
                                                      );
                                                    }
                                                  )}
                                                </div>
                                              </div>
                                            </div>
                                          );
                                        })()}
                                    </>
                                  ) : (
                                    <div className="px-2.5 py-2 space-y-2 text-[12.5px] text-[#64748B]">
                                      <p className="leading-relaxed">
                                        {preparingSession
                                          ? "正在连接 Agent 获取可用模型..."
                                          : "当前 Agent 暂未返回可切换的模型选项。"}
                                      </p>
                                      <button
                                        type="button"
                                        disabled={preparingSession}
                                        onClick={() =>
                                          void handleRefreshSessionOptions()
                                        }
                                        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#2563EB] hover:text-[#1D4ED8] disabled:opacity-50"
                                      >
                                        <RefreshCw
                                          size={12}
                                          className={
                                            preparingSession ? "animate-spin" : ""
                                          }
                                        />
                                        <span>重新获取模型选项</span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        )}

                        {isBusy ? (
                          <>
                            {isRunActive && (
                              <button
                                type="button"
                                onClick={handlePauseAfterCurrent}
                                disabled={Boolean(run?.pauseRequested)}
                                title={t("chat.pauseAfterStep")}
                                className="ct-btn-secondary inline-flex items-center gap-1.5 h-8 px-2.5 text-[12px] font-medium disabled:opacity-50"
                              >
                                <Pause size={12} />
                                <span>
                                  {run?.pauseRequested ? "本步后暂停" : "暂停"}
                                </span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleStop}
                              aria-label={t("chat.stop")}
                              title={t("chat.stop")}
                              className="w-[34px] h-[34px] rounded-full border border-[#FECACA] bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2] inline-flex items-center justify-center shrink-0 transition"
                            >
                              <Square size={11} fill="currentColor" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={!canSend}
                            aria-label={t("home.send")}
                            onClick={() => void handleSendFollowUp()}
                            className="w-[34px] h-[34px] rounded-full bg-[#141518] text-white hover:bg-[#27272A] disabled:opacity-30 inline-flex items-center justify-center shrink-0 transition"
                          >
                            <ArrowUp size={16} strokeWidth={2.2} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        </div>

        {/* Floating Right Workspace Inspector Drawer (File Tree, Real-Time Git Diff, Handoff, Logs) */}
        {drawerTab && projectId && (
          <WorkspaceInspectorDrawer
            projectId={projectId}
            tab={drawerTab}
            onTabChange={setDrawerTab}
            onClose={() => setDrawerTab(null)}
            wsStatus={wsStatus}
            run={run}
            handoffs={runDetail?.handoffs ?? []}
            artifacts={runDetail?.artifacts ?? []}
            events={mergedConversationEvents}
            agentMap={agentMap}
            summaryBullets={summaryBullets}
            allHandoffChangedFiles={allHandoffChangedFiles}
          />
        )}
      </div>

      {/* Minimal Image Preview Lightbox */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.name}
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex flex-col items-center justify-center p-6"
        >
          <button
            type="button"
            aria-label="关闭预览"
            onClick={() => setLightboxImage(null)}
            className="absolute top-5 right-5 w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center transition"
          >
            <X size={18} />
          </button>
          <img
            src={lightboxImage.src}
            alt={lightboxImage.name}
            onClick={(e) => e.stopPropagation()}
            className="max-w-[88vw] max-h-[80vh] rounded-[14px] object-contain shadow-2xl"
          />
          <div className="mt-3 px-3 py-1 rounded-full bg-black/45 text-white/90 text-[12.5px] max-w-[70vw] truncate">
            {lightboxImage.name}
          </div>
        </div>
      )}
    </div>
  );
};
