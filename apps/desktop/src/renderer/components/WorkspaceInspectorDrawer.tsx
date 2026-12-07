import { WorkspaceIcon } from "./WorkspaceIcon";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  File,
  FileDiff,
  Files,
  Package,
  Plus,
  FolderTree,
  GitCompareArrows,
  PackageOpen,
  PanelsTopLeft,
  Folder,
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelRightClose,
  RefreshCw,
  Search,
  SquareTerminal,
  X,
} from "lucide-react";
import type {
  Artifact,
  ControlActionKind,
  TeamRunSnapshot,
  WorkspaceFilePreview,
  WorkspaceGitDiff,
  WorkspaceStatus,
  WorkspaceTreeEntry,
} from "@codeteams/shared";
import { getBridge, rpc } from "../lib/bridge";
import { useTr } from "../lib/i18n";
import { GitDiffPanel, GitDiffViewer } from "./GitDiffPanel";
import { WorkspaceTerminalPanel } from "./WorkspaceTerminalPanel";
import { TurnReviewPanel } from "./TurnReviewPanel";
import { OutputMediaPreview } from "./OutputMediaPreview";
import { isOutputAsset, type TurnReview, type TurnOutputAsset } from "../lib/turn-output";
import { WorkspaceNewTab } from "./WorkspaceNewTab";
import { FileTypeIconBox } from "./FileTypeIcon";
import { WorkspaceOutputsPanel } from "./WorkspaceOutputsPanel";
import { WorkspaceTeamFlow } from "./WorkspaceTeamFlow";
export { GitDiffViewer };

export type InspectorDrawerTab = "files" | "terminal" | "diff" | "outputs" | "team";

export function getGitStatusBadgeStyle(status: string): {
  label: string;
  className: string;
  textColor: string;
} {
  const s = status.trim().toUpperCase();
  if (s === "??" || s === "A") {
    return {
      label: s === "??" ? "U" : "A",
      className: "bg-[#DCFCE7] text-[#15803D]",
      textColor: "text-[#059669]",
    };
  }
  if (s === "D") {
    return {
      label: "D",
      className: "bg-[#FEE2E2] text-[#DC2626]",
      textColor: "text-[#DC2626]",
    };
  }
  if (s === "R") {
    return {
      label: "R",
      className: "bg-[#F3E8FF] text-[#7C3AED]",
      textColor: "text-[#7C3AED]",
    };
  }
  return {
    label: s || "M",
    className: "bg-[#DBEAFE] text-[#1D4ED8]",
    textColor: "text-[#D97706]",
  };
}

const CODE_KEYWORDS = new Set([
  "import", "export", "from", "default", "as", "const", "let", "var",
  "function", "return", "if", "else", "for", "while", "switch", "case",
  "break", "continue", "try", "catch", "finally", "throw", "new", "async",
  "await", "class", "extends", "implements", "interface", "type", "enum",
  "public", "private", "protected", "readonly", "static", "void", "null",
  "undefined", "true", "false", "def", "None", "True", "False", "elif",
  "pass", "with", "yield", "lambda", "struct", "fn", "pub", "impl", "use",
  "match", "mut", "package", "func", "go", "defer", "select", "chan",
]);

function renderLightSyntaxLine(line: string, fileName: string): React.ReactNode {
  if (!line) return " ";
  if (line.length > 600) return line;
  const lower = fileName.toLowerCase();
  const isHashCommentLang =
    lower.endsWith(".py") ||
    lower.endsWith(".sh") ||
    lower.endsWith(".bash") ||
    lower.endsWith(".yml") ||
    lower.endsWith(".yaml") ||
    lower.endsWith(".toml") ||
    lower.endsWith(".env") ||
    lower.startsWith(".env.") ||
    lower === ".gitignore";
  const isJson = lower.endsWith(".json") || lower.endsWith(".jsonc");

  const tokenRe = isHashCommentLang
    ? /(#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(line.slice(lastIdx, match.index));
    }
    const tok = match[0];
    let cls = "";
    if (tok.startsWith("//") || tok.startsWith("/*") || (isHashCommentLang && tok.startsWith("#"))) {
      cls = "text-[#6A737D] italic";
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      const rest = line.slice(match.index + tok.length);
      cls = isJson && /^\s*:/.test(rest) ? "text-[#0550AE] font-medium" : "text-[#0369A1]";
    } else if (/^\d/.test(tok)) {
      cls = "text-[#0550AE]";
    } else if (CODE_KEYWORDS.has(tok)) {
      cls = "text-[#CF222E] font-medium";
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      cls = "text-[#7C3AED]";
    }
    nodes.push(cls ? <span key={key++} className={cls}>{tok}</span> : tok);
    lastIdx = match.index + tok.length;
  }
  if (lastIdx < line.length) {
    nodes.push(line.slice(lastIdx));
  }
  return nodes;
}

function formatCompactSize(bytes?: number): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface FileTreeBranchProps {
  projectId: string;
  canonicalPath?: string;
  relativePath: string;
  depth: number;
  selectedFilePath: string | null;
  filterQuery: string;
  onSelectFile: (relPath: string) => void;
  refreshToken: number;
  collapseSignal: number;
}

const FileTreeBranch: React.FC<FileTreeBranchProps> = ({
  projectId,
  canonicalPath,
  relativePath,
  depth,
  selectedFilePath,
  filterQuery,
  onSelectFile,
  refreshToken,
  collapseSignal,
}) => {
  const tr = useTr();
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (collapseSignal > 0) {
      setExpandedDirs({});
    }
  }, [collapseSignal]);

  const { data, isLoading } = useQuery<{
    entries: WorkspaceTreeEntry[];
    truncated: boolean;
  }>({
    queryKey: ["workspace-tree", projectId, relativePath, refreshToken],
    queryFn: () =>
      rpc("projects.listFiles", {
        projectId,
        ...(relativePath ? { relativePath } : {}),
      }),
    staleTime: 10_000,
  });

  const normalizedFilter = filterQuery.trim().toLowerCase();
  const entries = useMemo(() => {
    const raw = data?.entries ?? [];
    if (!normalizedFilter) return raw;
    return raw.filter(
      (e) =>
        e.kind === "dir" ||
        e.name.toLowerCase().includes(normalizedFilter) ||
        e.relativePath.toLowerCase().includes(normalizedFilter)
    );
  }, [data?.entries, normalizedFilter]);

  if (isLoading) {
    return (
      <div className="space-y-1.5 py-1.5 px-2">
        {[0, 1, 2].map((n) => (
          <div
            key={n}
            className="h-[22px] rounded-[6px] bg-slate-900/[0.04] animate-pulse"
            style={{ width: `${72 - n * 14}%` }}
          />
        ))}
      </div>
    );
  }

  if (entries.length === 0 && depth === 0) {
    return (
      <div className="py-8 text-center text-[12.5px] text-[#94A3B8]">
        {normalizedFilter ? tr("没有匹配的文件", "No matching files") : tr("当前目录为空", "This directory is empty")}
      </div>
    );
  }

  return (
    <div
      className={
        depth > 0
          ? "ml-[11px] pl-[5px] border-l border-slate-900/[0.07] space-y-[2px]"
          : "space-y-[2px]"
      }
    >
      {entries.map((entry) => {
        const isDir = entry.kind === "dir";
        const isOpen = Boolean(expandedDirs[entry.relativePath]);
        const isSelected = !isDir && selectedFilePath === entry.relativePath;

        return (
          <div key={entry.relativePath}>
            <div
              className={`ct-workspace-tree-row group relative pl-1 pr-2 rounded-[7px] flex items-center gap-1.5 transition ${
                isSelected
                  ? "bg-[#EFEFF2] text-[#141518] font-medium"
                  : "text-[#27272A] hover:bg-[#F4F4F5]"
              }`}
            >
              <button
                type="button"
                aria-expanded={isDir ? isOpen : undefined}
                onClick={() => {
                  if (isDir) {
                    setExpandedDirs((prev) => ({
                      ...prev,
                      [entry.relativePath]: !prev[entry.relativePath],
                    }));
                  } else {
                    onSelectFile(entry.relativePath);
                  }
                }}
                title={
                  !isDir && entry.size != null
                    ? `${entry.relativePath} (${formatCompactSize(entry.size)})`
                    : entry.relativePath
                }
                className="flex-1 min-w-0 h-full flex items-center gap-1.5 text-left"
              >
                {isDir ? (
                  <>
                    <span className="w-3.5 inline-flex items-center justify-center text-[#74747C] shrink-0">
                      {isOpen ? (
                        <ChevronDown size={14} strokeWidth={1.9} />
                      ) : (
                        <ChevronRight size={14} strokeWidth={1.9} />
                      )}
                    </span>
                    {isOpen ? (
                      <FolderOpen
                        size={16}
                        strokeWidth={1.6}
                        className="text-[#71717A] shrink-0"
                      />
                    ) : (
                      <Folder
                        size={16}
                        strokeWidth={1.6}
                        className="text-[#71717A] shrink-0"
                      />
                    )}
                  </>
                ) : (
                  <>
                    <span className="w-3.5 shrink-0" aria-hidden="true" />
                    <File
                      size={16}
                      strokeWidth={1.6}
                      className={
                        isSelected
                          ? "text-[#52525B] shrink-0"
                          : "text-[#71717A] shrink-0"
                      }
                    />
                  </>
                )}

                <span className="ct-workspace-tree-label truncate flex-1">
                  {entry.name}
                </span>
              </button>

              {/* Subtle Hover Action: Reveal in Explorer */}
              {canonicalPath && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const fullPath = `${canonicalPath.replace(/[\\/]+$/, "")}/${entry.relativePath}`;
                    void getBridge().openPathInExplorer(fullPath);
                  }}
                  title={tr("在资源管理器中定位", "Reveal in Explorer")}
                  aria-label={tr(`定位 ${entry.name}`, `Reveal ${entry.name}`)}
                  className="hidden group-hover:inline-flex w-5 h-5 items-center justify-center rounded-[5px] text-[#94A3B8] hover:text-[#141518] hover:bg-white transition shrink-0"
                >
                  <FolderOpen size={11.5} />
                </button>
              )}
            </div>

            {isDir && isOpen && (
              <FileTreeBranch
                projectId={projectId}
                canonicalPath={canonicalPath}
                relativePath={entry.relativePath}
                depth={depth + 1}
                selectedFilePath={selectedFilePath}
                filterQuery={filterQuery}
                onSelectFile={onSelectFile}
                refreshToken={refreshToken}
                collapseSignal={collapseSignal}
              />
            )}
          </div>
        );
      })}
      {data?.truncated && (
        <div className="py-1.5 pl-6 text-[11.5px] text-[#94A3B8]">
          {tr("仅展示前 250 项…", "Showing first 250 items...")}
        </div>
      )}
    </div>
  );
};

interface WorkspaceInspectorDrawerProps {
  turnReview?: TurnReview | null;
  onCloseTurnReview?: () => void;
  integratedHeader?: boolean;
  onCompactChange?: (compact: boolean) => void;
  projectId: string;
  projectName?: string;
  projectPath?: string;
  tab: InspectorDrawerTab;
  onTabChange: (tab: InspectorDrawerTab) => void;
  onClose: () => void;
  wsStatus?: WorkspaceStatus;
  artifacts?: Artifact[];
  outputAssets?: TurnOutputAsset[];
  externalSelectedFile?: { path: string; seq: number } | null;
  externalFocusedDiffFile?: { path: string; seq: number } | null;
  activityHint?: string | null;
  teamRuns?: TeamRunSnapshot[];
  teamRunId?: string;
  onTeamRunChange?: (id: string) => void;
  onTeamControl?: (id: string, action: ControlActionKind) => Promise<void>;
  hasTeamReply?: (runId: string, taskId: string) => boolean;
  onViewTeamReply?: (runId: string, taskId: string) => void;
}

export const WorkspaceInspectorDrawer: React.FC<
  WorkspaceInspectorDrawerProps
> = ({
  turnReview,
  onCloseTurnReview,
  integratedHeader = false,
  onCompactChange,
  projectId,
  projectName,
  projectPath,
  tab,
  onTabChange,
  onClose,
  wsStatus,
  artifacts = [],
  outputAssets = [],
  externalSelectedFile,
  externalFocusedDiffFile,
  activityHint,
  teamRuns = [],
  teamRunId,
  onTeamRunChange,
  onTeamControl,
  hasTeamReply,
  onViewTeamReply,
}) => {
  const tr = useTr();
  const toolLabels: Record<InspectorDrawerTab, string> = {
    files: tr("文件夹", "Files"),
    terminal: tr("终端", "Terminal"),
    diff: tr("差异", "Diff"),
    outputs: tr("产物", "Outputs"),
    team: tr("协作", "Team"),
  };
  const queryClient = useQueryClient();
  const [expandedWidth, setExpandedWidth] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [folderOpen, setFolderOpen] = useState(true);
  const [openedFiles, setOpenedFiles] = useState<string[]>([]);
  const [openedTools, setOpenedTools] = useState<InspectorDrawerTab[]>([]);
  const [newTabOpen, setNewTabOpen] = useState(false);
  const compact = tab === "files" && !selectedFile && !newTabOpen;
  useLayoutEffect(() => { onCompactChange?.(compact); }, [compact, onCompactChange]);
  const workspaceTabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    workspaceTabsRef.current?.querySelector<HTMLElement>("[data-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedFile, tab, newTabOpen, openedFiles.length, openedTools.length]);
  const openFile = (path: string) => { setOpenedFiles(files => files.includes(path) ? files : [...files, path]); setSelectedFile(path); setNewTabOpen(false); onTabChange("files"); };
  const closeWorkspaceTab = (kind: "folder" | "file" | "tool" | "new", key?: string) => {
    const files = kind === "file" ? openedFiles.filter(path => path !== key) : openedFiles;
    const tools = kind === "tool" ? openedTools.filter(tool => tool !== key) : openedTools;
    const folder = kind === "folder" ? false : folderOpen;
    const fresh = kind === "new" ? false : newTabOpen;
    setOpenedFiles(files);
    setOpenedTools(tools);
    setFolderOpen(folder);
    setNewTabOpen(fresh);
    if (!folder && !files.length && !tools.length && !fresh) { onClose(); return; }
    const active = kind === "new" || (!newTabOpen && (
      kind === "folder" && tab === "files" && !selectedFile ||
      kind === "file" && tab === "files" && selectedFile === key ||
      kind === "tool" && tab === key
    ));
    if (!active) return;
    if (files.length) openFile(files.at(-1)!);
    else if (tools.length) { setSelectedFile(null); onTabChange(tools.at(-1)!); }
    else if (folder) { setSelectedFile(null); onTabChange("files"); }
  };
  const [treeFilter, setTreeFilter] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [terminalActivated, setTerminalActivated] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [collapseSignal, setCollapseSignal] = useState(0);
  const [copiedKey, setCopiedKey] = useState<"path" | "code" | null>(null);

  useEffect(() => {
    setSelectedFile(null);
    setFolderOpen(true);
    setOpenedFiles([]);
    setOpenedTools([]);
    setTreeFilter("");
    setSearchOpen(false);
    setTerminalActivated(false);
  }, [projectId]);
  useEffect(() => { if (tab !== "files") { setOpenedTools(tabs => tabs.includes(tab) ? tabs : [...tabs, tab]); setNewTabOpen(false); } }, [projectId, tab]);

  useEffect(() => {
    if (!teamRuns.length) setOpenedTools(tabs => tabs.includes("team") ? tabs.filter(item => item !== "team") : tabs);
  }, [teamRuns.length]);

  useEffect(() => {
    if (tab === "terminal") setTerminalActivated(true);
  }, [tab]);

  // Smoothly auto-open file when the active Agent reads a workspace file
  useEffect(() => {
    if (!externalSelectedFile?.path) return;
    openFile(externalSelectedFile.path);
  }, [externalSelectedFile]);

  // Auto-refresh diff when Agent modifies/creates/deletes a file
  useEffect(() => {
    if (!externalFocusedDiffFile?.seq) return;
    setRefreshToken((n) => n + 1);
  }, [externalFocusedDiffFile?.seq]);

  const { data: filePreview, isLoading: loadingFile } =
    useQuery<WorkspaceFilePreview>({
      queryKey: ["workspace-file", projectId, selectedFile, refreshToken],
      queryFn: () =>
        rpc("projects.readFile", {
          projectId,
          relativePath: selectedFile!,
        }),
      enabled: Boolean(projectId && selectedFile && !isOutputAsset(selectedFile) && tab === "files"),
    });

  const { data: diffData, isLoading: loadingDiff } = useQuery<WorkspaceGitDiff>(
    {
      queryKey: ["workspace-diff", projectId, refreshToken],
      queryFn: () =>
        rpc("projects.gitDiff", {
          projectId,
        }),
      enabled: Boolean(projectId && tab === "diff" && !turnReview && wsStatus?.isGitRepo),
    }
  );

  const handleRefresh = () => {
    setRefreshToken((n) => n + 1);
    void queryClient.invalidateQueries({ queryKey: ["workspace", projectId] });
    void queryClient.invalidateQueries({ queryKey: ["workspace-diff", projectId] });
  };

  const handleRevertFile = async (relativePath: string) => {
    await rpc("projects.revertFile", { projectId, relativePath });
    setRefreshToken((n) => n + 1);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["workspace", projectId] }),
      queryClient.invalidateQueries({ queryKey: ["workspace-diff", projectId] }),
      queryClient.invalidateQueries({ queryKey: ["workspace-tree", projectId] }),
    ]);
  };

  const handleOpenFileFromDiff = (relativePath: string) => {
    openFile(relativePath);
  };

  const handleOpenFolder = () => {
    if (!wsStatus?.canonicalPath) return;
    if (selectedFile && tab === "files") {
      const fullPath = `${wsStatus.canonicalPath.replace(/[\\/]+$/, "")}/${selectedFile}`;
      void getBridge().openPathInExplorer(fullPath);
      return;
    }
    void getBridge().openPathInExplorer(wsStatus.canonicalPath);
  };

  const handleCopy = (kind: "path" | "code", text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(kind);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const previewLines = useMemo(() => {
    if (!filePreview || filePreview.binary) return [];
    return filePreview.content.split(/\r?\n/);
  }, [filePreview]);

  const terminalCwd = wsStatus?.canonicalPath || projectPath || "";

  const displayProjectName =
    projectName ||
    terminalCwd.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) ||
    tr("工作区", "Workspace");

  return (
    <aside
      data-integrated={integratedHeader || undefined}
      data-team-flow={tab === "team" && !newTabOpen || undefined}
      className={`ct-chat-drawer ct-drawer-enter shrink-0 h-full bg-white border-l border-slate-900/[0.08] flex flex-col overflow-hidden transition-[width] duration-200 ${
        expandedWidth ? "w-[580px]" : "w-[360px]"
      }`}
    >
      {/* Seamless Full-Height Top Tab Bar: 文件 · 终端 · 差异 */}
      {integratedHeader && <div className="ct-chat-pane-row ct-no-drag">
        <div ref={workspaceTabsRef} className="ct-chat-pane-tabs ct-workspace-tabs" aria-label={tr("工作区面板", "Workspace panel")}>
          {folderOpen && <div className="ct-workspace-file-tab" data-active={tab === "files" && !selectedFile && !newTabOpen || undefined}><button type="button" aria-label={tr("文件夹", "Files")} onClick={() => { setSelectedFile(null); setNewTabOpen(false); onTabChange("files"); }}><WorkspaceIcon kind="files" size={18} /><span>{tr("文件夹", "Files")}</span></button><button type="button" aria-label={tr("关闭文件夹", "Close Files")} onClick={() => closeWorkspaceTab("folder")}><X size={12} /></button></div>}
          {openedFiles.map(path => <div key={path} className="ct-workspace-file-tab" data-active={tab === "files" && selectedFile === path && !newTabOpen || undefined}><button type="button" title={path} onClick={() => openFile(path)}><FileTypeIconBox name={path} boxClassName="ct-workspace-tab-file-icon" iconSize={15} /><span>{path.split(/[\\/]/).at(-1)}</span></button><button type="button" aria-label={tr(`关闭 ${path.split(/[\\/]/).at(-1)}`, `Close ${path.split(/[\\/]/).at(-1)}`)} onClick={() => closeWorkspaceTab("file", path)}><X size={12} /></button></div>)}
          {openedTools.filter(tool => tool !== "team" || teamRuns.length > 0).map(tool => <div key={tool} className="ct-workspace-file-tab" data-active={tab === tool && !newTabOpen || undefined}><button type="button" aria-label={toolLabels[tool]} onClick={() => { setNewTabOpen(false); onTabChange(tool); }}><WorkspaceIcon kind={tool} size={18} /><span>{toolLabels[tool]}</span></button><button type="button" aria-label={tr(`关闭 ${toolLabels[tool]}`, `Close ${toolLabels[tool]}`)} onClick={() => closeWorkspaceTab("tool", tool)}><X size={12} /></button></div>)}
          {newTabOpen && <div className="ct-workspace-file-tab" data-active><button type="button"><WorkspaceIcon kind="new" size={18} /><span>{tr("新标签页", "New Tab")}</span></button><button type="button" aria-label={tr("关闭新标签页", "Close New Tab")} onClick={() => closeWorkspaceTab("new")}><X size={12} /></button></div>}
        </div>
        <button type="button" className="ct-workspace-add-tab" aria-label={tr("新建工作区标签", "New workspace tab")} onClick={() => setNewTabOpen(true)}><Plus size={16} /></button>
        <button type="button" className="ct-chat-workspace-toggle" aria-label={tr("工作区", "Workspace")} aria-pressed={true} title={tr("收起工作区", "Collapse workspace")} onClick={onClose}><PanelRightClose size={16} /></button>
      </div>}
      {!integratedHeader && (
      <div className="ct-workspace-toolbar h-[42px] px-2.5 border-b border-slate-900/[0.06] flex items-center justify-between gap-1 shrink-0 select-none">
        <div className={integratedHeader ? "hidden" : "flex items-center gap-0.5 min-w-0"}>
          <button
            type="button"
            aria-pressed={tab === "files"}
            onClick={() => onTabChange("files")}
            className={`h-[29px] px-2 rounded-[7px] inline-flex items-center gap-1.5 text-[12.5px] transition whitespace-nowrap ${
              tab === "files"
                ? "bg-[#EFEFF2] text-[#141518] font-medium"
                : "text-[#71717A] hover:text-[#141518] hover:bg-slate-900/[0.035]"
            }`}
          >
            <Files size={13.5} strokeWidth={1.85} />
            <span>{tr("文件", "Files")}</span>
          </button>

          <button
            type="button"
            aria-pressed={tab === "terminal"}
            onClick={() => onTabChange("terminal")}
            className={`h-[29px] px-2 rounded-[7px] inline-flex items-center gap-1.5 text-[12.5px] transition whitespace-nowrap ${
              tab === "terminal"
                ? "bg-[#EFEFF2] text-[#141518] font-medium"
                : "text-[#71717A] hover:text-[#141518] hover:bg-slate-900/[0.035]"
            }`}
          >
            <SquareTerminal size={13.5} strokeWidth={1.85} />
            <span>{tr("终端", "Terminal")}</span>
          </button>

          <button
            type="button"
            aria-pressed={tab === "diff"}
            onClick={() => onTabChange("diff")}
            className={`h-[29px] px-2 rounded-[7px] inline-flex items-center gap-1.5 text-[12.5px] transition whitespace-nowrap ${
              tab === "diff"
                ? "bg-[#EFEFF2] text-[#141518] font-medium"
                : "text-[#71717A] hover:text-[#141518] hover:bg-slate-900/[0.035]"
            }`}
          >
            <FileDiff size={13.5} strokeWidth={1.85} />
            <span>{tr("差异", "Diff")}</span>
            {wsStatus && wsStatus.changedFiles.length > 0 && (
              <span className="px-1.5 py-0 rounded-full bg-[#141518]/[0.08] text-[#141518] text-[10.5px] font-semibold tabular-nums leading-[16px]">
                {wsStatus.changedFiles.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {tab === "files" && !selectedFile && (
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => {
                  if (v) setTreeFilter("");
                  return !v;
                });
              }}
              title={tr("筛选文件", "Filter files")}
              aria-label={tr("筛选文件", "Filter files")}
              className={`w-7 h-7 rounded-[7px] inline-flex items-center justify-center transition ${
                searchOpen
                  ? "bg-[#EFEFF2] text-[#141518]"
                  : "text-[#71717A] hover:bg-slate-900/[0.045] hover:text-[#141518]"
              }`}
            >
              <Search size={13.5} />
            </button>
          )}
          <button
            type="button"
            onClick={handleOpenFolder}
            title={tr("在资源管理器中打开", "Open in Explorer")}
            aria-label={tr("在资源管理器中打开", "Open in Explorer")}
            className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#71717A] hover:bg-slate-900/[0.045] hover:text-[#141518] transition"
          >
            <FolderOpen size={13.5} />
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            title={tr("刷新工作区状态", "Refresh workspace status")}
            aria-label={tr("刷新工作区状态", "Refresh workspace status")}
            className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#71717A] hover:bg-slate-900/[0.045] hover:text-[#141518] transition"
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            onClick={() => setExpandedWidth((v) => !v)}
            title={expandedWidth ? tr("收窄面板", "Narrow panel") : tr("展宽面板", "Widen panel")}
            aria-label={expandedWidth ? tr("收窄面板", "Narrow panel") : tr("展宽面板", "Widen panel")}
            className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#71717A] hover:bg-slate-900/[0.045] hover:text-[#141518] transition"
          >
            {expandedWidth ? (
              <Minimize2 size={13} />
            ) : (
              <Maximize2 size={13} />
            )}
          </button>
          <button
            type="button"
            aria-label={tr("关闭详情面板", "Close inspector panel")}
            title={tr("收起工作区", "Collapse workspace")}
            onClick={onClose}
            className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#71717A] hover:bg-slate-900/[0.045] hover:text-[#141518] transition"
          >
            <PanelRightClose size={14} />
          </button>
        </div>
      </div>

      )}

      {/* Subtle Live Auto-Follow Indicator */}
      {activityHint && tab !== "team" && (
        <div
          key={activityHint}
          className="ct-fade-reveal px-3.5 py-1.5 bg-[#FAFBFD] border-b border-slate-900/[0.05] flex items-center gap-2 text-[11.5px] text-[#52525B] shrink-0"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A] animate-pulse shrink-0" />
          <span className="truncate font-mono">{activityHint}</span>
        </div>
      )}

      {/* Optional On-Demand Filter Bar for Files tree */}
      {tab === "files" && !selectedFile && searchOpen && (
        <div className="ct-fade-reveal px-3 py-2 bg-[#FAFBFD] border-b border-slate-900/[0.05] flex items-center gap-1.5 shrink-0">
          <div className="relative flex-1 flex items-center">
            <Search
              size={12.5}
              className="absolute left-2.5 text-[#94A3B8] pointer-events-none"
            />
            <input
              type="text"
              autoFocus
              value={treeFilter}
              onChange={(e) => setTreeFilter(e.target.value)}
              placeholder={tr("筛选当前目录文件...", "Filter files in current directory...")}
              aria-label={tr("筛选文件", "Filter files")}
              className="w-full h-[28px] pl-7 pr-6 rounded-[7px] bg-white border border-slate-900/[0.09] text-[12px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#71717A] transition"
            />
            {treeFilter && (
              <button
                type="button"
                onClick={() => setTreeFilter("")}
                aria-label={tr("清除筛选", "Clear filter")}
                className="absolute right-2 text-[#94A3B8] hover:text-[#475569]"
              >
                <X size={11.5} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setCollapseSignal((n) => n + 1)}
            title={tr("全部折叠", "Collapse all")}
            className="h-[28px] px-2 rounded-[7px] text-[11.5px] font-medium text-[#64748B] hover:text-[#141518] hover:bg-slate-900/[0.05] shrink-0 transition"
          >
            {tr("折叠", "Collapse")}
          </button>
        </div>
      )}

      {/* TAB 1: Interactive File Tree & White-Background Code Preview */}
      {tab === "files" && !newTabOpen && (
        <div
          key="files"
          className="ct-fade-reveal flex-1 min-h-0 overflow-y-auto pl-1 pr-1.5 py-2 text-[14px]"
        >
          {selectedFile ? (
            <div key={selectedFile} className="ct-fade-reveal space-y-2.5 px-1">
              {/* Breadcrumb & Quick Actions */}
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedFile(null)}
                  className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#141518] hover:underline shrink-0"
                >
                  <ArrowLeft size={13} />
                  <span>{tr("文件树", "File tree")}</span>
                </button>
                <div className="flex items-center gap-1.5 shrink-0">
                  {filePreview && !filePreview.binary && (
                    <button
                      type="button"
                      onClick={() => handleCopy("code", filePreview.content)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] bg-[#F3F4F8] text-[11.5px] font-medium text-[#475569] hover:text-[#141518] transition"
                    >
                      {copiedKey === "code" ? (
                        <>
                          <Check size={11.5} className="text-[#10B981]" />
                          <span>{tr("已复制", "Copied")}</span>
                        </>
                      ) : (
                        <>
                          <Copy size={11.5} />
                          <span>{tr("复制代码", "Copy code")}</span>
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopy("path", selectedFile)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] bg-[#F3F4F8] text-[11.5px] font-medium text-[#475569] hover:text-[#141518] transition"
                  >
                    {copiedKey === "path" ? (
                      <>
                        <Check size={11.5} className="text-[#10B981]" />
                        <span>{tr("已复制", "Copied")}</span>
                      </>
                    ) : (
                      <span>{tr("路径", "Path")}</span>
                    )}
                  </button>
                </div>
              </div>

              {/* Clean Path Breadcrumb */}
              <div className="px-2.5 py-1.5 rounded-[9px] bg-[#FAFBFD] border border-slate-900/[0.07] flex items-center flex-wrap gap-1.5 text-[12px] text-[#64748B]">
                <File size={14.5} strokeWidth={1.65} className="text-[#8A909E] shrink-0" />
                {selectedFile.split("/").map((part, idx, arr) => (
                  <React.Fragment key={`${part}-${idx}`}>
                    <span
                      className={
                        idx === arr.length - 1
                          ? "font-semibold text-[#141518]"
                          : ""
                      }
                    >
                      {part}
                    </span>
                    {idx < arr.length - 1 && (
                      <ChevronRight size={11} className="text-[#CBD5E1]" />
                    )}
                  </React.Fragment>
                ))}
                {filePreview && (
                  <span className="ml-auto text-[11px] text-[#94A3B8] tabular-nums">
                    {formatCompactSize(filePreview.size)}
                  </span>
                )}
              </div>

              {isOutputAsset(selectedFile) ? (
                <OutputMediaPreview key={selectedFile} projectId={projectId} path={selectedFile} workspacePath={wsStatus?.canonicalPath ?? projectPath ?? ""} />
              ) : loadingFile ? (
                <div className="py-10 text-center text-[#94A3B8] text-[12.5px]">
                  {tr("读取文件内容...", "Loading file contents...")}
                </div>
              ) : filePreview?.binary ? (
                <div className="rounded-[11px] border border-slate-900/[0.07] bg-[#F8FAFC] px-4 py-7 text-center text-[12.5px] text-[#64748B]">
                  {tr(
                    `二进制文件（${formatCompactSize(filePreview.size)}），暂不支持文本预览`,
                    `Binary file (${formatCompactSize(filePreview.size)}), text preview is not supported`
                  )}
                </div>
              ) : (
                <div className="rounded-[10px] bg-white border border-[#E2E6EE] overflow-auto max-h-[calc(100vh-185px)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="py-2 min-w-max font-mono text-[12px] leading-[1.65]">
                    {previewLines.map((line, idx) => (
                      <div
                        key={idx}
                        className="flex hover:bg-[#F8FAFC] transition-colors"
                      >
                        <span className="w-10 pr-2.5 pl-2 text-right text-[#94A3B8] bg-[#FAFBFD] border-r border-[#EEF0F4] select-none shrink-0 tabular-nums text-[11px]">
                          {idx + 1}
                        </span>
                        <span className="px-3 text-[#1F2937] whitespace-pre">
                          {renderLightSyntaxLine(line, selectedFile)}
                        </span>
                      </div>
                    ))}
                  </div>
                  {filePreview?.truncated && (
                    <div className="px-3.5 py-2 border-t border-[#EEF0F4] bg-[#FAFBFD] text-[11.5px] text-[#64748B]">
                      {tr("文件较大，仅展示前 120 KB", "Large file, showing first 120 KB only")}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="ct-workspace-file-tree">
              <FileTreeBranch
                projectId={projectId}
                canonicalPath={wsStatus?.canonicalPath}
                relativePath=""
                depth={0}
                selectedFilePath={selectedFile}
                filterQuery={treeFilter}
                onSelectFile={openFile}
                refreshToken={refreshToken}
                collapseSignal={collapseSignal}
              />
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Integrated Local Project Terminal (kept alive once opened) */}
      {terminalActivated && terminalCwd ? (
        <div
          className={
            tab === "terminal" && !newTabOpen
              ? "ct-fade-reveal flex-1 min-h-0 flex flex-col overflow-hidden"
              : "hidden"
          }
        >
          <WorkspaceTerminalPanel
            key={terminalCwd}
            cwd={terminalCwd}
            projectName={displayProjectName}
            visible={tab === "terminal" && !newTabOpen}
          />
        </div>
      ) : tab === "terminal" ? (
        <div className="flex-1 min-h-0 flex items-center justify-center text-[12.5px] text-[#94A3B8]">
          {tr("正在定位项目目录...", "Locating project directory...")}
        </div>
      ) : null}

      {/* TAB 3: Upgraded Real-Time Git Diff */}
      {tab === "diff" && !newTabOpen && (
        <div
          key="diff"
          className="ct-fade-reveal flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          {turnReview ? <TurnReviewPanel review={turnReview} onOpenFile={handleOpenFileFromDiff} onClose={() => onCloseTurnReview?.()} /> : <GitDiffPanel
            wsStatus={wsStatus}
            rawDiff={diffData?.diff ?? ""}
            loadingDiff={loadingDiff}
            truncated={diffData?.truncated}
            focusedFilePath={externalFocusedDiffFile?.path ?? null}
            focusSeq={externalFocusedDiffFile?.seq ?? 0}
            onOpenFile={handleOpenFileFromDiff}
            onRevertFile={handleRevertFile}
          />}

        </div>
      )}
      {tab === "outputs" && !newTabOpen && <WorkspaceOutputsPanel assets={[...artifacts.map(art => ({ path: art.relativePath, name: art.relativePath.split(/[\\/]/).at(-1) || art.relativePath, scope: "workspace" as const })), ...outputAssets]} onOpen={handleOpenFileFromDiff} />}
      {tab === "team" && !newTabOpen && <WorkspaceTeamFlow runs={teamRuns} runId={teamRunId} onRunChange={onTeamRunChange} onControl={onTeamControl} hasReply={hasTeamReply} onViewReply={onViewTeamReply} />}
      {newTabOpen && <WorkspaceNewTab hasTeamFlow={teamRuns.length > 0} onSelect={target => { setNewTabOpen(false); setSelectedFile(null); if (target === "files") setFolderOpen(true); onTabChange(target); if (target !== "files") setOpenedTools(tabs => tabs.includes(target) ? tabs : [...tabs, target]); }} />}
    </aside>
  );
};
