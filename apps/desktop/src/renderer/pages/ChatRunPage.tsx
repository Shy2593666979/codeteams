import { VoiceInputButton } from "../components/VoiceInputButton";
import { collectTurnOutputAssets } from "../lib/turn-output";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useAtom, useAtomValue } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Pencil,
  Send,
  Trash2,
  Compass,
  Copy,
  FolderOpen,
  Image as ImageIcon,
  PanelRight,
  Plus,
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
  ControlActionKind,
  Conversation,
  ConversationSessionState,
  CoreEvent,
  ExecutionPreview,
  Message,
  NodeRun,
  PermissionRequest,
  Project,
  RouteDecision,
  RunCheckpoint,
  SessionConfigOptionInfo,
  SessionContextUsage,
  TeamRunSnapshot,
  TurnSegment,
  TurnToolSegment,
  WorkflowRecord,
  WorkflowRun,
  WorkspaceOutputFile,
  WorkspaceStatus,
} from "@codeteams/shared";
import { getBridge, rpc } from "../lib/bridge";
import { tr, useTr } from "../lib/i18n";
import { TeamRunCard } from "../components/TeamRunCard";
import { isLiveTeamFlow, isWorkspaceTeamRun } from "../components/WorkspaceTeamFlow";
import { WorkspaceIcon } from "../components/WorkspaceIcon";
import { TeamPreviewCard } from "../components/TeamPreviewCard";
import { groupTurnSegments } from "../lib/tool-activity";
import { splitCompletionReport } from "../lib/chat-completion-report";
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
  selectedAgentIdAtom,
} from "../store/atoms";
import { AgentLogo } from "../components/AgentLogo";
import { getTeamAgentIds } from "../lib/team-presets";
import { ChatWorkspaceHeader } from "../components/ChatWorkspaceHeader";
import { BranchPicker } from "../components/BranchPicker";
import { OutputSpeedIndicator } from "../components/OutputSpeedIndicator";
import { MermaidDiagramBlock } from "../components/MermaidDiagramBlock";
import { TurnTokenUsageFooter } from "../components/TurnTokenUsageFooter";
import { TurnEditedFiles } from "../components/TurnEditedFiles";
import {
  classifyLocalFilePath,
  isPreviewableImageAsset,
  type TurnFileChange,
  type TurnReview,
} from "../lib/turn-output";
import { ChatTurnNavigation, chatTurnAnchorId } from "../components/ChatTurnNavigation";
import { StatusBadge } from "../components/StatusBadge";
import {
  AcpActivityPanel,
  InlineActivityDisclosure,
  InlineThoughtCard,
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
  HighlightedMentionText,
  MentionHighlightBackdrop,
  extractMatchedMentions,
  getParentDirLabel,
  useComposerAutocomplete,
  useMentionBackdropHover,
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
      reader.onerror = () =>
        reject(new Error(tr(`无法读取图片 ${file.name}`, `Unable to read image ${file.name}`)));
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
  const tr = useTr();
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
          ? tr(
              `上下文窗口：${used.toLocaleString()} / ${usage!.size!.toLocaleString()} tokens (${pct}%)`,
              `Context window: ${used.toLocaleString()} / ${usage!.size!.toLocaleString()} tokens (${pct}%)`
            )
          : tr(
              `上下文用量：${used.toLocaleString()} tokens`,
              `Context usage: ${used.toLocaleString()} tokens`
            ),
        usage?.inputTokens != null
          ? tr(
              `输入：${usage.inputTokens.toLocaleString()}`,
              `Input: ${usage.inputTokens.toLocaleString()}`
            )
          : null,
        usage?.outputTokens != null
          ? tr(
              `输出：${usage.outputTokens.toLocaleString()}`,
              `Output: ${usage.outputTokens.toLocaleString()}`
            )
          : null,
        usage?.cachedReadTokens != null && usage.cachedReadTokens > 0
          ? tr(
              `缓存命中：${usage.cachedReadTokens.toLocaleString()}`,
              `Cached: ${usage.cachedReadTokens.toLocaleString()}`
            )
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : tr(
        "上下文用量：0%（等待 Agent 返回真实 Token 统计）",
        "Context usage: 0% (waiting for token usage from agent)"
      );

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
  const truncatedSuffix = tr("\n… (已截断)", "\n… (truncated)");
  if (typeof rawInput === "string") {
    const s = rawInput.trim();
    return s ? (s.length > 4000 ? `${s.slice(0, 4000)}${truncatedSuffix}` : s) : null;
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
        return s.length > 4000 ? `${s.slice(0, 4000)}${truncatedSuffix}` : s;
      }
    }
    try {
      const json = JSON.stringify(rawInput, null, 2).trim();
      if (!json || json === "{}") return null;
      return json.length > 4000 ? `${json.slice(0, 4000)}${truncatedSuffix}` : json;
    } catch {
      return null;
    }
  }
  return String(rawInput);
}

function getPermissionActionLabel(toolKind?: string | null): string {
  const k = (toolKind ?? "").toLowerCase();
  if (k === "execute" || k === "command" || k === "shell" || k === "terminal") {
    return tr("执行终端命令", "Run terminal command");
  }
  if (k === "edit" || k === "write" || k === "move") return tr("编辑或写入文件", "Edit or write file");
  if (k === "delete") return tr("删除文件", "Delete file");
  if (k === "read") return tr("读取文件", "Read file");
  if (k === "fetch") return tr("访问网络资源", "Access network resource");
  return tr("执行工具操作", "Run tool action");
}

interface RunDetail {
  run: WorkflowRun;
  nodeRuns: NodeRun[];
  checkpoint: RunCheckpoint | null;
  handoffs: ContextHandoff[];
  artifacts: Artifact[];
  pendingPermissions: PermissionRequest[];
}

const ChatCodeBlock: React.FC<{
  language?: string;
  code: string;
  streaming?: boolean;
}> = ({
  language,
  code,
  streaming,
}) => {
  const tr = useTr();
  const [copied, setCopied] = useState(false);

  if (language?.trim().toLowerCase() === "mermaid") {
    return <MermaidDiagramBlock code={code} streaming={streaming} />;
  }

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3.5 rounded-[11px] overflow-hidden bg-[#F7F7F8] border border-[#E4E4E7]">
      <div className="h-[34px] px-3.5 bg-[#F0F0F2] border-b border-[#E4E4E7] flex items-center justify-between text-[12.5px] font-medium text-[#3F3F46]">
        <span>{language || "Code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={tr("复制代码", "Copy code")}
          className="inline-flex items-center gap-1.5 px-2 py-1 -mr-1.5 rounded-[6px] font-normal text-[#626269] hover:text-[#18181B] hover:bg-white/60 transition"
        >
          {copied ? (
            <>
              <Check size={13} className="text-[#059669]" />
              <span className="text-[#059669]">{tr("已复制", "Copied")}</span>
            </>
          ) : (
            <>
              <Copy size={13} />
              <span>{tr("复制", "Copy")}</span>
            </>
          )}
        </button>
      </div>
      <pre className="px-3.5 py-3 overflow-x-auto text-[13.5px] leading-[1.7] font-mono text-[#27272A]">
        <code>{code}</code>
      </pre>
    </div>
  );
};

const KNOWN_FILE_EXT_RE =
  /\.(tsx?|jsx?|mjs|cjs|py|pyi|rs|go|java|kt|c|h|cpp|hpp|cs|rb|php|swift|css|scss|less|html|htm|json|jsonc|ya?ml|toml|ini|md|mdx|sql|sh|ps1|bat|cmd|xml|svg|png|jpe?g|webp|gif|txt|lock|env|vue|svelte|prisma|graphql|proto)$/i;

const KNOWN_DOT_OR_ROOT_FILES = new Set([
  ".gitignore",
  ".gitattributes",
  ".env",
  ".env.local",
  ".env.example",
  ".editorconfig",
  ".npmrc",
  ".prettierrc",
  "dockerfile",
  "makefile",
  "license",
  "readme",
]);

function extractClickableWorkspacePath(raw: string): string | null {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (
    !trimmed ||
    trimmed.length > 180 ||
    /\s/.test(trimmed) ||
    /^(https?:|mailto:|#|-)/.test(trimmed) ||
    trimmed.includes("..")
  ) {
    return null;
  }
  const clean = trimmed
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/:\d+(?::\d+)?$/, "");
  if (!clean || clean.startsWith("/") || /^[A-Za-z]:\//.test(clean)) return null;
  const base = clean.split("/").at(-1)?.toLowerCase() ?? "";
  if (KNOWN_FILE_EXT_RE.test(clean) || KNOWN_DOT_OR_ROOT_FILES.has(base)) {
    return clean;
  }
  return null;
}

const PersistedActivityDisclosure = InlineActivityDisclosure;

const LocalMarkdownImage: React.FC<{
  src: string;
  alt?: string;
  projectId?: string;
  workspacePath?: string;
  onPreviewImage?: (image: {
    src: string;
    name: string;
    localPath?: string;
  }) => void;
}> = ({ src, alt, projectId, workspacePath, onPreviewImage }) => {
  const tr = useTr();
  const isDirectUrl = /^(data:|https?:)/i.test(src);
  const classified = useMemo(
    () => (isDirectUrl ? null : classifyLocalFilePath(src, workspacePath)),
    [isDirectUrl, src, workspacePath]
  );

  const localPreview = useQuery<{ dataUri: string | null; path: string }>({
    queryKey: [
      "md-local-img",
      classified?.scope ?? "",
      projectId ?? "",
      classified?.path ?? "",
    ],
    queryFn: async () => {
      if (!classified) return { dataUri: null, path: src };
      if (classified.scope === "workspace") {
        const res = await rpc<"projects.outputFile", WorkspaceOutputFile>(
          "projects.outputFile",
          { projectId: projectId!, relativePath: classified.path, preview: true }
        );
        const full = workspacePath
          ? `${workspacePath.replace(/[\\/]+$/, "")}/${classified.path}`
          : classified.path;
        return { dataUri: res.dataUri, path: full };
      }
      const res = await getBridge().readLocalOutputFile(classified.path, true);
      return { dataUri: res.dataUri, path: res.path };
    },
    enabled: Boolean(
      !isDirectUrl &&
        classified &&
        (classified.scope === "external" || projectId)
    ),
    retry: false,
    gcTime: 60_000,
  });

  const resolvedSrc = isDirectUrl ? src : localPreview.data?.dataUri;
  const displayName =
    alt ||
    classified?.path.split("/").at(-1) ||
    src.split(/[\\/]/).at(-1) ||
    tr("图片", "Image");
  const localPath = isDirectUrl
    ? undefined
    : localPreview.data?.path ?? classified?.path;

  if (!resolvedSrc) {
    if (localPreview.isPending) {
      return (
        <span className="inline-flex items-center px-3 py-2 my-1 rounded-[10px] bg-[#F8FAFC] border border-slate-900/[0.07] text-[12px] text-[#94A3B8]">
          {tr("正在加载图片…", "Loading image…")}
        </span>
      );
    }
    return null;
  }

  return (
    <button
      type="button"
      onClick={() =>
        onPreviewImage?.({
          src: resolvedSrc,
          name: displayName,
          localPath,
        })
      }
      title={tr(`点击查看大图 · ${displayName}`, `Click to view full size · ${displayName}`)}
      className="block my-2 rounded-[12px] overflow-hidden border border-slate-900/[0.08] bg-[#FAFBFD] shadow-[0_2px_10px_rgba(15,23,42,0.06)] cursor-zoom-in max-w-[360px]"
    >
      <img
        src={resolvedSrc}
        alt={displayName}
        className="block max-w-full max-h-[380px] w-auto h-auto object-contain"
      />
    </button>
  );
};

function safeMarkdownUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (/^(javascript|vbscript|data):/i.test(trimmed)) return "";
  if (
    /^(https?:|mailto:|tel:|file:)/i.test(trimmed) ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("#") ||
    !trimmed.includes(":")
  ) {
    return trimmed;
  }
  return "";
}

function stripInternalProtocolTags(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(
      /```(?:json|xml)?\s*<codeteams_(?:dispatch|plan|action|submit)>[\s\S]*?<\/codeteams_(?:dispatch|plan|action|submit)>\s*```/gi,
      ""
    )
    .replace(
      /<codeteams_(?:dispatch|plan|action|submit)>[\s\S]*?<\/codeteams_(?:dispatch|plan|action|submit)>/gi,
      ""
    )
    .replace(
      /```(?:json|xml)?\s*<codeteams_(?:dispatch|plan|action|submit)[\s\S]*$/gi,
      ""
    )
    .replace(/<codeteams_(?:dispatch|plan|action|submit)[\s\S]*$/gi, "")
    .replace(/<\/?codeteams_reply>/gi, "")
    .replace(
      /^[ \t]*Warning:\s*Codex is ignoring \d+ unrecognized configuration settings?\.[^\r\n]*(?:\r?\n[ \t]*(?:[-*]\s*)?(?:user|project|system|cli|workspace)\b[^\r\n]*is ignored\.?)*[ \t]*(?:\r?\n|$)/gim,
      ""
    )
    .replace(
      /^[ \t]*(?:>\s*)?(?:\*\*|__|`)?\s*VERDICT\s*[:：]\s*(?:PASS|REWORK|FAIL|APPROVED|REJECTED)\s*(?:\*\*|__|`)?[ \t]*$/gim,
      ""
    )
    .replace(/\n[ \t]*(?:>\s*)?(?:\*\*|__|`)?\s*VERDICT\s*[:：]?\s*[A-Z]*$/i, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const MarkdownTextBlock: React.FC<{
  text: string;
  streaming?: boolean;
  projectId?: string;
  workspacePath?: string;
  onOpenWorkspaceFile?: (relPath: string) => void;
  onOpenLocalLink?: (href: string) => void;
  onPreviewImage?: (image: {
    src: string;
    name: string;
    localPath?: string;
  }) => void;
}> = ({
  text,
  streaming = false,
  projectId,
  workspacePath,
  onOpenWorkspaceFile,
  onOpenLocalLink,
  onPreviewImage,
}) => {
  const tr = useTr();
  const cleanedText = stripInternalProtocolTags(text);
  if (!cleanedText) return null;
  return (
  <ReactMarkdown
    remarkPlugins={[remarkGfm]}
    urlTransform={safeMarkdownUrlTransform}
    components={{
      a({ href, children }) {
        const rawHref = href ?? "";
        const isWeb = /^https?:\/\//i.test(rawHref);
        const isMail = /^mailto:/i.test(rawHref);
        return (
          <a
            href={rawHref}
            onClick={(e) => {
              e.preventDefault();
              if (!rawHref) return;
              if (isWeb || isMail) {
                void getBridge().openExternalUrl(rawHref);
                return;
              }
              if (onOpenLocalLink) {
                onOpenLocalLink(rawHref);
                return;
              }
              void getBridge().openPathInExplorer(rawHref);
            }}
            title={rawHref}
            className="ct-chat-text-link"
          >
            {children}
          </a>
        );
      },
      img({ src, alt }) {
        if (!src) return null;
        return (
          <LocalMarkdownImage
            src={src}
            alt={alt}
            projectId={projectId}
            workspacePath={workspacePath}
            onPreviewImage={onPreviewImage}
          />
        );
      },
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
          return <ChatCodeBlock language={lang} code={rawCode} streaming={streaming} />;
        }
        return <ChatCodeBlock code={String(children ?? "").replace(/\n$/, "")} />;
      },
      code({ children, className }) {
        if (!className && onOpenWorkspaceFile) {
          const raw = String(children ?? "");
          const relPath = extractClickableWorkspacePath(raw);
          if (relPath) {
            return (
              <button
                type="button"
                onClick={() => onOpenWorkspaceFile(relPath)}
                title={tr(`在右侧工作区打开 ${relPath}`, `Open ${relPath} in workspace panel`)}
                className="ct-chat-text-link ct-chat-file-link"
              >
                {raw}
              </button>
            );
          }
        }
        return <code className={className}>{children}</code>;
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
    {cleanedText}
  </ReactMarkdown>
  );
};

/** Compact, refined 3-dot waiting indicator shown while waiting for Agent output */
const ThinkingDotsBlock: React.FC<{
  agentId: string;
  agentName: string;
}> = ({ agentId, agentName }) => {
  const tr = useTr();
  return (
  <div className="ct-thinking-wave py-3" role="status" aria-label={tr("等待 Agent 回复", "Waiting for agent reply")}>
    <div className="ct-chat-agent-heading">
      <span className="ct-chat-agent-avatar">
        <AgentLogo agentId={agentId} name={agentName} size={19} />
      </span>
      <span className="ct-chat-agent-name">
        {agentName}
      </span>
    </div>

    <div className="ct-chat-waiting-dots flex items-center text-[#64748B]">
      <span className="ct-dots-wave" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
    </div>
  </div>
  );
};

export const ChatRunPage: React.FC = () => {
  const { id: conversationId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const tr = useTr();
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
    localPath?: string;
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
  const [requestedDrawerTab, setDrawerTab] = useState<InspectorDrawerTab | null>(() => window.innerWidth >= 1100 ? "files" : null);
  const [compactWorkspace, setCompactWorkspace] = useState(true);
  const [selectedFlow, setSelectedFlow] = useState<{ conversationId: string; runId: string }>();
  const autoOpenedFlow = useRef<string | null>(null);
  const [turnReview, setTurnReview] = useState<TurnReview | null>(null);
  useEffect(() => { setTurnReview(null); }, [conversationId]);
  const [autoFollowFile, setAutoFollowFile] = useState<{
    path: string;
    seq: number;
  } | null>(null);
  const [autoFollowDiff, setAutoFollowDiff] = useState<{
    path: string;
    seq: number;
  } | null>(null);
  const [autoFollowHint, setAutoFollowHint] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const userDismissedDrawerRef = useRef(false);
  const lastFollowedSignalRef = useRef<string | null>(null);
  const prevBusyRef = useRef(false);
  const autoFollowSeqRef = useRef(0);

  const handleOpenWorkspaceFileFromChat = useCallback((relPath: string) => {
    setTurnReview(null);
    userDismissedDrawerRef.current = false;
    const seq = ++autoFollowSeqRef.current;
    setDrawerTab("files");
    setAutoFollowFile({ path: relPath, seq });
  }, []);
  const handleReviewTurn = useCallback((files: TurnFileChange[]) => {
    userDismissedDrawerRef.current = false;
    setTurnReview({ files, seq: ++autoFollowSeqRef.current });
    setDrawerTab("diff");
  }, []);
  const [confirmReviewed, setConfirmReviewed] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    kind: "error" | "timeout";
    message: string;
  } | null>(null);
  const [respondingPermIds, setRespondingPermIds] = useState<
    Record<string, boolean>
  >({});

  const syncedConvIdRef = useRef<string | null>(null);
  const lastSelectedSingleAgentId = useAtomValue(selectedAgentIdAtom);

  const { data: agents = [] } = useQuery<AgentWithStatus[]>({
    queryKey: ["agents"],
    queryFn: () => rpc("agents.list"),
    staleTime: 60_000,
  });

  const agentMap = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents]
  );

  const readyAgents = useMemo(
    () =>
      agents.filter(
        (a) =>
          (a.status.installState === "installed" ||
            a.status.installState === "via_npx") &&
          a.verification === "verified" &&
          a.status.authState !== "auth_required"
      ),
    [agents]
  );

  const [composerMode, setComposerMode] = useState<"single" | "workflow">("single");
  const [selectedSingleAgentId, setSelectedSingleAgentId] = useState<string | null>(
    null
  );
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const agentPickerRef = useRef<HTMLDivElement | null>(null);
  const [selectedTeamWorkflowId, setSelectedTeamWorkflowId] = useState<string | null>(
    null
  );
  const [pendingTeamPreview, setPendingTeamPreview] =
    useState<ExecutionPreview | null>(null);
  const [chatTextareaScrollTop, setChatTextareaScrollTop] = useState(0);
  const [queuedByConv, setQueuedByConv] = useState<
    Record<
      string,
      Array<{
        id: string;
        text: string;
        attachments: ChatAttachment[];
        mode: "single" | "workflow";
        workflowId: string | null;
        createdAt: number;
      }>
    >
  >({});
  const drainingQueueRef = useRef(false);
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null);
  const [editingQueuedText, setEditingQueuedText] = useState("");
  const [sendingQueuedId, setSendingQueuedId] = useState<string | null>(null);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const syncedModeConvRef = useRef<string | null>(null);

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

  // Load Team Collaboration v1.0 runs attached to this conversation
  const { data: teamRuns = [], refetch: refetchTeamRuns } = useQuery<
    TeamRunSnapshot[]
  >({
    queryKey: ["team-runs", conversationId],
    queryFn: () =>
      rpc("team.listRuns", {
        conversationId: conversationId!,
        limit: 10,
      }),
    enabled: Boolean(conversationId),
    refetchInterval: (query) => {
      const list = (query.state.data as TeamRunSnapshot[] | undefined) ?? [];
      const hasActive = list.some((r) =>
        [
          "planning",
          "running",
          "waiting_for_input",
          "pausing",
          "verifying",
        ].includes(r.state)
      );
      return hasActive ? 1500 : false;
    },
  });

  const teamRunsProgressKey = teamRuns
    .map((r) => `${r.id}:${r.state}:${r.milestones.succeeded}`)
    .join(",");
  const workspaceTeamRuns = teamRuns.filter(isWorkspaceTeamRun);
  const activeWorkspaceRun = workspaceTeamRuns.find(isLiveTeamFlow);
  const drawerTab = requestedDrawerTab === "team" && !workspaceTeamRuns.length ? "files" : requestedDrawerTab;
  const activeWorkspaceRunId =
    activeWorkspaceRun && activeWorkspaceRun.tasks.length > 0
      ? activeWorkspaceRun.id
      : undefined;
  const openTeamFlow = useCallback((runId: string) => {
    if (!conversationId) return;
    autoOpenedFlow.current = runId;
    setSelectedFlow({ conversationId, runId });
    setAutoFollowHint(null);
    setAutoFollowFile(null);
    setTurnReview(null);
    setDrawerTab("team");
  }, [conversationId]);
  useEffect(() => {
    if (activeWorkspaceRunId && autoOpenedFlow.current !== activeWorkspaceRunId) openTeamFlow(activeWorkspaceRunId);
  }, [activeWorkspaceRunId, openTeamFlow]);

  useEffect(() => {
    if (!teamRunsProgressKey || !conversationId) return;
    void queryClient.invalidateQueries({
      queryKey: ["conversation", conversationId],
    });
    if (projectId) {
      void queryClient.invalidateQueries({ queryKey: ["workspace", projectId] });
      void queryClient.invalidateQueries({
        queryKey: ["workspace-files", projectId],
      });
    }
  }, [teamRunsProgressKey, conversationId, projectId, queryClient]);

  const handleTeamRunControl = useCallback(
    async (
      runId: string,
      command: ControlActionKind,
      extra?: { note?: string; taskId?: string; targetAgentRef?: string }
    ) => {
      try {
        const res = await rpc<
          "team.control",
          { ok: boolean; run: TeamRunSnapshot; note: string }
        >("team.control", {
          runId,
          command,
          ...(extra?.note ? { note: extra.note } : {}),
          ...(extra?.taskId ? { taskId: extra.taskId } : {}),
          ...(extra?.targetAgentRef
            ? { targetAgentRef: extra.targetAgentRef }
            : {}),
        });
        await refetchTeamRuns();
        await queryClient.invalidateQueries({
          queryKey: ["conversation", conversationId],
        });
        if (res.note) {
          setActionNotice({ kind: "error", message: res.note });
        }
      } catch (err) {
        setActionNotice({
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [conversationId, queryClient, refetchTeamRuns]
  );

  const handleOpenLocalLinkFromChat = useCallback(
    async (rawHref: string) => {
      const classified = classifyLocalFilePath(rawHref, project?.canonicalPath);
      if (!classified) {
        void getBridge().openPathInExplorer(rawHref);
        return;
      }

      handleOpenWorkspaceFileFromChat(classified.path);
    },
    [project?.canonicalPath, projectId, handleOpenWorkspaceFileFromChat]
  );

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
  const isTeamRunActive = teamRuns.some((r) =>
    ["planning", "running", "waiting_for_input", "pausing", "verifying"].includes(
      r.state
    )
  );
  const pendingTurn = conversationId
    ? pendingChatTurns[conversationId]
    : undefined;
  const isBusy =
    isRunActive ||
    isSingleActive ||
    isTeamRunActive ||
    sending ||
    Boolean(pendingTurn);
  const queuedMessages = conversationId
    ? (queuedByConv[conversationId] ?? [])
    : [];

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
    userDismissedDrawerRef.current = false;
    lastFollowedSignalRef.current = null;
    setAutoFollowHint(null);
    setApprovalPickerOpen(false);
    setModelPickerOpen(false);
    setHoveredModel(null);
    setLightboxImage(null);
  }, [conversationId]);

  // Reset manual-dismiss guard whenever a new live turn/run starts, and gently fade out the hint when idle
  useEffect(() => {
    if (isBusy && !prevBusyRef.current) {
      userDismissedDrawerRef.current = false;
      lastFollowedSignalRef.current = null;
    }
    prevBusyRef.current = isBusy;
    if (!isBusy && autoFollowHint) {
      const timer = window.setTimeout(() => setAutoFollowHint(null), 2600);
      return () => window.clearTimeout(timer);
    }
  }, [isBusy, autoFollowHint]);

  // Live Auto-Follow Workspace Drawer:
  // - Reading a workspace file smoothly fades open the "文件" preview
  // - Editing / creating / deleting a file smoothly transitions to the "变更" Git Diff view
  useEffect(() => {
    if (!isBusy || !projectId || userDismissedDrawerRef.current) return;

    const toRelPath = (raw: string | undefined | null): string | null => {
      if (!raw) return null;
      const cleaned = raw.trim().replace(/^["'`]|["'`]$/g, "").replace(/\\/g, "/");
      if (!cleaned || cleaned.endsWith("/")) return null;
      const root = wsStatus?.canonicalPath?.replace(/\\/g, "/").replace(/\/+$/, "");
      if (root) {
        const lowerClean = cleaned.toLowerCase();
        const lowerRoot = root.toLowerCase();
        if (lowerClean.startsWith(`${lowerRoot}/`)) {
          const rel = cleaned.slice(root.length + 1);
          return rel && !rel.startsWith("..") ? rel : null;
        }
      }
      // Reject absolute paths outside the project workspace
      if (cleaned.startsWith("/") || /^[A-Za-z]:\//.test(cleaned)) return null;
      const rel = cleaned.replace(/^\.\//, "");
      if (!rel || rel.startsWith("..")) return null;
      return rel;
    };

    const extractPathFromTitle = (title: string): string | null => {
      const m = title.match(
        /(?:[A-Za-z]:[/\\][^\s"'`<>|]+|(?:^|[\s"'`(])([A-Za-z0-9._-]+(?:[/\\][A-Za-z0-9._-]+)+))/
      );
      if (!m) return null;
      return toRelPath(m[1] || m[0]);
    };

    const classifyTool = (
      tool: TurnToolSegment
    ): { mode: "read" | "change"; relPath: string | null } | null => {
      const kind = (tool.kind ?? "").toLowerCase();
      const title = tool.title ?? "";
      const diffPath = toRelPath(tool.diffs?.[0]?.path);
      const locPath = toRelPath(tool.locations?.[0]?.path);
      const titlePath = extractPathFromTitle(title);
      const relPath = diffPath ?? locPath ?? titlePath;

      const isChange =
        kind === "edit" ||
        kind === "write" ||
        kind === "delete" ||
        kind === "move" ||
        (tool.diffs && tool.diffs.length > 0) ||
        /^(edit|write|create|delete|remove|modify|update|patch|replace|apply_patch|save)\b/i.test(
          title.trim()
        ) ||
        /(修改|编辑|写入|新建|创建|删除)/.test(title);

      if (isChange) {
        return { mode: "change", relPath };
      }

      const isRead =
        kind === "read" ||
        /^(read|view|open|cat)\b/i.test(title.trim()) ||
        /(读取|查看文件|阅读)/.test(title);

      if (isRead && relPath) {
        return { mode: "read", relPath };
      }
      return null;
    };

    // Inspect the latest tool segment across active live streams for this conversation
    let latestTool: TurnToolSegment | null = null;
    for (let sIdx = activeStreamsForConv.length - 1; sIdx >= 0 && !latestTool; sIdx--) {
      const segs = activeStreamsForConv[sIdx]!.segments;
      for (let i = segs.length - 1; i >= 0; i--) {
        const seg = segs[i]!;
        if (seg.type === "tool") {
          const action = classifyTool(seg);
          if (action) {
            latestTool = seg;
            break;
          }
        }
      }
    }
    if (!latestTool) return;

    const action = classifyTool(latestTool);
    if (!action) return;

    const statusKey = latestTool.status === "completed" ? "done" : "run";
    const signalKey = `${latestTool.toolCallId}:${action.mode}:${action.relPath ?? ""}:${statusKey}`;
    if (lastFollowedSignalRef.current === signalKey) return;
    lastFollowedSignalRef.current = signalKey;

    const seq = ++autoFollowSeqRef.current;
    const shortName = action.relPath
      ? action.relPath.split("/").at(-1) ?? action.relPath
      : null;

    if (requestedDrawerTab === "team") return;
    if (action.mode === "read" && action.relPath) {
      setDrawerTab("files");
      setAutoFollowFile({ path: action.relPath, seq });
      setAutoFollowHint(
        shortName
          ? tr(`正在阅读 ${shortName}`, `Reading ${shortName}`)
          : tr("正在阅读文件", "Reading file")
      );
    } else if (action.mode === "change") {
      setDrawerTab("diff");
      setAutoFollowDiff({ path: action.relPath ?? "", seq });
      setAutoFollowHint(
        shortName
          ? statusKey === "done"
            ? tr(`已更新 ${shortName}`, `Updated ${shortName}`)
            : tr(`正在修改 ${shortName}`, `Editing ${shortName}`)
          : tr("工作区文件已变更", "Workspace files changed")
      );
      void queryClient.invalidateQueries({ queryKey: ["workspace", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["workspace-diff", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["workspace-tree", projectId] });
    }
  }, [isBusy, projectId, activeStreamsForConv, wsStatus?.canonicalPath, queryClient]);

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

  // Reset per-conversation agent override when navigating to another conversation
  useEffect(() => {
    setSelectedSingleAgentId(null);
    setAgentPickerOpen(false);
  }, [conversationId]);

  // Dismiss approval/model/agent popovers on outside click or Escape
  useEffect(() => {
    if (!modelPickerOpen && !approvalPickerOpen && !agentPickerOpen) return;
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
      if (
        agentPickerOpen &&
        !(target && agentPickerRef.current?.contains(target))
      ) {
        setAgentPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelPickerOpen(false);
        setApprovalPickerOpen(false);
        setAgentPickerOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [modelPickerOpen, approvalPickerOpen, agentPickerOpen]);

  // Proactively warm up the ACP session on conversation open or agent switch so Model / Reasoning Effort
  // and Approval modes stay synced, while localStorage + SQLite persisted defaults paint on Frame 1.
  const preparedConvIdRef = useRef<string | null>(null);
  const convIdForPrepare = detail?.conversation.id ?? null;
  const convModeForPrepare = composerMode;
  const convAgentIdForCache =
    selectedSingleAgentId ??
    detail?.conversation.agentId ??
    lastSelectedSingleAgentId ??
    readyAgents[0]?.id ??
    null;
  const liveSessionStateForCache = detail?.sessionState ?? null;

  useEffect(() => {
    if (
      convModeForPrepare === "single" &&
      convAgentIdForCache &&
      liveSessionStateForCache &&
      preparedConvIdRef.current === `${convIdForPrepare}:${convAgentIdForCache}` &&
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
    const prepareKey = convIdForPrepare
      ? `${convIdForPrepare}:${convAgentIdForCache ?? ""}`
      : null;
    if (
      !convIdForPrepare ||
      !prepareKey ||
      convModeForPrepare !== "single" ||
      isBusy ||
      preparedConvIdRef.current === prepareKey
    ) {
      return;
    }
    preparedConvIdRef.current = prepareKey;
    let active = true;
    setPreparingSession(true);
    void rpc<
      "conversations.prepareSession",
      { ok: boolean; sessionState: ConversationSessionState | null; error?: string }
    >("conversations.prepareSession", { conversationId: convIdForPrepare, ...(convAgentIdForCache ? { agentId: convAgentIdForCache } : {}) })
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
    convAgentIdForCache,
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
      !(detail?.sessionState?.configOptions?.length && detail?.sessionState?.availableCommands?.length),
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

  useEffect(() => {
    const conv = detail?.conversation;
    if (!conv || syncedModeConvRef.current === conv.id) return;
    syncedModeConvRef.current = conv.id;
    setComposerMode(conv.mode === "workflow" ? "workflow" : "single");
    setSelectedTeamWorkflowId(conv.workflowId ?? null);
    setPendingTeamPreview(null);
  }, [detail?.conversation]);

  const chatMatchedMentions = useMemo(
    () =>
      composerMode === "workflow"
        ? extractMatchedMentions(followUp, readyAgents, workflows)
        : [],
    [composerMode, followUp, readyAgents, workflows]
  );

  const chatHighlightTokens = useMemo(
    () => new Set(chatMatchedMentions.map((m) => m.rawToken.toLowerCase())),
    [chatMatchedMentions]
  );

  const chatMentionHover = useMentionBackdropHover(chatHighlightTokens.size > 0);

  const composerAutocomplete = useComposerAutocomplete({
    text: followUp,
    setText: setFollowUp,
    textareaRef,
    projectId: detail?.conversation.projectId ?? null,
    commands: availableSlashCommands,
    loadingCommands:
      (preparingSession || loadingChatAgentDefaults) &&
      availableSlashCommands.length === 0,
    enableSlash: composerMode === "single" && convModeForPrepare === "single",
    enableMention: true,
    teamMode: composerMode === "workflow",
    readyAgents,
    workflows,
    onSelectWorkflow: (wf) => {
      setSelectedTeamWorkflowId(wf.id);
    },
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

  // Auto-drain waiting message queue once current turn / run finishes
  const handleSendFollowUpRef = useRef<
    | ((opts?: {
        confirmedPreview?: ExecutionPreview;
        queuedItem?: {
          text: string;
          attachments: ChatAttachment[];
          mode: "single" | "workflow";
          workflowId: string | null;
        };
      }) => Promise<void>)
    | null
  >(null);

  useEffect(() => {
    setEditingQueuedId(null);
    setEditingQueuedText("");
    setQueueCollapsed(false);
  }, [conversationId]);

  useEffect(() => {
    if (
      !conversationId ||
      isBusy ||
      isLoading ||
      !detail ||
      queuedMessages.length === 0 ||
      editingQueuedId !== null ||
      drainingQueueRef.current
    ) {
      return;
    }
    const waitingPerm = Boolean(
      detail.pendingPermissions?.length ||
        activeChatTurn?.state === "waiting_permission" ||
        run?.state === "waiting_permission"
    );
    if (waitingPerm) return;

    const nextItem = queuedMessages[0];
    if (!nextItem) return;
    drainingQueueRef.current = true;
    setQueuedByConv((prev) => {
      const cur = prev[conversationId] ?? [];
      const rest = cur.filter((item) => item.id !== nextItem.id);
      if (rest.length === 0) {
        const copy = { ...prev };
        delete copy[conversationId];
        return copy;
      }
      return { ...prev, [conversationId]: rest };
    });

    void handleSendFollowUpRef.current?.({
      queuedItem: {
        text: nextItem.text,
        attachments: nextItem.attachments,
        mode: nextItem.mode,
        workflowId: nextItem.workflowId,
      },
    }).finally(() => {
      drainingQueueRef.current = false;
    });
  }, [
    conversationId,
    isBusy,
    isLoading,
    detail,
    queuedMessages,
    editingQueuedId,
    activeChatTurn?.state,
    run?.state,
  ]);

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
        <span className="text-[14px]">{tr("加载对话记录...", "Loading conversation...")}</span>
      </div>
    );
  }

  const { conversation, messages } = detail;
  const latestReplyForSpeed = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.role !== "assistant" || m.kind === "error") continue;
      let promptText = "";
      for (let j = i - 1; j >= 0; j--) {
        if (messages[j]?.role === "user") {
          promptText = messages[j]!.content;
          break;
        }
      }
      return { messageId: m.id, metadata: m.metadata, promptText, responseText: m.content };
    }
    return null;
  })();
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
    selectedSingleAgentId ??
    conversation.agentId ??
    lastSelectedSingleAgentId ??
    readyAgents[0]?.id ??
    detail.runs[0]?.workflowSnapshot.steps.at(-1)?.agentId ??
    "codex";
  const activeAgent = agentMap.get(lockedAgentId) ?? null;
  const activeWorkflow =
    workflows.find((w) => w.id === conversation.workflowId) ?? null;
  const effectiveTeamDef =
    activeWorkflow?.definition ?? run?.workflowSnapshot ?? null;
  const lockedTeamAgentIds = effectiveTeamDef
    ? getTeamAgentIds(effectiveTeamDef)
    : [];
  const lockedTeamName =
    activeWorkflow?.name ?? run?.workflowSnapshot.name ?? tr("团队", "Team");

  const latestNodeByStep = new Map<string, NodeRun>();
  for (const nr of runDetail?.nodeRuns ?? []) {
    const prev = latestNodeByStep.get(nr.stepId);
    if (!prev || nr.attempt > prev.attempt) {
      latestNodeByStep.set(nr.stepId, nr);
    }
  }

  const activeWorkflowStep = (() => {
    if (!run || !isRunActive) return null;
    const runningNode = (runDetail?.nodeRuns ?? []).find(
      (nr) => nr.state === "running" || nr.state === "waiting_permission"
    );
    if (runningNode) {
      const matchedStep =
        run.workflowSnapshot.steps.find((s) => s.id === runningNode.stepId) ?? {
          id: runningNode.stepId,
          agentId: runningNode.agentId,
        };
      return {
        step: matchedStep,
        nodeRun: runningNode,
        stepNum: runningNode.ordinal + 1,
      };
    }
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

  const hasAnySegmentedContent =
    messages.some((m) => {
      const segs = (m.metadata as { segments?: unknown } | null)?.segments;
      return Array.isArray(segs) && segs.length > 0;
    }) || activeStreamsForConv.some((s) => s.segments.length > 0);

  // Show the compact 3-dot waiting indicator whenever busy and no live stream segment has started yet
  const thinkingInfo = (() => {
    if (activeStreamsForConv.length > 0) return null;
    if (isTeamRunActive) {
      const activeTr = teamRuns.find((r) =>
        ["planning", "running", "verifying"].includes(r.state)
      );
      if (activeTr) {
        // Avoid flashing a ghost thinking bubble during the brief window after a task's
        // persisted assistant reply has already arrived in `messages` before `team-runs` refetches.
        const hasPersistedDirectReply = messages.some((m) => {
          if (m.role !== "assistant") return false;
          const meta = m.metadata as {
            teamRunId?: string;
            leaderDirectReply?: boolean;
          } | null;
          return meta?.teamRunId === activeTr.id && meta?.leaderDirectReply === true;
        });
        if (hasPersistedDirectReply) {
          return null;
        }
        const persistedTaskIds = new Set(
          messages
            .filter(
              (m) =>
                m.role === "assistant" &&
                (m.metadata as { teamRunId?: string } | null)?.teamRunId === activeTr.id
            )
            .map(
              (m) =>
                (m.metadata as { teamTaskId?: string } | null)?.teamTaskId
            )
            .filter((id): id is string => Boolean(id))
        );
        const runningTask = activeTr.tasks.find(
          (t) =>
            (t.state === "running" ||
              t.state === "ready" ||
              t.state === "pending") &&
            !persistedTaskIds.has(t.id)
        );
        if (activeTr.tasks.length > 0 && !runningTask) {
          return null;
        }
        const member =
          activeTr.teamSnapshot.members.find(
            (m) =>
              m.id ===
              (runningTask?.assignment.memberId ??
                activeTr.teamSnapshot.leaderMemberId)
          ) ?? activeTr.teamSnapshot.members[0];
        const targetId = member?.agentRef ?? readyAgents[0]?.id ?? "codex";
        const a = agentMap.get(targetId);
        return {
          agentId: targetId,
          agentName: a?.name ?? member?.name ?? targetId,
          stepNum: undefined,
        };
      }
      return null;
    }
    if (activeWorkflowStep) {
      const a = agentMap.get(activeWorkflowStep.step.agentId);
      return {
        agentId: activeWorkflowStep.step.agentId,
        agentName: a?.name ?? activeWorkflowStep.step.agentId,
        stepNum: activeWorkflowStep.stepNum,
      };
    }
    if (activeChatTurn) {
      const a = agentMap.get(activeChatTurn.agentId);
      return {
        agentId: activeChatTurn.agentId,
        agentName: a?.name ?? activeChatTurn.agentId,
        stepNum: undefined,
      };
    }
    if (pendingTurn || sending) {
      const targetId = pendingTurn?.agentId ?? activeAgent?.id ?? "codex";
      const a = agentMap.get(targetId);
      return {
        agentId: targetId,
        agentName: a?.name ?? targetId,
        stepNum: undefined,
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
        message: tr(
          "与本地 Core 通信等待超时，后台任务可能仍在运行或等待你的授权批准，请先刷新查看状态，勿重复发送。",
          "Timed out waiting for local Core. The background task may still be running or awaiting your approval. Refresh to check status instead of resending."
        ),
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
      setActionNotice({
        kind: "error",
        message: tr(
          "单次最多附加 6 个文件或图片。",
          "You can attach up to 6 files or images at once."
        ),
      });
      return;
    }
    const next: ChatAttachment[] = [];
    for (const file of incoming.slice(0, remainingSlots)) {
      if (file.size > 8 * 1024 * 1024) {
        setActionNotice({
          kind: "error",
          message: tr(
            `文件「${file.name}」超过 8MB 限制，已跳过。`,
            `File "${file.name}" exceeds the 8MB limit and was skipped.`
          ),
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

  const removeQueuedItem = (itemId: string) => {
    if (!conversationId) return;
    setQueuedByConv((prev) => {
      const rest = (prev[conversationId] ?? []).filter(
        (item) => item.id !== itemId
      );
      if (rest.length === 0) {
        const copy = { ...prev };
        delete copy[conversationId];
        return copy;
      }
      return { ...prev, [conversationId]: rest };
    });
    if (editingQueuedId === itemId) {
      setEditingQueuedId(null);
      setEditingQueuedText("");
    }
  };

  const startEditQueuedItem = (qItem: { id: string; text: string }) => {
    setEditingQueuedId(qItem.id);
    setEditingQueuedText(qItem.text);
  };

  const cancelEditQueuedItem = () => {
    setEditingQueuedId(null);
    setEditingQueuedText("");
  };

  const saveEditQueuedItem = (qItem: {
    id: string;
    attachments: ChatAttachment[];
  }) => {
    if (!conversationId) return;
    const nextText = editingQueuedText.trim();
    if (!nextText && qItem.attachments.length === 0) {
      removeQueuedItem(qItem.id);
      return;
    }
    setQueuedByConv((prev) => {
      const list = prev[conversationId] ?? [];
      return {
        ...prev,
        [conversationId]: list.map((item) =>
          item.id === qItem.id ? { ...item, text: nextText } : item
        ),
      };
    });
    setEditingQueuedId(null);
    setEditingQueuedText("");
  };

  const handleSendQueuedNow = async (qItem: {
    id: string;
    text: string;
    attachments: ChatAttachment[];
    mode: "single" | "workflow";
    workflowId: string | null;
  }) => {
    if (!conversationId || sendingQueuedId) return;
    const effectiveText =
      editingQueuedId === qItem.id
        ? editingQueuedText.trim() || qItem.text
        : qItem.text;
    if (!effectiveText.trim() && qItem.attachments.length === 0) {
      removeQueuedItem(qItem.id);
      return;
    }

    drainingQueueRef.current = true;
    setSendingQueuedId(qItem.id);
    removeQueuedItem(qItem.id);

    try {
      if (isBusy) {
        const activeTeamRuns = teamRuns.filter((r) =>
          [
            "planning",
            "preview_pending",
            "running",
            "verifying",
            "blocked",
          ].includes(r.state)
        );
        if (activeTeamRuns.length > 0) {
          await Promise.allSettled(
            activeTeamRuns.map((tr) =>
              rpc("team.control", { runId: tr.id, command: "cancel" })
            )
          );
          await refetchTeamRuns();
        }
        if (run && isRunActive) {
          await rpc("runs.cancel", { runId: run.id }).catch(() => {});
        } else {
          await rpc("conversations.cancel", {
            conversationId: conversation.id,
          }).catch(() => {});
        }
        setPendingChatTurns((prev) => {
          if (!(conversation.id in prev)) return prev;
          const copy = { ...prev };
          delete copy[conversation.id];
          return copy;
        });

        for (let attempt = 0; attempt < 24; attempt += 1) {
          try {
            const latest = await rpc<"conversations.get", ConversationDetail>(
              "conversations.get",
              { conversationId: conversation.id }
            );
            if (!latest.activeTurn) break;
          } catch {
            break;
          }
          await new Promise((r) => setTimeout(r, 120));
        }
      }

      await handleSendFollowUpRef.current?.({
        queuedItem: {
          text: effectiveText,
          attachments: qItem.attachments,
          mode: qItem.mode,
          workflowId: qItem.workflowId,
        },
      });
    } finally {
      setSendingQueuedId(null);
      drainingQueueRef.current = false;
    }
  };

  const handleSendFollowUp = async (opts?: {
    confirmedPreview?: ExecutionPreview;
    queuedItem?: {
      text: string;
      attachments: ChatAttachment[];
      mode: "single" | "workflow";
      workflowId: string | null;
    };
  }) => {
    const confirmedPreview = opts?.confirmedPreview;
    const queuedItem = opts?.queuedItem;
    const trimmed = (queuedItem ? queuedItem.text : followUp).trim();
    const pendingAttachments = queuedItem ? queuedItem.attachments : [...attachments];
    const effectiveMode = queuedItem ? queuedItem.mode : composerMode;
    const mentionedWorkflowId =
      effectiveMode === "workflow"
        ? extractMatchedMentions(trimmed, readyAgents, workflows).find(
            (m) => m.kind === "workflow"
          )?.workflowId ?? null
        : null;
    const effectiveWorkflowId = queuedItem
      ? queuedItem.workflowId
      : mentionedWorkflowId;

    if (!trimmed && pendingAttachments.length === 0) return;

    // While an agent turn / team run is active:
    // - Immediate Team control commands (暂停/取消/接管) execute immediately
    // - All other messages enter the centered waiting queue and auto-send once current task finishes
    if (!queuedItem && isBusy) {
      if (effectiveMode === "workflow" && trimmed && projectId && conversationId) {
        try {
          const ctrlDecision = await rpc<"team.route", RouteDecision>(
            "team.route",
            {
              projectId,
              conversationId,
              input: trimmed,
              teamMode: true,
            }
          );
          if (
            ctrlDecision.mode === "control_existing" &&
            ctrlDecision.intent.relatedRunId &&
            ctrlDecision.intent.controlAction
          ) {
            setFollowUp("");
            setPendingTeamPreview(null);
            await handleTeamRunControl(
              ctrlDecision.intent.relatedRunId,
              ctrlDecision.intent.controlAction,
              {
                note: trimmed,
                targetAgentRef: ctrlDecision.intent.controlTargetAgentRef,
              }
            );
            return;
          }
        } catch {
          // Fall through to queueing
        }
      }

      if (conversationId) {
        const queuedEntry = {
          id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: trimmed,
          attachments: pendingAttachments,
          mode: effectiveMode,
          workflowId: effectiveWorkflowId,
          createdAt: Date.now(),
        };
        setQueuedByConv((prev) => ({
          ...prev,
          [conversationId]: [...(prev[conversationId] ?? []), queuedEntry],
        }));
        setQueueCollapsed(false);
        setFollowUp("");
        setAttachments([]);
        setPendingTeamPreview(null);
      }
      return;
    }

    // Team Mode: unified TeamKernel collaboration & control channel (available in ANY conversation!)
    // Single Agent Mode stays 100% pure single-agent conversation without team routing.
    if (effectiveMode === "workflow") {
      if (!trimmed || !projectId || !conversationId) {
        setActionNotice({
          kind: "error",
          message: tr(
            "请输入团队协作需求，或输入 @ 选择工作流 / 已就绪智能体。",
            "Enter your team task, or type @ to select a team or ready agent."
          ),
        });
        return;
      }
      const chosenWorkflowId =
        effectiveWorkflowId ??
        conversation.workflowId ??
        undefined;
      setActionNotice(null);
      let optimisticTeamMsgId: string | null = null;
      try {
        const decision = await rpc<"team.route", RouteDecision>("team.route", {
          projectId,
          conversationId,
          input: trimmed,
          teamMode: true,
          ...(chosenWorkflowId ? { workflowId: chosenWorkflowId } : {}),
        });
        if (decision.mode === "blocked") {
          setActionNotice({ kind: "error", message: decision.reason });
          return;
        }
        if (
          decision.mode === "control_existing" &&
          decision.intent.relatedRunId &&
          decision.intent.controlAction
        ) {
          if (!queuedItem) setFollowUp("");
          setPendingTeamPreview(null);
          await handleTeamRunControl(
            decision.intent.relatedRunId,
            decision.intent.controlAction,
            {
              note: trimmed,
              targetAgentRef: decision.intent.controlTargetAgentRef,
            }
          );
          return;
        }
        if (decision.mode !== "team_runtime" && !chosenWorkflowId) {
          setActionNotice({
            kind: "error",
            message: tr(
              "团队模式下请先输入 @ 选择工作流或已就绪智能体。",
              "In Team mode, type @ to select a team or ready agent first."
            ),
          });
          return;
        }
        const previewToUse = confirmedPreview ?? decision.preview;
        if (!confirmedPreview && !queuedItem && previewToUse?.requiresConfirmation) {
          setPendingTeamPreview(previewToUse);
          return;
        }

        // Paint the user's message & thinking state IMMEDIATELY at 0ms (never wait for team.start!)
        setPendingTeamPreview(null);
        setSending(true);
        if (!queuedItem) {
          setFollowUp("");
          setAttachments([]);
          setSelectedTeamWorkflowId(null);
        }
        const startedAtMs = Date.now();
        const startedAtIso = new Date(startedAtMs).toISOString();
        optimisticTeamMsgId = `optimistic-user-${conversation.id}-${startedAtMs}`;
        const optimisticUserMsg: Message = {
          id: optimisticTeamMsgId,
          conversationId: conversation.id,
          sessionId: null,
          nodeRunId: null,
          agentId: null,
          role: "user",
          seq: (messages.at(-1)?.seq ?? 0) + 1,
          kind: "text",
          content: trimmed,
          metadata: null,
          createdAt: startedAtIso,
        };
        queryClient.setQueryData<ConversationDetail | undefined>(
          ["conversation", conversation.id],
          (prev) =>
            prev
              ? { ...prev, messages: [...prev.messages, optimisticUserMsg] }
              : prev
        );
        isNearBottomRef.current = true;
        window.requestAnimationFrame(() => {
          const el = scrollContainerRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        });

        const startedSnap = await rpc<"team.start", TeamRunSnapshot>(
          "team.start",
          {
            projectId,
            conversationId,
            input: trimmed,
            teamMode: true,
            ...(chosenWorkflowId ? { workflowId: chosenWorkflowId } : {}),
            ...(previewToUse ? { preview: previewToUse } : {}),
            permissionMode,
            idempotencyKey: `team-followup-${conversationId}-${startedAtMs}`,
          }
        );
        queryClient.setQueryData<TeamRunSnapshot[]>(
          ["team-runs", conversationId],
          (prev = []) =>
            prev.some((r) => r.id === startedSnap.id)
              ? prev.map((r) => (r.id === startedSnap.id ? startedSnap : r))
              : [startedSnap, ...prev]
        );
        void queryClient.invalidateQueries({
          queryKey: ["conversation", conversationId],
        });
        return;
      } catch (err) {
        if (optimisticTeamMsgId) {
          const dropId = optimisticTeamMsgId;
          queryClient.setQueryData<ConversationDetail | undefined>(
            ["conversation", conversation.id],
            (prev) =>
              prev
                ? {
                    ...prev,
                    messages: prev.messages.filter((m) => m.id !== dropId),
                  }
                : prev
          );
          if (!queuedItem) {
            setFollowUp(trimmed);
          }
        }
        reportActionError(err);
        return;
      } finally {
        setSending(false);
      }
    }

    // Pure Single Agent Mode: always talks directly to the single Agent
    setPendingTeamPreview(null);
    const singleAgentTarget = lockedAgentId || readyAgents[0]?.id;
    if (!singleAgentTarget) {
      setActionNotice({ kind: "error", message: t("home.needTargetWarning") });
      return;
    }

    setActionNotice(null);
    setSending(true);
    if (!queuedItem) {
      setFollowUp("");
      setAttachments([]);
    }

    const displayPrompt =
      trimmed ||
      pendingAttachments
        .map((a) => tr(`[附件: ${a.name}]`, `[Attachment: ${a.name}]`))
        .join(" ");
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
          singleAgentTarget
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

    if (singleAgentTarget) {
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
        mode: "single",
        permissionMode,
        async: true,
        agentId: singleAgentTarget,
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
  handleSendFollowUpRef.current = handleSendFollowUp;

  return (
    <div className="ct-chat h-full flex flex-col bg-white overflow-hidden" data-wide-workspace={!compactWorkspace || undefined}>
      <ChatWorkspaceHeader conversation={conversation} drawerTab={drawerTab} hasProject={Boolean(projectId)}
        busy={isBusy}
        onToggleWorkspace={() => { userDismissedDrawerRef.current = Boolean(drawerTab); setDrawerTab(drawerTab ? null : "files"); }} />

      {/* Edge-to-Edge Conversation Area + Seamless Right Workspace Panel */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div className="ct-chat-main flex-1 flex flex-col min-w-0 min-h-0 pb-3">
          <div className="flex-1 flex flex-col min-h-0 w-full">
            {/* Full-Width Card-less Editorial Messages Stream (scrollbar at far right edge) */}
            <div className="ct-chat-transcript relative flex-1 min-h-0">
            <div
              ref={scrollContainerRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
                isNearBottomRef.current = dist < 96;
                const shouldShow = dist > 160;
                setShowScrollToBottom((prev) =>
                  prev === shouldShow ? prev : shouldShow
                );
              }}
              className="ct-chat-scrollport h-full overflow-y-auto px-8"
            >
              <div data-chat-transcript-content className="space-y-2">
              {/* Only show compact active Team progress card while a Team Run is live; completed runs speak through natural conversation */}
              {teamRuns
                .filter((tr) =>
                  [
                    "planning",
                    "running",
                    "waiting_for_input",
                    "pausing",
                    "verifying",
                  ].includes(tr.state)
                )
                .map((trItem) => isWorkspaceTeamRun(trItem) ? (
                  <button key={trItem.id} type="button" onClick={() => openTeamFlow(trItem.id)} className="ct-team-chat-link">
                    <WorkspaceIcon kind="team" size={16} /> {tr("查看协作进度", "View team progress")}
                  </button>
                ) : trItem.intent.strategy !== "direct" && trItem.intent.kind !== "ask" ? (
                  <TeamRunCard
                    key={trItem.id}
                    run={trItem}
                    onControl={handleTeamRunControl}
                  />
                ) : null)}

              {/* Paused / Failed Resume Bar */}
              {run && (run.state === "paused" || run.state === "failed") && (
                <div className="mb-4 rounded-[14px] border border-slate-900/[0.08] bg-[#F8FAFC] px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 text-[13.5px] text-[#374151]">
                    <StatusBadge state={run.state} compact dot />
                    <span>
                      {run.state === "paused"
                        ? tr(
                            "团队执行已暂停，可从当前成员继续执行",
                            "Team run is paused. You can resume from the current member."
                          )
                        : tr(
                            "上次运行未能完成，可重试恢复执行",
                            "The previous run did not complete. Retry to resume."
                          )}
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
                          {tr("已提交检查点：已完成", "Checkpoint committed: completed")}{" "}
                          {runDetail.checkpoint.lastCompletedOrdinal + 1} /{" "}
                          {run.workflowSnapshot.steps.length}{" "}
                          {tr("个节点", "nodes")}
                          {runDetail.checkpoint.recoveryMode ===
                          "session_resumed"
                            ? tr(" · 原生会话已恢复", " · Native session resumed")
                            : runDetail.checkpoint.recoveryMode ===
                                "context_rebuilt"
                              ? tr(" · 已重建上下文", " · Context rebuilt")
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
                      {tr("查看工作区变更", "View workspace changes")}
                    </button>
                  </div>
                </div>
              )}

              {/* Empty Conversation State */}
              {messages.length === 0 && teamRuns.length === 0 && !isBusy && (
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
                      /^(\[(?:附件|Attachment):\s*[^\]]+\]\s*)+$/.test(msg.content.trim()));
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
                                    title={tr(
                                      `点击查看大图 · ${att.name}`,
                                      `Click to view full size · ${att.name}`
                                    )}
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
                                        {tr("图片", "Image")} · {formatFileSize(att.size)}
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
                            <div className="ct-chat-user-message text-[#141518] whitespace-pre-wrap">
                              <HighlightedMentionText
                                text={visibleUserText}
                                agents={agents}
                                workflows={workflows}
                              />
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
                  const sysMeta = msg.metadata as {
                    errorCode?: string;
                    teamDelivery?: boolean;
                  } | null;
                  if (
                    sysMeta?.teamDelivery ||
                    msg.kind === "final_summary" ||
                    sysMeta?.errorCode === "CANCELLED" ||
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
                        className={`ct-chat-assistant ${
                          isEndOfErrTurn
                            ? "border-b border-slate-900/[0.08] mb-2"
                            : ""
                        }`}
                      >
                        <div className="ct-chat-agent-heading">
                          {errAgentId && (
                            <span className="ct-chat-agent-avatar">
                              <AgentLogo
                                agentId={errAgentId}
                                name={errAgent?.name}
                                size={19}
                              />
                            </span>
                          )}
                          <span className="ct-chat-agent-name">
                            {errAgent?.name ?? errAgentId ?? "Agent"}
                          </span>
                        </div>

                        <div className="ct-chat-response-content space-y-2">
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
                                <span>
                                  {tr(
                                    "前往 Agents 页面检查登录与鉴权 →",
                                    "Go to Agents page to check sign-in & auth →"
                                  )}
                                </span>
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

                const groupedPersistedBlocks = persistedSegments ? groupTurnSegments(persistedSegments) : null;
                const lastBlock = groupedPersistedBlocks?.at(-1);
                const precedingBlocks = groupedPersistedBlocks?.slice(0, -1) ?? [];
                const completionReport = groupedPersistedBlocks
                  ? lastBlock?.kind === "text"
                    ? splitCompletionReport(
                        stripInternalProtocolTags(lastBlock.text),
                        precedingBlocks.reduce((length, block) => length + (block.kind === "text" ? block.text.length : 0), 0)
                      )
                    : null
                  : splitCompletionReport(stripInternalProtocolTags(msg.content));
                const renderText = (text: string) => (
                  <MarkdownTextBlock
                    text={text}
                    projectId={projectId}
                    workspacePath={project?.canonicalPath}
                    onOpenWorkspaceFile={projectId ? handleOpenWorkspaceFileFromChat : undefined}
                    onOpenLocalLink={handleOpenLocalLinkFromChat}
                    onPreviewImage={setLightboxImage}
                  />
                );
                const renderPersistedBlock = (block: NonNullable<typeof groupedPersistedBlocks>[number], index: number) => {
                  if (block.kind === "text") {
                    if (!stripInternalProtocolTags(block.text)) return null;
                    return <div key={index}>{renderText(block.text)}</div>;
                  }
                  if (block.kind === "thought") return <InlineThoughtCard key={index} segment={block.segment} />;
                  return <PersistedActivityDisclosure key={index} segments={block.segments} agentMap={agentMap} />;
                };

                return (
                  <React.Fragment key={msg.id}>
                  <article
                    data-followed={isFollowedBySameTurnStep || undefined}
                    data-team-run={(msg.metadata as { teamRunId?: string } | null)?.teamRunId}
                    data-team-task={(msg.metadata as { teamTaskId?: string } | null)?.teamTaskId}
                    className={`ct-chat-assistant ${
                      isEndOfUserTurn ? "border-b border-slate-900/[0.08] mb-2" : ""
                    }`}
                  >
                    <div className="ct-chat-agent-heading">
                      {msg.agentId && (
                        <span className="ct-chat-agent-avatar">
                          <AgentLogo
                            agentId={msg.agentId}
                            name={agent?.name}
                            size={19}
                          />
                        </span>
                      )}
                      <span className="ct-chat-agent-name">
                        {agent?.name ?? msg.agentId ?? "Agent"}
                      </span>
                    </div>

                    <div className="ct-chat-response-content ct-markdown">
                      {completionReport ? (
                        <div className="ct-chat-completion-report">
                          {renderText(completionReport.report)}
                          <details className="ct-chat-completion-process">
                            <summary>{tr("执行过程", "Execution details")}</summary>
                            <div className="ct-chat-completion-process-body">
                              {precedingBlocks.map(renderPersistedBlock)}
                              {completionReport.process && <div>{renderText(completionReport.process)}</div>}
                            </div>
                          </details>
                        </div>
                      ) : groupedPersistedBlocks?.map(renderPersistedBlock) ?? renderText(msg.content)}

                      <TurnEditedFiles
                        segments={persistedSegments ?? []}
                        fallbackText={msg.content}
                        workspacePath={project?.canonicalPath}
                        projectId={projectId ?? undefined}
                        onOpenFile={handleOpenWorkspaceFileFromChat}
                        onReview={handleReviewTurn}
                        onPreviewImage={setLightboxImage}
                      />
                    </div>

                    <TurnTokenUsageFooter
                      messageId={msg.id}
                      metadata={msg.metadata}
                      promptText={(() => {
                        for (let j = idx - 1; j >= 0; j--) {
                          if (messages[j]?.role === "user") {
                            return messages[j]!.content;
                          }
                        }
                        return "";
                      })()}
                      responseText={msg.content}
                      fallbackDurationMs={(() => {
                        const endTs = Date.parse(msg.createdAt);
                        if (!Number.isFinite(endTs)) return undefined;
                        const prev = messages[idx - 1];
                        const startTs = prev ? Date.parse(prev.createdAt) : NaN;
                        if (!Number.isFinite(startTs)) return undefined;
                        const delta = endTs - startTs;
                        return delta >= 100 && delta <= 1_800_000 ? delta : undefined;
                      })()}
                    />
                  </article>
                  </React.Fragment>
                );
              })}

              {/* Live Streaming Output (True Chronological Interleaving: thought -> tool -> real-time markdown) */}
              {activeStreamsForConv.map((stream, i) => {
                const agent = agentMap.get(stream.agentId);
                return (
                  <article key={i} className="ct-chat-assistant ct-chat-streaming">
                    <div className="ct-chat-agent-heading">
                      <span className="ct-chat-agent-avatar">
                        <AgentLogo
                          agentId={stream.agentId}
                          name={agent?.name}
                          size={19}
                        />
                      </span>
                      <span className="ct-chat-agent-name">
                        {agent?.name ?? stream.agentId}
                      </span>
                    </div>
                    <div className="ct-chat-response-content ct-markdown">
                      {groupTurnSegments(stream.segments).map((block, blockIndex, blocks) => block.kind === "text" ? (
                        <MarkdownTextBlock
                          key={blockIndex}
                          text={block.text}
                          streaming={blockIndex === blocks.length - 1}
                          projectId={projectId ?? undefined}
                          workspacePath={project?.canonicalPath}
                          onOpenWorkspaceFile={projectId ? handleOpenWorkspaceFileFromChat : undefined}
                          onOpenLocalLink={handleOpenLocalLinkFromChat}
                          onPreviewImage={setLightboxImage}
                        />
                      ) : block.kind === "thought" ? (
                        <InlineThoughtCard key={blockIndex} segment={block.segment} isActive={blockIndex === blocks.length - 1 && block.segment.durationMs == null} />
                      ) : (
                        <InlineActivityDisclosure key={blockIndex} segments={block.segments} agentMap={agentMap} isActive />
                      ))}
                      <TurnEditedFiles
                        segments={stream.segments}
                        workspacePath={project?.canonicalPath}
                        projectId={projectId ?? undefined}
                        onOpenFile={handleOpenWorkspaceFileFromChat}
                        onReview={handleReviewTurn}
                        onPreviewImage={setLightboxImage}
                      />
                    </div>
                  </article>
                );
              })}

              {/* Compact 3-Dot Waiting Indicator (before first segment arrives) */}
              {thinkingInfo && (
                <ThinkingDotsBlock
                  agentId={thinkingInfo.agentId}
                  agentName={thinkingInfo.agentName}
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
                      <span>{tr("刷新状态", "Refresh status")}</span>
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
                    className="ct-popover-in w-full mx-auto max-h-[340px] flex flex-col rounded-[16px] bg-white border border-slate-900/[0.1] shadow-[0_8px_28px_rgba(15,23,42,0.08)] overflow-hidden"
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
                              {tr(`范围：${perm.locations.join(", ")}`, `Scope: ${perm.locations.join(", ")}`)}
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
                        {tr("取消", "Cancel")}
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
            <div className="ct-chat-composer-wrap shrink-0 pt-2.5 px-7">
              {/* Option C: Linear-Style Collapsible Dock Strip */}
              {queuedMessages.length > 0 && (
                <div
                  data-queued-messages-tray
                  style={{ maxWidth: "var(--ct-composer-width)" }}
                  className="mx-auto w-full mb-2.5 rounded-[14px] border border-[#E2E2E6] bg-[#F8F9FB]/95 backdrop-blur-sm shadow-[0_1px_6px_rgba(24,24,27,0.06)] overflow-hidden"
                >
                  <div
                    className={`px-4 pt-2.5 flex items-center justify-between ${
                      queueCollapsed ? "pb-2.5" : "pb-1"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setQueueCollapsed((prev) => !prev)}
                      title={
                        queueCollapsed
                          ? tr("展开等待队列", "Expand waiting queue")
                          : tr("收起等待队列", "Collapse waiting queue")
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-[3px] rounded-full bg-[#E8EAEE] hover:bg-[#DFE2E8] text-[#52525B] text-[12px] font-medium transition-colors"
                    >
                      <span>
                        {tr(`排队中 ${queuedMessages.length}`, `Queued ${queuedMessages.length}`)}
                      </span>
                      {queueCollapsed && (
                        <ChevronRight size={12} strokeWidth={2.2} />
                      )}
                    </button>
                  </div>

                  {!queueCollapsed && (
                    <div className="max-h-[168px] overflow-y-auto pb-1">
                      {queuedMessages.map((qItem, qIdx) => {
                        const isEditing = editingQueuedId === qItem.id;
                        const isSendingNow = sendingQueuedId === qItem.id;
                        const displayLabel =
                          qItem.text ||
                          qItem.attachments.map((a) => `[${a.name}]`).join(" ");
                        return (
                          <div key={qItem.id} data-queued-item-id={qItem.id}>
                            {qIdx > 0 && (
                              <div className="mx-4 border-t border-[#ECEEF2]" />
                            )}
                            <div className="group px-4 py-2 min-h-[42px] flex items-center gap-3 hover:bg-black/[0.02] transition-colors">
                              {qItem.mode === "workflow" && (
                                <span className="px-1.5 py-[1px] rounded-[5px] bg-[#E8EAEE] text-[#3F3F46] text-[10.5px] font-medium shrink-0">
                                  {tr("团队", "Team")}
                                </span>
                              )}

                              {isEditing ? (
                                <input
                                  type="text"
                                  autoFocus
                                  data-queued-edit-input
                                  value={editingQueuedText}
                                  onChange={(e) =>
                                    setEditingQueuedText(e.target.value)
                                  }
                                  onKeyDown={(e) => {
                                    if (
                                      e.key === "Enter" &&
                                      !e.nativeEvent.isComposing
                                    ) {
                                      e.preventDefault();
                                      saveEditQueuedItem(qItem);
                                    } else if (e.key === "Escape") {
                                      e.preventDefault();
                                      cancelEditQueuedItem();
                                    }
                                  }}
                                  className="flex-1 min-w-0 h-[28px] px-2.5 rounded-[8px] bg-white border border-[#C8CCD4] text-[13.5px] text-[#141518] focus:outline-none focus:border-[#71717A] shadow-[0_0_0_2px_rgba(39,39,42,0.06)]"
                                />
                              ) : (
                                <span
                                  title={displayLabel}
                                  onDoubleClick={() =>
                                    startEditQueuedItem(qItem)
                                  }
                                  className="flex-1 min-w-0 truncate text-[13.5px] text-[#141518] leading-snug select-none"
                                >
                                  {displayLabel}
                                </span>
                              )}

                              <div className="flex items-center gap-1 shrink-0">
                                {isEditing ? (
                                  <>
                                    <button
                                      type="button"
                                      title={tr("保存", "Save")}
                                      aria-label={tr("保存编辑", "Save edit")}
                                      onClick={() => saveEditQueuedItem(qItem)}
                                      className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center bg-[#141518] text-white hover:bg-[#27272A] transition"
                                    >
                                      <Check size={13.5} strokeWidth={2.2} />
                                    </button>
                                    <button
                                      type="button"
                                      title={tr("取消", "Cancel")}
                                      aria-label={tr("取消编辑", "Cancel edit")}
                                      onClick={cancelEditQueuedItem}
                                      className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#52525B] hover:text-[#141518] hover:bg-[#E8EAEE] transition"
                                    >
                                      <X size={13.5} strokeWidth={2} />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      title={tr("编辑", "Edit")}
                                      aria-label={tr("编辑排队消息", "Edit queued message")}
                                      onClick={() => startEditQueuedItem(qItem)}
                                      className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#52525B] hover:text-[#141518] hover:bg-[#E8EAEE] transition-colors"
                                    >
                                      <Pencil size={14} strokeWidth={1.75} />
                                    </button>
                                    <button
                                      type="button"
                                      title={tr("删除", "Delete")}
                                      aria-label={tr("删除排队消息", "Delete queued message")}
                                      onClick={() => removeQueuedItem(qItem.id)}
                                      className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#52525B] hover:text-[#DC2626] hover:bg-[#FEE2E2]/75 transition-colors"
                                    >
                                      <Trash2 size={14} strokeWidth={1.75} />
                                    </button>
                                    <button
                                      type="button"
                                      title={tr("立即发送", "Send now")}
                                      aria-label={tr("立即发送", "Send now")}
                                      disabled={Boolean(sendingQueuedId)}
                                      onClick={() =>
                                        void handleSendQueuedNow(qItem)
                                      }
                                      className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#52525B] hover:text-[#141518] hover:bg-[#E8EAEE] disabled:opacity-45 transition-colors"
                                    >
                                      <Send
                                        size={14}
                                        strokeWidth={1.75}
                                        className={
                                          isSendingNow ? "animate-pulse" : ""
                                        }
                                      />
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {showScrollToBottom && (
                <div className="ct-chat-latest-row">
                  <button
                    type="button"
                    onClick={() => {
                      const el = scrollContainerRef.current;
                      if (el) {
                        isNearBottomRef.current = true;
                        setShowScrollToBottom(false);
                        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                      }
                    }}
                    className="ct-chat-latest"
                  >
                    <ArrowDown size={12.5} strokeWidth={2.2} />
                    <span>{tr("最新", "Latest")}</span>
                  </button>
                </div>
              )}
              <div
                onClick={(e) => e.stopPropagation()}
                className="ct-chat-composer relative z-[1] w-full mx-auto rounded-[20px] bg-white border border-slate-900/[0.1] shadow-[0_6px_28px_rgba(15,23,42,0.06)] focus-within:border-[#71717A] focus-within:shadow-[0_0_0_3px_rgba(39,39,42,0.08),0_6px_28px_rgba(15,23,42,0.06)] transition"
              >
                {pendingTeamPreview && (
                  <div className="absolute left-0 right-0 bottom-full mb-2 z-40">
                    <TeamPreviewCard
                      preview={pendingTeamPreview}
                      submitting={sending}
                      onConfirm={() =>
                        void handleSendFollowUp({
                          confirmedPreview: pendingTeamPreview,
                        })
                      }
                      onCancel={() => setPendingTeamPreview(null)}
                    />
                  </div>
                )}
                <ComposerAutocompletePopover
                  open={composerAutocomplete.open}
                  trigger={composerAutocomplete.trigger}
                  query={composerAutocomplete.query}
                  agentName={activeAgent?.name ?? lockedAgentId ?? undefined}
                  teamMode={composerMode === "workflow"}
                  activeIndex={composerAutocomplete.activeIndex}
                  onHoverIndex={composerAutocomplete.setActiveIndex}
                  commandItems={composerAutocomplete.commandItems}
                  fileItems={composerAutocomplete.fileItems}
                  mentionOptions={composerAutocomplete.mentionOptions}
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
                              title={tr(`${att.name} · 点击预览`, `${att.name} · Click to preview`)}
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
                              aria-label={tr(`移除 ${att.name}`, `Remove ${att.name}`)}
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
                              aria-label={tr(`移除 ${att.name}`, `Remove ${att.name}`)}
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
                            aria-label={tr(`移除 ${att.name}`, `Remove ${att.name}`)}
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

                <div className="relative">
                  {chatHighlightTokens.size > 0 && (
                    <MentionHighlightBackdrop
                      backdropRef={chatMentionHover.backdropRef}
                      text={followUp}
                      scrollTop={chatTextareaScrollTop}
                      highlightTokens={chatHighlightTokens}
                      hoveredIndex={chatMentionHover.hoveredMentionIdx}
                      className="px-[14px] pt-[13px] pb-[4px] text-[15px] leading-[1.65] text-[#141518]"
                    />
                  )}
                  <textarea
                    ref={textareaRef}
                    aria-label={t("chat.followUpPlaceholder")}
                    name="follow-up"
                    rows={2}
                    value={followUp}
                    onScroll={(e) => {
                      setChatTextareaScrollTop(e.currentTarget.scrollTop);
                      chatMentionHover.resetHover();
                    }}
                    onMouseMove={chatMentionHover.handleTextareaMouseMove}
                    onMouseLeave={chatMentionHover.handleTextareaMouseLeave}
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
                        e.currentTarget.selectionStart ??
                          e.currentTarget.value.length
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
                        ? tr(
                            "请先处理权限授权弹窗，或继续输入加入等待队列...",
                            "Respond to the permission prompt first, or type to add to the queue..."
                          )
                        : isBusy
                          ? tr(
                              "执行中，可继续输入并按 Enter 加入等待队列...",
                              "Running — type and press Enter to queue your next message..."
                            )
                          : composerMode === "workflow"
                            ? tr(
                                "团队模式：输入 @ 选择工作流、已就绪智能体或文件，或直接描述分工...",
                                "Team mode: type @ to select a team, ready agent, or file, or describe the task..."
                              )
                            : t("chat.followUpPlaceholder")
                    }
                    className={`relative z-[1] w-full resize-none px-5 pt-3.5 pb-1.5 text-[15.5px] leading-[1.65] placeholder:text-[#71717A] focus:outline-none max-h-36 bg-transparent rounded-t-[20px] ${
                      chatMentionHover.hoveredMentionIdx !== null
                        ? "cursor-pointer"
                        : ""
                    } ${
                      chatHighlightTokens.size > 0
                        ? "text-transparent caret-[#141518] selection:bg-[#3B82F6]/20 selection:text-transparent"
                        : "text-[#141518]"
                    }`}
                  />
                </div>

                {/* Minimal Borderless Composer Footer Bar */}
                {(() => {
                  const rawSessionState =
                    detail.sessionState &&
                    (!selectedSingleAgentId ||
                      preparedConvIdRef.current ===
                        `${conversation.id}:${lockedAgentId}`)
                      ? detail.sessionState
                      : null;
                  const cachedDefaults =
                    composerMode === "single" && lockedAgentId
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
                    if (chatAgentDefaults && (chatAgentDefaults.configOptions.length > 0 || chatAgentDefaults.modes)) {
                      return {
                        configOptions: chatAgentDefaults.configOptions,
                        modes: chatAgentDefaults.modes,
                        usage: rawSessionState?.usage ?? null,
                      };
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
                    composerMode === "single" &&
                    (Boolean(primaryApproval) || extraApprovalOptions.length > 0);

                  // Resolve current approval display label, description & risk tier
                  const activeApprovalInfo: {
                    label: string;
                    description: string;
                    tier: PermissionRiskTier;
                  } = (() => {
                    if (composerMode === "single" && primaryApproval) {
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
                          label: tr("最高权限", "Full Access"),
                          description: tr(
                            "自动放行文件写入、命令执行等权限请求",
                            "Automatically approve file writes, command execution, and other permission requests"
                          ),
                          tier: "danger",
                        }
                      : {
                          label: tr("默认审批", "Default Approval"),
                          description: tr(
                            "高风险操作前弹窗由你确认",
                            "Prompt for your confirmation before high-risk actions"
                          ),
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
                    composerMode === "single" && modelOptions.length > 0;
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
                        ...(lockedAgentId ? { agentId: lockedAgentId } : {}),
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
                    <div className="ct-chat-composer-controls px-3.5 pb-3 pt-1 flex items-center justify-between gap-2">
                      {/* Left: Upload File + Per-Agent Adapted Approval / Permission Popover */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => fileInputRef.current?.click()}
                          aria-label={tr("上传文件或图片", "Upload file or image")}
                          title={tr(
                            "上传文件或图片（也支持在输入框直接粘贴截图）",
                            "Upload file or image (you can also paste screenshots directly)"
                          )}
                          className="w-8 h-8 rounded-[9px] inline-flex items-center justify-center text-[#71717A] hover:text-[#141518] hover:bg-slate-900/[0.05] disabled:opacity-40 transition"
                        >
                          <Plus size={18} strokeWidth={1.7} />
                        </button>

                        {/* Mode Toggle: Single Agent vs Team Mode (available in ANY conversation) */}
                        <div className="inline-flex items-center p-0.5 rounded-[9px] bg-[#F1F2F6] text-[11.5px] font-medium shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setComposerMode("single");
                              setPendingTeamPreview(null);
                            }}
                            className={`h-7 px-2.5 rounded-[7px] transition disabled:opacity-50 ${
                              composerMode === "single"
                                ? "bg-white text-[#141518] shadow-[0_1px_2px_rgba(15,23,42,0.07)]"
                                : "text-[#64748B] hover:text-[#141518]"
                            }`}
                          >
                            {tr("单 Agent", "Single Agent")}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setComposerMode("workflow");
                              setPendingTeamPreview(null);
                            }}
                            className={`h-7 px-2.5 rounded-[7px] transition disabled:opacity-50 ${
                              composerMode === "workflow"
                                ? "bg-white text-[#141518] shadow-[0_1px_2px_rgba(15,23,42,0.07)]"
                                : "text-[#64748B] hover:text-[#141518]"
                            }`}
                          >
                            {tr("团队", "Team")}
                          </button>
                        </div>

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
                                    : "text-[#71717A]"
                                }
                              />
                            )}
                            {preparingSession &&
                            composerMode === "single" &&
                            !useNativeApproval ? (
                              <span className="text-[#94A3B8]">
                                {tr("加载权限...", "Loading approvals...")}
                              </span>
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
                                          {tr(
                                            `${activeAgent?.name ?? "Agent"} 审批模式`,
                                            `${activeAgent?.name ?? "Agent"} Approval Mode`
                                          )}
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
                                                        : "bg-[#F4F4F5] text-[#27272A]"
                                                      : "text-[#3F3F46] hover:bg-[#F8FAFC]"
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
                                                        <span className="block text-[11.5px] text-[#71717A] leading-snug mt-0.5">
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
                                                          : "bg-[#F4F4F5] text-[#27272A]"
                                                        : "text-[#3F3F46] hover:bg-[#F8FAFC]"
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
                                                          <span className="block text-[11.5px] text-[#71717A] leading-snug mt-0.5">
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
                                            {opt.currentValue
                                              ? tr("已开启", "On")
                                              : tr("已关闭", "Off")}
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
                                                    ? "bg-[#F4F4F5] text-[#27272A]"
                                                    : "text-[#3F3F46] hover:bg-[#F8FAFC]"
                                                }`}
                                              >
                                                <span className="min-w-0">
                                                  <span className="block text-[13px] font-medium leading-snug">
                                                    {disp.label}
                                                  </span>
                                                  {disp.description && (
                                                    <span className="block text-[11.5px] text-[#71717A] leading-snug mt-0.5">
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
                                      ? tr("团队审批策略", "Team Approval Policy")
                                      : tr("审批策略", "Approval Policy")}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPermissionMode("ask");
                                      setApprovalPickerOpen(false);
                                    }}
                                    className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-start justify-between gap-2 transition ${
                                      permissionMode === "ask"
                                        ? "bg-[#F4F4F5] text-[#27272A]"
                                        : "text-[#3F3F46] hover:bg-[#F8FAFC]"
                                    }`}
                                  >
                                    <span className="min-w-0 flex items-start gap-2">
                                      <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 bg-[#94A3B8]" />
                                      <span className="min-w-0">
                                        <span className="block text-[13px] font-medium leading-snug">
                                          {tr("默认审批", "Default Approval")}
                                        </span>
                                        <span className="block text-[11.5px] text-[#71717A] leading-snug mt-0.5">
                                          {tr(
                                            "高风险文件修改或命令执行前弹窗确认",
                                            "Prompt before high-risk file edits or command execution"
                                          )}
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
                                        : "text-[#3F3F46] hover:bg-[#F8FAFC]"
                                    }`}
                                  >
                                    <span className="min-w-0 flex items-start gap-2">
                                      <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 bg-[#F43F5E]" />
                                      <span className="min-w-0">
                                        <span className="block text-[13px] font-medium leading-snug">
                                          {tr("最高权限", "Full Access")}
                                        </span>
                                        <span className="block text-[11.5px] text-[#71717A] leading-snug mt-0.5">
                                          {tr(
                                            "自动放行所有文件写入与命令执行请求",
                                            "Automatically approve all file writes and command executions"
                                          )}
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
                                  {composerMode === "single" && (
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
                                            ? tr(
                                                "正在获取该 Agent 的审批档位...",
                                                "Fetching approval presets for this agent..."
                                              )
                                            : tr(
                                                "重新获取该 Agent 的专属审批档位",
                                                "Refresh agent approval presets"
                                              )}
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

                        {composerMode === "single" && (
                          <>
                            <div ref={agentPickerRef} className="relative">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setApprovalPickerOpen(false);
                                  setModelPickerOpen(false);
                                  setAgentPickerOpen((v) => !v);
                                }}
                                className="inline-flex items-center gap-1.5 h-8 px-2 rounded-[9px] text-[13px] text-[#52525B] hover:text-[#141518] hover:bg-slate-900/[0.05] disabled:opacity-50 transition"
                                title={tr(
                                  "切换当前对话使用的 Agent（支持增量上下文衔接）",
                                  "Switch the agent for this conversation (preserves incremental context)"
                                )}
                              >
                                {activeAgent ? (
                                  <>
                                    <AgentLogo
                                      agentId={activeAgent.id}
                                      name={activeAgent.name}
                                      size={15}
                                    />
                                    <span className="font-medium text-[#141518] max-w-24 truncate">
                                      {activeAgent.name}
                                    </span>
                                  </>
                                ) : lockedAgentId ? (
                                  <AgentLogo
                                    agentId={lockedAgentId}
                                    name={lockedAgentId}
                                    size={15}
                                  />
                                ) : (
                                  <span className="text-[#71717A]">
                                    {tr("选择 Agent", "Select Agent")}
                                  </span>
                                )}
                                <ChevronDown
                                  size={13}
                                  className="text-[#A1A1AA] shrink-0"
                                />
                              </button>

                              {agentPickerOpen && (
                                <div className="ct-popover-in absolute right-0 bottom-full mb-2 w-[236px] rounded-[14px] bg-white border border-slate-900/[0.09] shadow-[0_14px_38px_rgba(15,23,42,0.12)] p-1.5 z-40 max-h-72 overflow-y-auto">
                                  <div className="px-2.5 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-[#A1A1AA]">
                                    {tr(
                                      "切换 Agent（保留增量上下文）",
                                      "Switch Agent (keeps incremental context)"
                                    )}
                                  </div>
                                  {readyAgents.length === 0 ? (
                                    <div className="px-2.5 py-2 text-[12px] text-[#71717A]">
                                      {tr("暂无已就绪的 Agent", "No ready agents")}
                                    </div>
                                  ) : (
                                    <div className="space-y-0.5">
                                      {readyAgents.map((a) => {
                                        const selected = a.id === lockedAgentId;
                                        return (
                                          <button
                                            key={a.id}
                                            type="button"
                                            onClick={() => {
                                              if (a.id !== lockedAgentId) {
                                                queryClient.setQueryData<
                                                  ConversationDetail | undefined
                                                >(
                                                  ["conversation", conversation.id],
                                                  (prev) =>
                                                    prev
                                                      ? { ...prev, sessionState: null }
                                                      : prev
                                                );
                                                setSelectedSingleAgentId(a.id);
                                              }
                                              setAgentPickerOpen(false);
                                            }}
                                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] text-left text-[12.5px] transition ${
                                              selected
                                                ? "bg-[#F4F4F5] text-[#141518] font-medium"
                                                : "text-[#3F3F46] hover:bg-[#F4F4F5]/70"
                                            }`}
                                          >
                                            <span className="flex items-center gap-2 min-w-0">
                                              <AgentLogo
                                                agentId={a.id}
                                                name={a.name}
                                                size={15}
                                              />
                                              <span className="truncate font-medium">
                                                {a.name}
                                              </span>
                                              <span className="text-[11px] text-[#A1A1AA] truncate">
                                                {a.vendor}
                                              </span>
                                            </span>
                                            {selected && (
                                              <Check
                                                size={13.5}
                                                className="text-[#141518] shrink-0"
                                              />
                                            )}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>

                            <div ref={modelPickerRef} className="relative">
                              <button
                                type="button"
                                disabled={isBusy || updatingOption}
                                onClick={() => {
                                  setApprovalPickerOpen(false);
                                  setAgentPickerOpen(false);
                                  setModelPickerOpen((v) => !v);
                                }}
                                className="inline-flex items-center gap-1.5 h-8 px-2 rounded-[9px] text-[13px] text-[#52525B] hover:text-[#141518] hover:bg-slate-900/[0.05] disabled:opacity-50 transition"
                                title={tr(
                                  "切换模型与思考程度",
                                  "Switch model and reasoning effort"
                                )}
                              >
                                {preparingSession && !hasSelectableModelControls ? (
                                  <span className="text-[12.5px] text-[#A1A1AA]">
                                    {tr("加载模型...", "Loading models...")}
                                  </span>
                                ) : modelLabel || secondaryLabel ? (
                                  <>
                                    {modelLabel && (
                                      <span className="font-medium text-[#141518] max-w-36 truncate">
                                        {modelLabel}
                                      </span>
                                    )}
                                    {secondaryLabel && (
                                      <span className="text-[#71717A] max-w-20 truncate">
                                        {secondaryLabel}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span className="font-medium text-[#52525B]">
                                    {tr("默认模型", "Default Model")}
                                  </span>
                                )}
                                <ChevronDown
                                  size={13}
                                  className="text-[#A1A1AA] shrink-0"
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
                                            {tr("模型", "Model")}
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
                                                      ? "bg-[#F4F4F5] text-[#27272A] font-medium"
                                                      : isHovered
                                                        ? "bg-[#F4F6FA] text-[#141518]"
                                                        : "text-[#3F3F46] hover:bg-[#F4F6FA]"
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
                                                            ? "text-[#71717A]"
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
                                            {tr("思考深度", "Reasoning Effort")}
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
                                                      ? "bg-[#F4F4F5] text-[#27272A] font-medium"
                                                      : "text-[#3F3F46] hover:bg-[#F4F6FA]"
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
                                                  className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12.5px] flex items-center justify-between hover:bg-[#F4F6FA] text-[#3F3F46]"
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
                                                      ? tr("已开启", "On")
                                                      : tr("已关闭", "Off")}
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
                                                  className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12.5px] flex items-center justify-between hover:bg-[#F4F6FA] text-[#3F3F46]"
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
                                                  {tr("思考深度", "Reasoning Effort")}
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
                                                              ? "bg-[#F4F4F5] text-[#27272A] font-medium"
                                                              : isCurrentEffort
                                                                ? "bg-[#F8FAFC] text-[#141518] font-medium hover:bg-[#F4F4F5] hover:text-[#27272A]"
                                                                : "text-[#3F3F46] hover:bg-[#F4F6FA]"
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
                                    <div className="px-2.5 py-2 space-y-2 text-[12.5px] text-[#71717A]">
                                      <p className="leading-relaxed">
                                        {preparingSession
                                          ? tr(
                                              "正在连接 Agent 获取可用模型...",
                                              "Connecting to agent to fetch available models..."
                                            )
                                          : tr(
                                              "当前 Agent 暂未返回可切换的模型选项。",
                                              "This agent has not returned selectable models yet."
                                            )}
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
                                        <span>{tr("重新获取模型选项", "Refresh model options")}</span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                              })()}
                            </div>
                          </>
                        )}

                        <VoiceInputButton key={conversation.id} scopeId={conversation.id} value={followUp} onChange={setFollowUp} textareaRef={textareaRef} language={i18n.language} disabled={sending} />
                        {isBusy ? (
                          <button
                            type="button"
                            onClick={handleStop}
                            aria-label={t("chat.stop")}
                            title={t("chat.stop")}
                            className="w-[34px] h-[34px] rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2] inline-flex items-center justify-center shrink-0 transition"
                          >
                            <Square size={11} fill="currentColor" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!canSend}
                            aria-label={t("home.send")}
                            onClick={() => void handleSendFollowUp()}
                            className="w-[34px] h-[34px] rounded-full bg-[#141518] text-white hover:bg-[#27272A] disabled:opacity-30 inline-flex items-center justify-center shrink-0 transition"
                          >
                            <Send size={15} strokeWidth={2} className="-ml-0.5 mt-0.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Quiet Context Strip below Composer (Project + Git Branch) */}
              {projectId && (
                <div className="ct-chat-context-strip w-full mx-auto pt-2 px-1 flex items-center justify-between gap-3 text-[11.5px] text-[#71717A] select-none">
                  <div className="ct-chat-context-project flex items-center gap-3 min-w-0">
                  {project && <button
                    type="button"
                    onClick={() => {
                      userDismissedDrawerRef.current = false;
                      setDrawerTab(drawerTab === "files" ? null : "files");
                    }}
                    title={project.canonicalPath}
                    className="inline-flex items-center gap-1.5 hover:text-[#141518] transition min-w-0"
                  >
                    <KubaiIcon
                      icon={duoFolder}
                      size={15.5}
                      className="ct-context-icon shrink-0"
                    />
                    <span className="truncate font-medium">{project.name}</span>
                  </button>}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <OutputSpeedIndicator
                      key={conversation.id}
                      conversationId={conversation.id}
                      running={isBusy}
                      latestTurn={latestReplyForSpeed}
                    />
                    {wsStatus?.isGitRepo && (
                      <BranchPicker key={projectId} projectId={projectId} currentBranch={wsStatus.branch} busy={isBusy} />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Seamless Full-Height Right Workspace Panel (文件 · 终端 · 差异) */}
        {drawerTab && projectId && (
          <WorkspaceInspectorDrawer
            integratedHeader
            onCompactChange={setCompactWorkspace}
            projectId={projectId}
            projectName={project?.name}
            projectPath={project?.canonicalPath}
            tab={drawerTab}
            onTabChange={(tab) => { setTurnReview(null); setDrawerTab(tab); }}
            turnReview={turnReview}
            onCloseTurnReview={() => setTurnReview(null)}
            onClose={() => {
              userDismissedDrawerRef.current = true;
              setDrawerTab(null);
            }}
            wsStatus={wsStatus}
            artifacts={runDetail?.artifacts ?? []}
            outputAssets={[
              ...messages.filter(message => message.role === "assistant").flatMap(message => collectTurnOutputAssets((message.metadata as { segments?: TurnSegment[] } | null)?.segments ?? [], project?.canonicalPath, message.content)),
              ...activeStreamsForConv.flatMap(stream => collectTurnOutputAssets(stream.segments, project?.canonicalPath)),
            ]}
            externalSelectedFile={autoFollowFile}
            externalFocusedDiffFile={autoFollowDiff}
            activityHint={autoFollowHint}
            teamRuns={workspaceTeamRuns}
            teamRunId={selectedFlow?.conversationId === conversationId ? selectedFlow?.runId : undefined}
            onTeamRunChange={(runId) => { if (conversationId) setSelectedFlow({ conversationId, runId }); }}
            onTeamControl={handleTeamRunControl}
            hasTeamReply={(runId, taskId) => messages.some(message => {
              const metadata = message.metadata as { teamRunId?: string; teamTaskId?: string } | null;
              return message.role === "assistant" && metadata?.teamRunId === runId && metadata.teamTaskId === taskId;
            })}
            onViewTeamReply={(runId, taskId) => {
              const reply = [...(scrollContainerRef.current?.querySelectorAll<HTMLElement>("[data-team-task]") ?? [])]
                .find(element => element.dataset.teamRun === runId && element.dataset.teamTask === taskId);
              if (!reply) return;
              reply.scrollIntoView({ block: "center" });
              reply.tabIndex = -1;
              reply.focus({ preventScroll: true });
            }}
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
            aria-label={tr("关闭预览", "Close preview")}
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
          <div
            onClick={(e) => e.stopPropagation()}
            className="mt-3 flex items-center gap-2 max-w-[80vw]"
          >
            <div className="px-3 py-1 rounded-full bg-black/50 text-white/90 text-[12.5px] truncate">
              {lightboxImage.name}
            </div>
            {lightboxImage.localPath && (
              <button
                type="button"
                onClick={() =>
                  void getBridge().openPathInExplorer(lightboxImage.localPath!)
                }
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white text-[12px] font-medium transition shrink-0"
              >
                <FolderOpen size={13} />
                <span>{tr("在文件夹中查看", "Reveal in folder")}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
