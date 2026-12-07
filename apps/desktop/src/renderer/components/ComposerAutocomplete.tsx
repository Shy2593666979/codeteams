import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Folder,
  Layers,
  Loader2,
  Sparkles,
  Terminal,
  Users,
  X,
} from "lucide-react";
import type {
  AgentWithStatus,
  ChatAttachment,
  SessionAvailableCommand,
  WorkflowRecord,
  WorkspaceSearchEntry,
} from "@codeteams/shared";
import { rpc } from "../lib/bridge";
import { tr as trStatic, useTr } from "../lib/i18n";
import { AgentLogo } from "./AgentLogo";
import { FileTypeIconBox } from "./FileTypeIcon";
import { getTeamMode, summarizeTeamRoles } from "../lib/team-presets";

export interface ComposerTriggerMatch {
  trigger: "/" | "@";
  query: string;
  startIdx: number;
  endIdx: number;
}

export type ComposerMentionOption =
  | {
      kind: "team_autonomous";
      key: string;
      token: string;
      label: string;
      description: string;
    }
  | {
      kind: "workflow";
      key: string;
      token: string;
      workflow: WorkflowRecord;
      modeLabel: string;
      summary: string;
    }
  | {
      kind: "agent";
      key: string;
      token: string;
      agent: AgentWithStatus;
    }
  | {
      kind: "file";
      key: string;
      entry: WorkspaceSearchEntry;
    };

export interface MatchedMentionChip {
  kind: "team_autonomous" | "workflow" | "agent";
  rawToken: string; // e.g. "@Antigravity" or "@agy"
  displayName: string;
  subtitle: string;
  agentId?: string;
  workflowId?: string;
}

/**
 * Generates a space-free, readable `@` mention token inserted when selecting a ready agent.
 */
export function getAgentMentionToken(agent: AgentWithStatus): string {
  const cleanName = agent.name.replace(/\s+/g, "");
  if (cleanName) return cleanName;
  return agent.id;
}

/**
 * Returns all searchable aliases for an agent so typing `@agy`, `@cc`, `@codex`,
 * `@codebuddy`, `@workbuddy`, etc. immediately matches the official agent entry.
 */
export function getAgentSearchAliases(agent: AgentWithStatus): string[] {
  const id = agent.id.toLowerCase();
  const name = agent.name.toLowerCase();
  const aliases = new Set<string>([
    id,
    name,
    name.replace(/\s+/g, ""),
    agent.vendor.toLowerCase(),
  ]);
  if (id.includes("antigravity") || name.includes("antigravity")) {
    aliases.add("agy");
    aliases.add("antigravity");
  }
  if (id.includes("codex") || name.includes("codex")) {
    aliases.add("codex");
    aliases.add("openai");
  }
  if (id.includes("claude") || name.includes("claude")) {
    aliases.add("cc");
    aliases.add("claude");
    aliases.add("claudecode");
    aliases.add("claude-code");
  }
  if (
    id.includes("workbuddy") ||
    id.includes("codebuddy") ||
    name.includes("workbuddy") ||
    name.includes("codebuddy")
  ) {
    aliases.add("codebuddy");
    aliases.add("workbuddy");
    aliases.add("wb");
    aliases.add("cb");
  }
  if (id.includes("cursor") || name.includes("cursor")) {
    aliases.add("cursor");
  }
  if (id.includes("gemini") || name.includes("gemini")) {
    aliases.add("gemini");
    aliases.add("gemini-cli");
  }
  return [...aliases];
}

/**
 * Resolves all recognized `@team`, `@WorkflowName`, and `@AgentAlias` tokens inside text
 * for inline highlighting and interactive hover chips.
 */
export function extractMatchedMentions(
  text: string,
  readyAgents: AgentWithStatus[],
  workflows: WorkflowRecord[]
): MatchedMentionChip[] {
  if (!text.includes("@")) return [];
  const results: MatchedMentionChip[] = [];
  const seen = new Set<string>();

  const matches = text.matchAll(/(?:^|[\s，,、；;。：:（(\[【])(@[^\s@，,、；;。：:）)\]】]+)/g);
  for (const m of matches) {
    const rawToken = m[1]!;
    const body = rawToken.slice(1).toLowerCase();
    if (!body) continue;

    if (body === "team") {
      if (!seen.has("team")) {
        seen.add("team");
        results.push({
          kind: "team_autonomous",
          rawToken,
          displayName: trStatic("团队自主协作", "Autonomous Team"),
          subtitle: trStatic("目标驱动 · 负责人规划调度", "Goal-driven · Lead plans and dispatches"),
        });
      }
      continue;
    }

    const wfHit = workflows.find(
      (wf) =>
        wf.name.toLowerCase() === body ||
        wf.name.replace(/\s+/g, "").toLowerCase() === body
    );
    if (wfHit) {
      const k = `wf:${wfHit.id}`;
      if (!seen.has(k)) {
        seen.add(k);
        results.push({
          kind: "workflow",
          rawToken,
          displayName: wfHit.name,
          subtitle:
            getTeamMode(wfHit.definition) === "fixed_flow"
              ? trStatic("固定流程编排", "Fixed workflow")
              : trStatic("负责人调度团队", "Lead-coordinated team"),
          workflowId: wfHit.id,
        });
      }
      continue;
    }

    const agentHit = readyAgents.find((a) =>
      getAgentSearchAliases(a).includes(body)
    );
    if (agentHit) {
      const k = `agent:${agentHit.id}`;
      if (!seen.has(k)) {
        seen.add(k);
        results.push({
          kind: "agent",
          rawToken,
          displayName: agentHit.name,
          subtitle: agentHit.vendor,
          agentId: agentHit.id,
        });
      }
    }
  }
  return results;
}

/**
 * Detects an active `/` slash command or `@` mention right before the caret.
 * Only activates at the beginning of input or immediately after whitespace so URLs
 * (`https://...`) and emails (`name@domain.com`) never accidentally open the menu.
 */
export function detectComposerTrigger(
  text: string,
  caretPos: number
): ComposerTriggerMatch | null {
  const safeCaret = Math.max(0, Math.min(caretPos, text.length));
  const before = text.slice(0, safeCaret);
  const match = before.match(/(?:^|[\s，,、；;。：:（(\[【])([/@])([^\s，,、；;。：:）)\]】]*)$/);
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
  return idx > 0 ? normalized.slice(0, idx) : trStatic("项目根目录", "Project root");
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
  teamMode?: boolean;
  readyAgents?: AgentWithStatus[];
  workflows?: WorkflowRecord[];
  onTriggerSlashEmpty?: () => void;
  onSelectWorkspaceEntry: (entry: WorkspaceSearchEntry) => void;
  onSelectWorkflow?: (workflow: WorkflowRecord) => void;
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
  teamMode = false,
  readyAgents = [],
  workflows = [],
  onTriggerSlashEmpty,
  onSelectWorkspaceEntry,
  onSelectWorkflow,
}: UseComposerAutocompleteParams) {
  const tr = useTr();
  const isEn = tr("0", "1") === "1";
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

  useEffect(() => {
    if (match?.trigger !== "/") {
      requestedSlashRefreshRef.current = false;
      return;
    }
    if (
      commands.length === 0 &&
      !loadingCommands &&
      !requestedSlashRefreshRef.current
    ) {
      requestedSlashRefreshRef.current = true;
      onTriggerSlashEmpty?.();
    }
  }, [match?.trigger, commands.length, loadingCommands, onTriggerSlashEmpty]);

  useEffect(() => {
    if (match?.trigger !== "@" || !projectId) {
      setFileItems([]);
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
          limit: teamMode ? 12 : 30,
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
  }, [match?.trigger, match?.query, projectId, teamMode]);

  const mentionOptions = useMemo<ComposerMentionOption[]>(() => {
    if (match?.trigger !== "@") return [];
    const q = match.query.trim().toLowerCase();
    const list: ComposerMentionOption[] = [];

    if (teamMode) {
      // Section 1: Team Collaboration & Saved Workflows
      if (
        !q ||
        "team".includes(q) ||
        "autonomous".includes(q) ||
        "团队".includes(q) ||
        "协作".includes(q) ||
        "目标".includes(q)
      ) {
        list.push({
          kind: "team_autonomous",
          key: "team-autonomous",
          token: "team",
          label: tr("团队自主协作", "Autonomous Team"),
          description: tr(
            "目标驱动：负责人制定计划与验收标准，按需调度成员协同完成",
            "Goal-driven: Lead plans and sets criteria, dispatching members as needed"
          ),
        });
      }

      const nameMap = new Map(readyAgents.map((a) => [a.id, a.name]));
      const agentNameOf = (id: string) => nameMap.get(id) ?? id;

      for (const wf of workflows) {
        const cleanToken = wf.name.replace(/\s+/g, "");
        const desc = wf.definition.description ?? "";
        if (
          !q ||
          wf.name.toLowerCase().includes(q) ||
          cleanToken.toLowerCase().includes(q) ||
          desc.toLowerCase().includes(q) ||
          "workflow".includes(q) ||
          "工作流".includes(q) ||
          "编排".includes(q)
        ) {
          const wfMode = getTeamMode(wf.definition);
          list.push({
            kind: "workflow",
            key: `wf:${wf.id}`,
            token: cleanToken,
            workflow: wf,
            modeLabel:
              wfMode === "fixed_flow"
                ? tr("固定流程", "Fixed Flow")
                : tr("负责人调度", "Lead-Coordinated"),
            summary:
              desc ||
              summarizeTeamRoles(wf.definition, agentNameOf) ||
              tr("已配置团队工作流", "Configured team workflow"),
          });
        }
      }

      // Section 2: Ready Agents ONLY — matched by full name, id, vendor, AND aliases (@agy, @codex, @cc, @codebuddy...)
      for (const agent of readyAgents) {
        const token = getAgentMentionToken(agent);
        const aliases = getAgentSearchAliases(agent);
        if (!q || aliases.some((al) => al.includes(q))) {
          list.push({
            kind: "agent",
            key: `agent:${agent.id}`,
            token,
            agent,
          });
        }
      }
    }

    for (const entry of fileItems) {
      list.push({
        kind: "file",
        key: `file:${entry.relativePath}`,
        entry,
      });
    }

    return list;
  }, [match?.trigger, match?.query, teamMode, workflows, readyAgents, fileItems, isEn]);

  const itemCount =
    match?.trigger === "/"
      ? filteredCommands.length
      : match?.trigger === "@"
        ? mentionOptions.length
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
      if (
        detected.trigger === "@" &&
        (!enableMention || (!teamMode && !projectId))
      ) {
        setMatch(null);
        return;
      }
      setMatch(detected);
    },
    [enableSlash, enableMention, teamMode, projectId]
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
        const opt = mentionOptions[idx];
        if (!opt) return;

        if (opt.kind === "file") {
          const needsSpace =
            before.length > 0 &&
            after.length > 0 &&
            !/\s$/.test(before) &&
            !/^\s/.test(after);
          const trimmedBefore = before.replace(/[ \t]+$/, (ws) =>
            after.length === 0 ? "" : ws.slice(0, 1)
          );
          const nextText =
            trimmedBefore +
            (needsSpace ? " " : "") +
            after.replace(/^[ \t]+/, "");
          setText(nextText);
          onSelectWorkspaceEntry(opt.entry);
          setMatch(null);
          requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              const pos = trimmedBefore.length + (needsSpace ? 1 : 0);
              el.setSelectionRange(pos, pos);
            }
          });
          return;
        }

        const inserted = `@${opt.token} `;
        const nextText = before + inserted + after.replace(/^\s+/, "");
        setText(nextText);
        if (opt.kind === "workflow") {
          onSelectWorkflow?.(opt.workflow);
        }
        setMatch(null);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            const pos = before.length + inserted.length;
            el.setSelectionRange(pos, pos);
          }
        });
      }
    },
    [
      match,
      text,
      filteredCommands,
      mentionOptions,
      setText,
      textareaRef,
      onSelectWorkspaceEntry,
      onSelectWorkflow,
    ]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (e.nativeEvent.isComposing) return false;

      // Atomic deletion for recognized `@agent` / `@workflow` / `@team` tokens in Team Mode
      if (
        teamMode &&
        (e.key === "Backspace" || e.key === "Delete") &&
        text.includes("@")
      ) {
        const el = e.currentTarget;
        const selStart = el.selectionStart ?? text.length;
        const selEnd = el.selectionEnd ?? selStart;
        if (selStart === selEnd) {
          const matched = extractMatchedMentions(text, readyAgents, workflows);
          if (matched.length > 0) {
            const tokenSet = new Set(
              matched.map((m) => m.rawToken.toLowerCase())
            );
            const regex =
              /(^|[\s，,、；;。：:（(\[【])(@[^\s@，,、；;。：:）)\]】]+)/g;
            for (const m of text.matchAll(regex)) {
              const prefix = m[1] ?? "";
              const token = m[2]!;
              if (!tokenSet.has(token.toLowerCase())) continue;
              const start = (m.index ?? 0) + prefix.length;
              const end = start + token.length;

              let deleteFrom: number | null = null;
              let deleteTo: number | null = null;
              if (e.key === "Backspace") {
                if (selStart > start && selStart <= end) {
                  deleteFrom = start;
                  deleteTo = end;
                } else if (selStart === end + 1 && text[end] === " ") {
                  deleteFrom = start;
                  deleteTo = end + 1;
                }
              } else if (e.key === "Delete") {
                if (selStart >= start && selStart < end) {
                  deleteFrom = start;
                  deleteTo = text[end] === " " ? end + 1 : end;
                }
              }

              if (deleteFrom !== null && deleteTo !== null) {
                e.preventDefault();
                const nextText = text.slice(0, deleteFrom) + text.slice(deleteTo);
                setText(nextText);
                setMatch(null);
                const nextPos = deleteFrom;
                requestAnimationFrame(() => {
                  const node = textareaRef.current;
                  if (node) {
                    node.focus();
                    node.setSelectionRange(nextPos, nextPos);
                  }
                });
                return true;
              }
            }
          }
        }
      }

      if (!match) return false;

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
    [
      teamMode,
      text,
      readyAgents,
      workflows,
      setText,
      textareaRef,
      match,
      itemCount,
      activeIndex,
      selectItem,
    ]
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
    mentionOptions,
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
  teamMode?: boolean;
  activeIndex: number;
  onHoverIndex: (idx: number) => void;
  commandItems: SessionAvailableCommand[];
  fileItems: WorkspaceSearchEntry[];
  mentionOptions?: ComposerMentionOption[];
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
  teamMode = false,
  activeIndex,
  onHoverIndex,
  commandItems,
  fileItems,
  mentionOptions,
  loadingCommands = false,
  loadingFiles,
  onSelect,
}) => {
  const tr = useTr();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-ac-idx="${activeIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, trigger]);

  if (!open || !trigger) return null;

  const resolvedMentions: ComposerMentionOption[] =
    mentionOptions ??
    fileItems.map((entry) => ({
      kind: "file" as const,
      key: `file:${entry.relativePath}`,
      entry,
    }));

  const sectionTitleOf = (kind: ComposerMentionOption["kind"]) => {
    if (kind === "team_autonomous" || kind === "workflow") {
      return tr("团队协作与工作流编排", "Team Collaboration & Workflows");
    }
    if (kind === "agent") return tr("已就绪智能体", "Ready Agents");
    return tr("项目文件", "Project Files");
  };

  return (
    <div
      role="listbox"
      aria-label={
        trigger === "/"
          ? tr("命令", "Commands")
          : teamMode
            ? tr("团队协作、智能体与文件", "Team collaboration, agents, and files")
            : tr("引用项目文件", "Reference project files")
      }
      onMouseDown={(e) => {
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
              <span>{tr("命令", "Commands")}{agentName ? ` · ${agentName}` : ""}</span>
            </>
          ) : teamMode ? (
            <>
              <Users size={12.5} className="text-[#141518]" />
              <span>{tr("团队协作 · 已就绪智能体 · 项目文件", "Teams · Ready Agents · Project Files")}</span>
            </>
          ) : (
            <>
              <Folder size={12.5} className="text-[#2563EB]" />
              <span>{tr("引用项目文件", "Reference Project Files")}</span>
            </>
          )}
        </span>
        <span className="text-[11px] text-[#94A3B8] hidden sm:inline">
          {tr("↑↓ 切换 · Enter 确认 · Esc 关闭", "↑↓ Navigate · Enter Select · Esc Close")}
        </span>
      </div>

      {/* Scrollable Option List */}
      <div
        ref={listRef}
        className="max-h-[min(252px,38vh)] overflow-y-auto p-1.5 space-y-0.5"
      >
        {trigger === "/" ? (
          loadingCommands && commandItems.length === 0 ? (
            <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94A3B8]">
              <Loader2 size={13.5} className="animate-spin" />
              <span>{tr("正在获取可用命令...", "Loading available commands...")}</span>
            </div>
          ) : commandItems.length === 0 ? (
            <div className="py-6 text-center text-[12.5px] text-[#94A3B8]">
              {query.trim()
                ? tr("未找到匹配的命令", "No matching commands found")
                : tr("当前 Agent 暂未返回可用命令", "No available commands from this agent yet")}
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
        ) : resolvedMentions.length === 0 ? (
          loadingFiles ? (
            <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94A3B8]">
              <Loader2 size={13.5} className="animate-spin" />
              <span>{tr("正在检索工作区文件...", "Searching workspace files...")}</span>
            </div>
          ) : (
            <div className="py-6 text-center text-[12.5px] text-[#94A3B8]">
              {teamMode
                ? tr("未找到匹配的团队工作流、已就绪智能体或文件", "No matching team workflows, ready agents, or files")
                : tr("未找到匹配的工作区文件", "No matching workspace files")}
            </div>
          )
        ) : (
          resolvedMentions.map((opt, idx) => {
            const active = idx === activeIndex;
            const curGroup = sectionTitleOf(opt.kind);
            const prevGroup =
              idx > 0 ? sectionTitleOf(resolvedMentions[idx - 1]!.kind) : null;
            const showGroupHeader = teamMode && curGroup !== prevGroup;

            return (
              <React.Fragment key={opt.key}>
                {showGroupHeader && (
                  <div
                    className={`px-2.5 pt-2 pb-1 text-[10.5px] font-semibold tracking-wide text-[#94A3B8] ${
                      idx > 0 ? "mt-1 border-t border-slate-900/[0.06]" : ""
                    }`}
                  >
                    {curGroup}
                  </div>
                )}

                {opt.kind === "team_autonomous" && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-ac-idx={idx}
                    onMouseEnter={() => onHoverIndex(idx)}
                    onClick={() => onSelect(idx)}
                    className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-center justify-between gap-2.5 transition ${
                      active ? "bg-[#EEF4FF]" : "hover:bg-[#F4F6FA]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="w-7 h-7 rounded-[7px] bg-[#141518] text-white inline-flex items-center justify-center shrink-0">
                        <Sparkles size={14} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-[13px] font-semibold truncate leading-tight ${
                            active ? "text-[#1D4ED8]" : "text-[#141518]"
                          }`}
                        >
                          {opt.label}
                        </div>
                        <div className="text-[11px] text-[#64748B] truncate mt-0.5 leading-tight">
                          {opt.description}
                        </div>
                      </div>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-[#EEF2FF] text-[#4338CA] text-[10.5px] font-medium shrink-0">
                      {tr("目标驱动", "Goal-driven")}
                    </span>
                  </button>
                )}

                {opt.kind === "workflow" && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-ac-idx={idx}
                    onMouseEnter={() => onHoverIndex(idx)}
                    onClick={() => onSelect(idx)}
                    className={`w-full px-2.5 py-2 rounded-[9px] text-left flex items-center justify-between gap-2.5 transition ${
                      active ? "bg-[#EEF4FF]" : "hover:bg-[#F4F6FA]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="w-7 h-7 rounded-[7px] bg-[#F1F5F9] text-[#334155] inline-flex items-center justify-center shrink-0">
                        <Layers size={14.5} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-[13px] font-semibold truncate leading-tight ${
                            active ? "text-[#1D4ED8]" : "text-[#141518]"
                          }`}
                        >
                          {opt.workflow.name}
                        </div>
                        <div className="text-[11px] text-[#64748B] truncate mt-0.5 leading-tight">
                          {opt.summary}
                        </div>
                      </div>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-slate-900/[0.05] text-[#52525B] text-[10.5px] font-medium shrink-0">
                      {opt.modeLabel}
                    </span>
                  </button>
                )}

                {opt.kind === "agent" && (
                  <button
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
                      <span className="w-7 h-7 rounded-[7px] bg-[#F4F5F8] inline-flex items-center justify-center shrink-0">
                        <AgentLogo
                          agentId={opt.agent.id}
                          name={opt.agent.name}
                          size={17}
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        {/* Line 1: Full official Agent name (NO @ prefix) */}
                        <div
                          className={`text-[13px] font-semibold truncate leading-tight ${
                            active ? "text-[#1D4ED8]" : "text-[#141518]"
                          }`}
                        >
                          {opt.agent.name}
                        </div>
                        {/* Line 2: Company / Vendor name */}
                        <div className="text-[11px] text-[#94A3B8] truncate mt-0.5 leading-tight">
                          {opt.agent.vendor}
                        </div>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#ECFDF5] text-[#15803D] text-[10.5px] font-medium shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />
                      {tr("已就绪", "Ready")}
                    </span>
                  </button>
                )}

                {opt.kind === "file" && (
                  <button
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
                        name={opt.entry.name}
                        isDir={opt.entry.kind === "directory"}
                        boxClassName="w-7 h-7 rounded-[7px]"
                        iconSize={15.5}
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-[13px] font-medium truncate leading-tight ${
                            active ? "text-[#1D4ED8]" : "text-[#141518]"
                          }`}
                        >
                          {opt.entry.name}
                        </div>
                        <div className="text-[11px] text-[#94A3B8] truncate mt-0.5 leading-tight">
                          {getParentDirLabel(opt.entry.relativePath)}
                        </div>
                      </div>
                    </div>
                    {opt.entry.kind === "directory" ? (
                      <span className="text-[11px] text-[#94A3B8] shrink-0 whitespace-nowrap">
                        {tr("目录", "Folder")}
                      </span>
                    ) : formatCompactFileSize(opt.entry.size) ? (
                      <span className="text-[11px] text-[#94A3B8] shrink-0 whitespace-nowrap">
                        {formatCompactFileSize(opt.entry.size)}
                      </span>
                    ) : null}
                  </button>
                )}
              </React.Fragment>
            );
          })
        )}
      </div>
    </div>
  );
};

/**
 * Hit-tests mouse coordinates over a native `<textarea>` against highlighted `@mention`
 * pills rendered in `MentionHighlightBackdrop`, turning the cursor into a pointer hand
 * and highlighting the hovered inline pill without breaking native IME or text editing.
 */
export function useMentionBackdropHover(enabled: boolean) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const [hoveredMentionIdx, setHoveredMentionIdx] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) {
      setHoveredMentionIdx(null);
    }
  }, [enabled]);

  const handleTextareaMouseMove = useCallback(
    (e: React.MouseEvent<HTMLTextAreaElement>) => {
      if (!enabled || !backdropRef.current) {
        setHoveredMentionIdx((prev) => (prev === null ? prev : null));
        return;
      }
      const x = e.clientX;
      const y = e.clientY;
      const pad = 3;
      const nodes = backdropRef.current.querySelectorAll<HTMLElement>(
        "[data-mention-idx]"
      );
      let hit: number | null = null;
      for (const el of nodes) {
        const rects = el.getClientRects();
        for (let i = 0; i < rects.length; i += 1) {
          const r = rects[i]!;
          if (
            x >= r.left - pad &&
            x <= r.right + pad &&
            y >= r.top - pad &&
            y <= r.bottom + pad
          ) {
            const parsed = Number(el.dataset.mentionIdx);
            hit = Number.isNaN(parsed) ? null : parsed;
            break;
          }
        }
        if (hit !== null) break;
      }
      setHoveredMentionIdx((prev) => (prev === hit ? prev : hit));
    },
    [enabled]
  );

  const handleTextareaMouseLeave = useCallback(() => {
    setHoveredMentionIdx((prev) => (prev === null ? prev : null));
  }, []);

  const resetHover = useCallback(() => {
    setHoveredMentionIdx(null);
  }, []);

  return {
    backdropRef,
    hoveredMentionIdx,
    handleTextareaMouseMove,
    handleTextareaMouseLeave,
    resetHover,
  };
}

/**
 * Synchronized inline Markdown-pill highlight backdrop for `@agent` / `@workflow` / `@team`
 * tokens inside a native `<textarea>` (preserves native IME, selection, and caret 100%).
 */
export const MentionHighlightBackdrop: React.FC<{
  backdropRef?: React.RefObject<HTMLDivElement | null>;
  text: string;
  scrollTop: number;
  highlightTokens: Set<string>;
  hoveredIndex?: number | null;
  className: string;
}> = ({
  backdropRef,
  text,
  scrollTop,
  highlightTokens,
  hoveredIndex = null,
  className,
}) => {
  const parts = useMemo(() => {
    if (!text || highlightTokens.size === 0) {
      return [{ text, highlighted: false }];
    }
    const out: Array<{ text: string; highlighted: boolean }> = [];
    const regex = /(^|[\s，,、；;。：:（(\[【])(@[^\s@，,、；;。：:）)\]】]+)/g;
    let lastIdx = 0;
    for (const m of text.matchAll(regex)) {
      const prefix = m[1] ?? "";
      const token = m[2]!;
      const tokenStart = (m.index ?? 0) + prefix.length;
      if (tokenStart > lastIdx) {
        out.push({ text: text.slice(lastIdx, tokenStart), highlighted: false });
      }
      out.push({
        text: token,
        highlighted: highlightTokens.has(token.toLowerCase()),
      });
      lastIdx = tokenStart + token.length;
    }
    if (lastIdx < text.length) {
      out.push({ text: text.slice(lastIdx), highlighted: false });
    }
    return out;
  }, [text, highlightTokens]);

  return (
    <div
      ref={backdropRef}
      data-mention-backdrop
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words font-[inherit] ${className}`}
    >
      <div style={{ transform: `translateY(${-scrollTop}px)` }}>
        {parts.map((part, idx) =>
          part.highlighted ? (
            <span
              key={idx}
              data-mention-idx={idx}
              data-mention-hovered={hoveredIndex === idx ? "true" : "false"}
              className="ct-inline-mention"
            >
              {part.text}
            </span>
          ) : (
            <React.Fragment key={idx}>{part.text}</React.Fragment>
          )
        )}
        {/* Trailing space prevents height collapse on trailing newline */}
        {text.endsWith("\n") ? " " : null}
      </div>
    </div>
  );
};

/**
 * Renders sent chat message text with clean inline `@agent` / `@workflow` / `@team`
 * mention highlighting matching the composer.
 */
export const HighlightedMentionText: React.FC<{
  text: string;
  agents: AgentWithStatus[];
  workflows: WorkflowRecord[];
}> = ({ text, agents, workflows }) => {
  const parts = useMemo(() => {
    if (!text || !text.includes("@")) {
      return [{ text, highlighted: false }];
    }
    const matched = extractMatchedMentions(text, agents, workflows);
    if (matched.length === 0) {
      return [{ text, highlighted: false }];
    }
    const tokenSet = new Set(matched.map((m) => m.rawToken.toLowerCase()));
    const out: Array<{ text: string; highlighted: boolean }> = [];
    const regex = /(^|[\s，,、；;。：:（(\[【])(@[^\s@，,、；;。：:）)\]】]+)/g;
    let lastIdx = 0;
    for (const m of text.matchAll(regex)) {
      const prefix = m[1] ?? "";
      const token = m[2]!;
      const tokenStart = (m.index ?? 0) + prefix.length;
      if (tokenStart > lastIdx) {
        out.push({ text: text.slice(lastIdx, tokenStart), highlighted: false });
      }
      out.push({
        text: token,
        highlighted: tokenSet.has(token.toLowerCase()),
      });
      lastIdx = tokenStart + token.length;
    }
    if (lastIdx < text.length) {
      out.push({ text: text.slice(lastIdx), highlighted: false });
    }
    return out;
  }, [text, agents, workflows]);

  return (
    <>
      {parts.map((part, idx) =>
        part.highlighted ? (
          <span
            key={idx}
            className="ct-inline-mention"
          >
            {part.text}
          </span>
        ) : (
          <React.Fragment key={idx}>{part.text}</React.Fragment>
        )
      )}
    </>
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
  const tr = useTr();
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
              aria-label={tr(`移除 ${att.name}`, `Remove ${att.name}`)}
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
