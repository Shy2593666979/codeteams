import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Folder, Loader2, Terminal, X } from "lucide-react";
import type {
  ChatAttachment,
  SessionAvailableCommand,
  WorkspaceSearchEntry,
} from "@codeteams/shared";
import { rpc } from "../lib/bridge";
import { FileTypeIconBox } from "./FileTypeIcon";

export interface ComposerTriggerMatch {
  trigger: "/" | "@";
  query: string;
  startIdx: number;
  endIdx: number;
}

/**
 * Detects an active `/` slash command or `@` file mention right before the caret.
 * Only activates at the beginning of input or immediately after whitespace so URLs
 * (`https://...`) and emails (`name@domain.com`) never accidentally open the menu.
 */
export function detectComposerTrigger(
  text: string,
  caretPos: number
): ComposerTriggerMatch | null {
  const safeCaret = Math.max(0, Math.min(caretPos, text.length));
  const before = text.slice(0, safeCaret);
  const match = before.match(/(?:^|\s)([/@])([^\s]*)$/);
  if (!match) return null;
  const trigger = match[1] as "/" | "@";
  const query = match[2] ?? "";
  const startIdx = safeCaret - query.length - 1;
  return {
    trigger,
    query,
    startIdx,
    endIdx: safeCaret,
  };
}

export function formatCompactFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function inferWorkspaceMimeType(entry: WorkspaceSearchEntry): string {
  if (entry.kind === "directory") return "inode/directory";
  const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "text/typescript",
    tsx: "text/tsx",
    js: "text/javascript",
    jsx: "text/jsx",
    mjs: "text/javascript",
    cjs: "text/javascript",
    json: "application/json",
    md: "text/markdown",
    mdx: "text/markdown",
    css: "text/css",
    scss: "text/css",
    html: "text/html",
    py: "text/x-python",
    rs: "text/x-rust",
    go: "text/x-go",
    java: "text/x-java",
    kt: "text/x-kotlin",
    c: "text/x-c",
    cpp: "text/x-c++",
    cs: "text/x-csharp",
    php: "application/x-httpd-php",
    rb: "text/x-ruby",
    swift: "text/x-swift",
    yaml: "text/yaml",
    yml: "text/yaml",
    toml: "text/toml",
    xml: "application/xml",
    sql: "text/x-sql",
    sh: "text/x-shellscript",
    ps1: "text/x-powershell",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    flac: "audio/flac",
    ogg: "audio/ogg",
    m4a: "audio/mp4",
    mp4: "video/mp4",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    webm: "video/webm",
    avi: "video/x-msvideo",
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    csv: "text/csv",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    zip: "application/zip",
    tar: "application/x-tar",
    gz: "application/gzip",
  };
  return map[ext] ?? "application/octet-stream";
}

export function getParentDirLabel(relativePath?: string): string {
  if (!relativePath) return "";
  const normalized = relativePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx > 0 ? normalized.slice(0, idx) : "项目根目录";
}

export function workspaceEntryToAttachment(
  entry: WorkspaceSearchEntry
): ChatAttachment {
  return {
    id: `ref:${entry.relativePath}`,
    name: entry.name,
    mimeType: inferWorkspaceMimeType(entry),
    size: entry.size ?? 0,
    kind: "workspace_ref",
    data: "",
    path: entry.relativePath,
  };
}

export interface UseComposerAutocompleteParams {
  text: string;
  setText: (next: string) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  projectId: string | null | undefined;
  commands: SessionAvailableCommand[];
  loadingCommands?: boolean;
  enableSlash?: boolean;
  enableMention?: boolean;
  onTriggerSlashEmpty?: () => void;
  onSelectWorkspaceEntry: (entry: WorkspaceSearchEntry) => void;
}

export function useComposerAutocomplete({
  text,
  setText,
  textareaRef,
  projectId,
  commands,
  loadingCommands = false,
  enableSlash = true,
  enableMention = true,
  onTriggerSlashEmpty,
  onSelectWorkspaceEntry,
}: UseComposerAutocompleteParams) {
  const [match, setMatch] = useState<ComposerTriggerMatch | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [fileItems, setFileItems] = useState<WorkspaceSearchEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const requestedSlashRefreshRef = useRef(false);

  const filteredCommands = useMemo(() => {
    if (match?.trigger !== "/") return [];
    const q = match.query.trim().toLowerCase();
    if (!q) return commands.slice(0, 40);
    return commands
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 40);
  }, [match, commands]);

  // If the user types `/` while commands haven't loaded yet, notify parent once to fetch them
  useEffect(() => {
    if (match?.trigger !== "/") {
      requestedSlashRefreshRef.current = false;
      return;
    }
    if (commands.length === 0 && !loadingCommands && !requestedSlashRefreshRef.current) {
      requestedSlashRefreshRef.current = true;
      onTriggerSlashEmpty?.();
    }
  }, [match?.trigger, commands.length, loadingCommands, onTriggerSlashEmpty]);

  // Query workspace files when `@` is active
  useEffect(() => {
    if (match?.trigger !== "@" || !projectId) {
      setLoadingFiles(false);
      return;
    }
    let cancelled = false;
    setLoadingFiles(true);
    const timer = setTimeout(() => {
      void rpc<"projects.searchFiles", WorkspaceSearchEntry[]>(
        "projects.searchFiles",
        {
          projectId,
          query: match.query,
          limit: 30,
        }
      )
        .then((res) => {
          if (!cancelled) {
            setFileItems(Array.isArray(res) ? res : []);
          }
        })
        .catch(() => {
          if (!cancelled) setFileItems([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingFiles(false);
        });
    }, match.query ? 60 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [match?.trigger, match?.query, projectId]);

  const itemCount =
    match?.trigger === "/"
      ? filteredCommands.length
      : match?.trigger === "@"
        ? fileItems.length
        : 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [match?.trigger, match?.query]);

  useEffect(() => {
    if (activeIndex >= itemCount && itemCount > 0) {
      setActiveIndex(itemCount - 1);
    }
  }, [activeIndex, itemCount]);

  const close = useCallback(() => {
    setMatch(null);
  }, []);

  const syncTriggerFromInput = useCallback(
    (nextText: string, caretPos: number) => {
      const detected = detectComposerTrigger(nextText, caretPos);
      if (!detected) {
        setMatch(null);
        return;
      }
      if (detected.trigger === "/" && !enableSlash) {
        setMatch(null);
        return;
      }
      if (detected.trigger === "@" && (!enableMention || !projectId)) {
        setMatch(null);
        return;
      }
      setMatch(detected);
    },
    [enableSlash, enableMention, projectId]
  );

  const selectItem = useCallback(
    (idx: number) => {
      if (!match) return;
      const before = text.slice(0, match.startIdx);
      const after = text.slice(match.endIdx);

      if (match.trigger === "/") {
        const cmd = filteredCommands[idx];
        if (!cmd) return;
        const inserted = `/${cmd.name} `;
        const nextText = before + inserted + after.replace(/^\s+/, "");
        setText(nextText);
        setMatch(null);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            const pos = before.length + inserted.length;
            el.setSelectionRange(pos, pos);
          }
        });
        return;
      }

      if (match.trigger === "@") {
        const entry = fileItems[idx];
        if (!entry) return;
        // Option B: cleanly strip `@query` from textarea & add crisp file card above composer
        const needsSpace =
          before.length > 0 &&
          after.length > 0 &&
          !/\s$/.test(before) &&
          !/^\s/.test(after);
        const trimmedBefore = before.replace(/[ \t]+$/, (ws) =>
          after.length === 0 ? "" : ws.slice(0, 1)
        );
        const nextText =
          trimmedBefore + (needsSpace ? " " : "") + after.replace(/^[ \t]+/, "");
        setText(nextText);
        onSelectWorkspaceEntry(entry);
        setMatch(null);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            const pos = trimmedBefore.length + (needsSpace ? 1 : 0);
            el.setSelectionRange(pos, pos);
          }
        });
      }
    },
    [match, text, filteredCommands, fileItems, setText, textareaRef, onSelectWorkspaceEntry]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!match) return false;
      if (e.nativeEvent.isComposing) return false;

      if (e.key === "Escape") {
        e.preventDefault();
        setMatch(null);
        return true;
      }
      if (itemCount === 0) return false;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % itemCount);
        return true;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + itemCount) % itemCount);
        return true;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectItem(activeIndex);
        return true;
      }
      return false;
    },
    [match, itemCount, activeIndex, selectItem]
  );

  const open = Boolean(match);

  return {
    open,
    trigger: match?.trigger ?? null,
    query: match?.query ?? "",
    activeIndex,
    setActiveIndex,
    commandItems: filteredCommands,
    fileItems,
    loadingCommands,
    loadingFiles,
    syncTriggerFromInput,
    handleKeyDown,
    selectItem,
    close,
  };
}

interface ComposerAutocompletePopoverProps {
  open: boolean;
  trigger: "/" | "@" | null;
  query?: string;
  agentName?: string;
  activeIndex: number;
  onHoverIndex: (idx: number) => void;
  commandItems: SessionAvailableCommand[];
  fileItems: WorkspaceSearchEntry[];
  loadingCommands?: boolean;
  loadingFiles: boolean;
  onSelect: (idx: number) => void;
}

export const ComposerAutocompletePopover: React.FC<
  ComposerAutocompletePopoverProps
> = ({
  open,
  trigger,
  query = "",
  agentName,
  activeIndex,
  onHoverIndex,
  commandItems,
  fileItems,
  loadingCommands = false,
  loadingFiles,
  onSelect,
}) => {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-ac-idx="${activeIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, trigger]);

  if (!open || !trigger) return null;

  return (
    <div
      role="listbox"
      aria-label={trigger === "/" ? "命令" : "引用项目文件"}
      onMouseDown={(e) => {
        // Prevent textarea blur before selection runs
        e.preventDefault();
      }}
      className="ct-popover-in absolute left-0 right-0 bottom-full mb-2 z-50 rounded-[14px] bg-white border border-slate-900/[0.09] shadow-[0_14px_38px_rgba(15,23,42,0.12)] overflow-hidden"
    >
      {/* Subtle Popover Header */}
      <div className="px-3.5 py-2 bg-[#FAFBFD] border-b border-slate-900/[0.06] flex items-center justify-between gap-2 text-[11.5px]">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#334155]">
          {trigger === "/" ? (
            <>
              <Terminal size={12.5} className="text-[#4F46E5]" />
              <span>命令{agentName ? ` · ${agentName}` : ""}</span>
            </>
          ) : (
            <>
              <Folder size={12.5} className="text-[#2563EB]" />
              <span>引用项目文件</span>
            </>
          )}
        </span>
        <span className="text-[11px] text-[#94A3B8] hidden sm:inline">
          ↑↓ 切换 · Enter 确认 · Esc 关闭
        </span>
      </div>

      {/* Scrollable Option List */}
      <div
        ref={listRef}
        className="max-h-[248px] overflow-y-auto p-1.5 space-y-0.5"
      >
        {trigger === "/" ? (
          loadingCommands && commandItems.length === 0 ? (
            <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94A3B8]">
              <Loader2 size={13.5} className="animate-spin" />
              <span>正在获取可用命令...</span>
            </div>
          ) : commandItems.length === 0 ? (
            <div className="py-6 text-center text-[12.5px] text-[#94A3B8]">
              {query.trim()
                ? "未找到匹配的命令"
                : "当前 Agent 暂未返回可用命令"}
            </div>
          ) : (
            commandItems.map((cmd, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={cmd.name}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-ac-idx={idx}
                  onMouseEnter={() => onHoverIndex(idx)}
                  onClick={() => onSelect(idx)}
                  className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-center justify-between gap-3 transition ${
                    active ? "bg-[#EEF4FF]" : "hover:bg-[#F4F6FA]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`font-mono text-[13px] font-semibold shrink-0 ${
                          active ? "text-[#1D4ED8]" : "text-[#141518]"
                        }`}
                      >
                        /{cmd.name}
                      </span>
                      {cmd.inputHint && (
                        <span className="font-mono text-[11px] text-[#94A3B8] truncate">
                          {cmd.inputHint}
                        </span>
                      )}
                    </div>
                    {cmd.description && (
                      <div className="text-[11.5px] text-[#64748B] truncate mt-0.5 leading-snug">
                        {cmd.description}
                      </div>
                    )}
                  </div>
                </button>
              );
            })
          )
        ) : loadingFiles && fileItems.length === 0 ? (
          <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94A3B8]">
            <Loader2 size={13.5} className="animate-spin" />
            <span>正在检索工作区文件...</span>
          </div>
        ) : fileItems.length === 0 ? (
          <div className="py-6 text-center text-[12.5px] text-[#94A3B8]">
            未找到匹配的工作区文件
          </div>
        ) : (
          fileItems.map((entry, idx) => {
            const active = idx === activeIndex;
            const parentDir = getParentDirLabel(entry.relativePath);
            const sizeText =
              entry.kind === "directory"
                ? "目录"
                : formatCompactFileSize(entry.size);
            return (
              <button
                key={entry.relativePath}
                type="button"
                role="option"
                aria-selected={active}
                data-ac-idx={idx}
                onMouseEnter={() => onHoverIndex(idx)}
                onClick={() => onSelect(idx)}
                className={`w-full px-2.5 py-1.5 rounded-[9px] text-left flex items-center justify-between gap-2.5 transition ${
                  active ? "bg-[#EEF4FF]" : "hover:bg-[#F4F6FA]"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <FileTypeIconBox
                    name={entry.name}
                    isDir={entry.kind === "directory"}
                    boxClassName="w-7 h-7 rounded-[7px]"
                    iconSize={15.5}
                  />
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-[13px] font-medium truncate leading-tight ${
                        active ? "text-[#1D4ED8]" : "text-[#141518]"
                      }`}
                    >
                      {entry.name}
                    </div>
                    <div className="text-[11px] text-[#94A3B8] truncate mt-0.5 leading-tight">
                      {parentDir}
                    </div>
                  </div>
                </div>
                {sizeText && (
                  <span className="text-[11px] text-[#94A3B8] shrink-0 whitespace-nowrap">
                    {sizeText}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};

interface WorkspaceRefChipListProps {
  refs: ChatAttachment[];
  onRemove: (id: string) => void;
  compact?: boolean;
}

/**
 * Sleek Option-B workspace reference file cards rendered above the composer textarea.
 */
export const WorkspaceRefChipList: React.FC<WorkspaceRefChipListProps> = ({
  refs,
  onRemove,
  compact = false,
}) => {
  if (refs.length === 0) return null;
  return (
    <div className="px-4 pt-3 pb-0.5 flex flex-wrap items-center gap-2">
      {refs.map((att) => {
        const isDir = att.mimeType === "inode/directory";
        const parentDir = getParentDirLabel(att.path);
        return (
          <div
            key={att.id}
            title={att.path ?? att.name}
            className={`group relative flex items-center gap-2.5 ${
              compact ? "h-[46px] pl-2 pr-3" : "h-14 pl-2.5 pr-3.5"
            } rounded-[12px] bg-[#F8FAFC] border border-slate-900/[0.08] hover:border-slate-900/[0.15] max-w-[232px] transition`}
          >
            <FileTypeIconBox
              name={att.name}
              isDir={isDir}
              mimeType={att.mimeType}
              boxClassName={
                compact ? "w-8 h-8 rounded-[8px]" : "w-9 h-9 rounded-[9px]"
              }
              iconSize={compact ? 16 : 17.5}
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
              onClick={() => onRemove(att.id)}
              className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#141518] text-white shadow-sm inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-[#334155] transition"
            >
              <X size={11} strokeWidth={2.4} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
