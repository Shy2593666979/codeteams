import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  Columns2,
  Copy,
  FileCode2,
  GitBranch,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { WorkspaceStatus } from "@codeteams/shared";
import { FileTypeIcon } from "./FileTypeIcon";
import { tr as trStatic, useTr } from "../lib/i18n";

export interface DiffRow {
  type: "ctx" | "add" | "del";
  oldLn: number | null;
  newLn: number | null;
  text: string;
}

export interface ParsedHunk {
  header: string;
  rows: DiffRow[];
}

export interface ParsedDiffFile {
  path: string;
  status: string;
  adds: number;
  dels: number;
  isUntracked: boolean;
  isBinary: boolean;
  rawDiff: string;
  hunks: ParsedHunk[];
}

interface InlineSeg {
  text: string;
  changed: boolean;
}

function splitPath(p: string): { name: string; dir: string } {
  const norm = p.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  if (idx === -1) return { name: norm, dir: "" };
  return { name: norm.slice(idx + 1), dir: norm.slice(0, idx) };
}

function normalizeStatusBadge(
  status: string,
  tr: (zh: string, en: string) => string = trStatic
): {
  label: string;
  title: string;
  className: string;
} {
  const s = status.trim().toUpperCase();
  if (s === "??" || s === "U") {
    return {
      label: "U",
      title: tr("新建未追踪文件", "New untracked file"),
      className: "bg-[#DCFCE7] text-[#15803D]",
    };
  }
  if (s === "A") {
    return {
      label: "A",
      title: tr("新增文件", "Added file"),
      className: "bg-[#DCFCE7] text-[#15803D]",
    };
  }
  if (s === "D") {
    return {
      label: "D",
      title: tr("已删除", "Deleted"),
      className: "bg-[#FEE2E2] text-[#B91C1C]",
    };
  }
  if (s === "R") {
    return {
      label: "R",
      title: tr("已重命名", "Renamed"),
      className: "bg-[#EDE9FE] text-[#6D28D9]",
    };
  }
  return {
    label: "M",
    title: tr("已修改", "Modified"),
    className: "bg-[#FEF3C7] text-[#B45309]",
  };
}

/** Lightweight token-level LCS inline diff for paired modified lines */
function computeInlineDiff(
  oldStr: string,
  newStr: string
): { oldSegs: InlineSeg[]; newSegs: InlineSeg[] } | null {
  if (oldStr === newStr) return null;
  if (oldStr.length > 500 || newStr.length > 500) return null;

  const tokenize = (s: string) =>
    s.match(/([A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]+)/g) ?? [s];
  const a = tokenize(oldStr);
  const b = tokenize(newStr);
  if (a.length * b.length > 16_000) return null;

  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from(
    { length: n + 1 },
    () => new Uint16Array(m + 1)
  );
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  // If almost nothing matches (<20%), skip word highlight so the whole line stays clean
  const lcsLen = dp[0]![0] ?? 0;
  if (lcsLen < Math.max(1, Math.min(n, m) * 0.2)) return null;

  const oldSegs: InlineSeg[] = [];
  const newSegs: InlineSeg[] = [];
  const pushSeg = (arr: InlineSeg[], text: string, changed: boolean) => {
    const last = arr[arr.length - 1];
    if (last && last.changed === changed) last.text += text;
    else arr.push({ text, changed });
  };

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pushSeg(oldSegs, a[i]!, false);
      pushSeg(newSegs, b[j]!, false);
      i++;
      j++;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      pushSeg(oldSegs, a[i]!, true);
      i++;
    } else {
      pushSeg(newSegs, b[j]!, true);
      j++;
    }
  }
  while (i < n) {
    pushSeg(oldSegs, a[i]!, true);
    i++;
  }
  while (j < m) {
    pushSeg(newSegs, b[j]!, true);
    j++;
  }
  return { oldSegs, newSegs };
}

function buildPairedRows(rows: DiffRow[]): {
  inlineByIdx: Map<number, InlineSeg[]>;
  splitPairs: Array<{
    left: { row: DiffRow; segs?: InlineSeg[] } | null;
    right: { row: DiffRow; segs?: InlineSeg[] } | null;
  }>;
} {
  const inlineByIdx = new Map<number, InlineSeg[]>();
  const splitPairs: Array<{
    left: { row: DiffRow; segs?: InlineSeg[] } | null;
    right: { row: DiffRow; segs?: InlineSeg[] } | null;
  }> = [];

  let i = 0;
  while (i < rows.length) {
    const cur = rows[i]!;
    if (cur.type === "ctx") {
      splitPairs.push({ left: { row: cur }, right: { row: cur } });
      i++;
      continue;
    }
    const delIndices: number[] = [];
    const addIndices: number[] = [];
    while (i < rows.length && rows[i]!.type === "del") {
      delIndices.push(i);
      i++;
    }
    while (i < rows.length && rows[i]!.type === "add") {
      addIndices.push(i);
      i++;
    }
    const pairCount = Math.min(delIndices.length, addIndices.length);
    for (let k = 0; k < pairCount; k++) {
      const di = delIndices[k]!;
      const ai = addIndices[k]!;
      const res = computeInlineDiff(rows[di]!.text, rows[ai]!.text);
      if (res) {
        inlineByIdx.set(di, res.oldSegs);
        inlineByIdx.set(ai, res.newSegs);
      }
    }
    const maxLen = Math.max(delIndices.length, addIndices.length);
    for (let k = 0; k < maxLen; k++) {
      const di = delIndices[k];
      const ai = addIndices[k];
      splitPairs.push({
        left:
          di !== undefined
            ? { row: rows[di]!, segs: inlineByIdx.get(di) }
            : null,
        right:
          ai !== undefined
            ? { row: rows[ai]!, segs: inlineByIdx.get(ai) }
            : null,
      });
    }
  }
  return { inlineByIdx, splitPairs };
}

export function parseUnifiedDiff(
  rawDiff: string,
  changedFiles: Array<{ path: string; status: string }> = []
): ParsedDiffFile[] {
  const statusMap = new Map<string, string>();
  for (const cf of changedFiles) {
    statusMap.set(cf.path.replace(/\\/g, "/"), cf.status);
  }

  const files: ParsedDiffFile[] = [];
  const trimmed = rawDiff.trim();

  if (trimmed) {
    const lines = rawDiff.split(/\r?\n/);
    const blocks: string[][] = [];
    let current: string[] = [];

    for (const line of lines) {
      if (line.startsWith("diff --git ")) {
        if (current.length > 0) blocks.push(current);
        current = [line];
      } else {
        current.push(line);
      }
    }
    if (current.length > 0) blocks.push(current);

    for (const block of blocks) {
      let filePath = "";
      let isNew = false;
      let isDeleted = false;
      let isBinary = false;
      let adds = 0;
      let dels = 0;
      const hunks: ParsedHunk[] = [];
      let activeHunk: ParsedHunk | null = null;
      let oldLn = 0;
      let newLn = 0;

      for (const line of block) {
        if (line.startsWith("diff --git ")) {
          const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
          if (m?.[2]) filePath = m[2].replace(/^"|"$/g, "");
          continue;
        }
        if (line.startsWith("new file mode")) {
          isNew = true;
          continue;
        }
        if (line.startsWith("deleted file mode")) {
          isDeleted = true;
          continue;
        }
        if (line.startsWith("Binary files ") || line.startsWith("Binary file ")) {
          isBinary = true;
          continue;
        }
        if (line.startsWith("--- ")) {
          if (line.trim() === "--- /dev/null") isNew = true;
          else if (!filePath) {
            filePath = line.slice(4).replace(/^a\//, "").trim();
          }
          continue;
        }
        if (line.startsWith("+++ ")) {
          if (line.trim() === "+++ /dev/null") isDeleted = true;
          else {
            filePath = line.slice(4).replace(/^b\//, "").trim();
          }
          continue;
        }
        if (
          line.startsWith("index ") ||
          line.startsWith("old mode ") ||
          line.startsWith("new mode ") ||
          line.startsWith("similarity index ") ||
          line.startsWith("rename from ") ||
          line.startsWith("rename to ") ||
          line === "\\ No newline at end of file"
        ) {
          continue;
        }
        if (line.startsWith("@@")) {
          const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
          oldLn = m ? Number(m[1]) : 1;
          newLn = m ? Number(m[2]) : 1;
          activeHunk = { header: line, rows: [] };
          hunks.push(activeHunk);
          continue;
        }
        if (!activeHunk) continue;
        if (line.startsWith("+")) {
          adds++;
          activeHunk.rows.push({
            type: "add",
            oldLn: null,
            newLn: newLn++,
            text: line.slice(1),
          });
        } else if (line.startsWith("-")) {
          dels++;
          activeHunk.rows.push({
            type: "del",
            oldLn: oldLn++,
            newLn: null,
            text: line.slice(1),
          });
        } else if (line.startsWith(" ") || line === "") {
          activeHunk.rows.push({
            type: "ctx",
            oldLn: oldLn++,
            newLn: newLn++,
            text: line.startsWith(" ") ? line.slice(1) : "",
          });
        }
      }

      if (!filePath) continue;
      const normPath = filePath.replace(/\\/g, "/");
      const gitStatus =
        statusMap.get(normPath) ??
        (isNew ? "A" : isDeleted ? "D" : "M");
      const isUntracked =
        gitStatus.trim() === "??" || gitStatus.trim().toUpperCase() === "U";

      files.push({
        path: normPath,
        status: gitStatus,
        adds,
        dels,
        isUntracked,
        isBinary,
        rawDiff: block.join("\n"),
        hunks,
      });
    }
  }

  // Ensure any changed file from git status not present in diff (e.g. empty/binary/truncated) still appears
  const seen = new Set(files.map((f) => f.path));
  for (const cf of changedFiles) {
    const norm = cf.path.replace(/\\/g, "/");
    if (seen.has(norm)) continue;
    const st = cf.status.trim();
    files.push({
      path: norm,
      status: st || "M",
      adds: 0,
      dels: 0,
      isUntracked: st === "??" || st.toUpperCase() === "U",
      isBinary: false,
      rawDiff: "",
      hunks: [],
    });
  }

  return files;
}

const RenderCodeCell: React.FC<{
  text: string;
  segs?: InlineSeg[];
  kind: "ctx" | "add" | "del";
}> = ({ text, segs, kind }) => {
  if (!segs) return <>{text || " "}</>;
  return (
    <>
      {segs.map((seg, idx) =>
        seg.changed ? (
          <mark
            key={idx}
            className={
              kind === "add"
                ? "ct-diff-w-add"
                : kind === "del"
                  ? "ct-diff-w-del"
                  : ""
            }
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
};

const UnifiedDiffTable: React.FC<{ file: ParsedDiffFile }> = ({ file }) => {
  const tr = useTr();
  const computedHunks = useMemo(
    () =>
      file.hunks.map((h) => ({
        header: h.header,
        rows: h.rows,
        ...buildPairedRows(h.rows),
      })),
    [file.hunks]
  );

  if (file.isBinary) {
    return (
      <div className="px-3.5 py-3 text-[12px] text-[#64748B] bg-[#FAFBFD]">
        {tr("二进制文件已变更，暂不支持文本行级预览。", "Binary file changed; line-by-line text preview is not supported.")}
      </div>
    );
  }

  if (computedHunks.length === 0) {
    return (
      <div className="px-3.5 py-3 text-[12px] text-[#64748B] bg-[#FAFBFD]">
        {tr("无文本行差异（可能是空文件、模式变更或内容已被截断）。", "No text line differences (empty file, mode change, or truncated content).")}
      </div>
    );
  }

  return (
    <div className="ct-diff-code-wrap">
      {file.isUntracked && (
        <div className="ct-diff-untracked-banner">
          <Sparkles size={12} />
          <span>{tr("新建未追踪文件 — 已展示完整新增内容", "New untracked file — showing full added content")}</span>
        </div>
      )}
      <table className="ct-diff-table">
        <tbody>
          {computedHunks.map((hunk, hIdx) => (
            <React.Fragment key={hIdx}>
              <tr className="ct-diff-hunk">
                <td colSpan={4}>{hunk.header}</td>
              </tr>
              {hunk.rows.map((r, rIdx) => {
                const sig = r.type === "add" ? "+" : r.type === "del" ? "-" : " ";
                const segs = hunk.inlineByIdx.get(rIdx);
                return (
                  <tr key={rIdx} className={`ct-diff-row-${r.type}`}>
                    <td className="ct-diff-ln">{r.oldLn ?? ""}</td>
                    <td className="ct-diff-ln">{r.newLn ?? ""}</td>
                    <td className="ct-diff-sig">{sig}</td>
                    <td className="ct-diff-code">
                      <RenderCodeCell text={r.text} segs={segs} kind={r.type} />
                    </td>
                  </tr>
                );
              })}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const SplitDiffTable: React.FC<{ file: ParsedDiffFile }> = ({ file }) => {
  const tr = useTr();
  const computedHunks = useMemo(
    () =>
      file.hunks.map((h) => ({
        header: h.header,
        ...buildPairedRows(h.rows),
      })),
    [file.hunks]
  );

  if (file.isBinary) {
    return (
      <div className="px-4 py-3 text-[12.5px] text-[#64748B] bg-[#FAFBFD]">
        {tr("二进制文件已变更，暂不支持文本对比。", "Binary file changed; text diff is not supported.")}
      </div>
    );
  }

  if (computedHunks.length === 0) {
    return (
      <div className="px-4 py-3 text-[12.5px] text-[#64748B] bg-[#FAFBFD]">
        {tr("无文本行差异。", "No text line differences.")}
      </div>
    );
  }

  return (
    <div className="ct-diff-code-wrap">
      {file.isUntracked && (
        <div className="ct-diff-untracked-banner">
          <Sparkles size={12} />
          <span>{tr("新建未追踪文件 — 左侧为空，右侧展示完整新增内容", "New untracked file — empty on the left, full added content on the right")}</span>
        </div>
      )}
      <table className="ct-split-table">
        <colgroup>
          <col style={{ width: 42 }} />
          <col />
          <col style={{ width: 42 }} />
          <col />
        </colgroup>
        <tbody>
          {computedHunks.map((hunk, hIdx) => (
            <React.Fragment key={hIdx}>
              <tr className="ct-diff-hunk">
                <td colSpan={4}>{hunk.header}</td>
              </tr>
              {hunk.splitPairs.map((pair, pIdx) => {
                const l = pair.left;
                const r = pair.right;
                const lDel = l?.row.type === "del";
                const rAdd = r?.row.type === "add";
                return (
                  <tr key={pIdx}>
                    <td
                      className={`ct-split-ln ${
                        !l ? "ct-split-empty" : lDel ? "ct-split-del-ln" : ""
                      }`}
                    >
                      {l?.row.oldLn ?? ""}
                    </td>
                    <td
                      className={`ct-split-code ct-split-mid ${
                        !l ? "ct-split-empty" : lDel ? "ct-split-del-code" : ""
                      }`}
                    >
                      {l ? (
                        <RenderCodeCell
                          text={l.row.text}
                          segs={l.segs}
                          kind={l.row.type}
                        />
                      ) : (
                        " "
                      )}
                    </td>
                    <td
                      className={`ct-split-ln ${
                        !r ? "ct-split-empty" : rAdd ? "ct-split-add-ln" : ""
                      }`}
                    >
                      {r?.row.newLn ?? ""}
                    </td>
                    <td
                      className={`ct-split-code ${
                        !r ? "ct-split-empty" : rAdd ? "ct-split-add-code" : ""
                      }`}
                    >
                      {r ? (
                        <RenderCodeCell
                          text={r.row.text}
                          segs={r.segs}
                          kind={r.row.type}
                        />
                      ) : (
                        " "
                      )}
                    </td>
                  </tr>
                );
              })}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** Upgraded standalone GitDiffViewer (used by ProjectDetailPage etc.) */
export const GitDiffViewer: React.FC<{
  diff: string;
  maxHeightClass?: string;
}> = ({ diff, maxHeightClass = "max-h-[360px]" }) => {
  const tr = useTr();
  const parsed = useMemo(() => parseUnifiedDiff(diff), [diff]);

  if (!diff.trim() || parsed.length === 0) {
    return (
      <div className="rounded-[10px] border border-slate-900/[0.07] bg-[#F8FAFC] px-3.5 py-3 text-[12.5px] text-[#64748B]">
        {tr("当前无文本差异可展示", "No text differences to display")}
      </div>
    );
  }

  return (
    <div className={`space-y-2.5 overflow-y-auto ${maxHeightClass}`}>
      {parsed.map((file) => {
        const badge = normalizeStatusBadge(file.status, tr);
        const { name, dir } = splitPath(file.path);
        return (
          <div
            key={file.path}
            className="rounded-[11px] border border-slate-900/[0.08] bg-white overflow-hidden"
          >
            <div className="px-3 py-2 bg-[#FAFBFD] border-b border-slate-900/[0.06] flex items-center gap-2">
              <span
                className={`w-[18px] h-[18px] rounded-[5px] inline-flex items-center justify-center font-mono text-[10px] font-bold shrink-0 ${badge.className}`}
                title={badge.title}
              >
                {badge.label}
              </span>
              <span className="font-mono text-[12px] font-semibold text-[#141518] truncate">
                {name}
              </span>
              {dir && (
                <span className="font-mono text-[11px] text-[#94A3B8] truncate">
                  {dir}
                </span>
              )}
              <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold shrink-0">
                {file.adds > 0 && (
                  <span className="text-[#16A34A]">+{file.adds}</span>
                )}
                {file.dels > 0 && (
                  <span className="text-[#DC2626]">-{file.dels}</span>
                )}
              </span>
            </div>
            <UnifiedDiffTable file={file} />
          </div>
        );
      })}
    </div>
  );
};

interface GitDiffPanelProps {
  wsStatus?: WorkspaceStatus;
  rawDiff: string;
  loadingDiff: boolean;
  truncated?: boolean;
  focusedFilePath?: string | null;
  focusSeq?: number;
  onOpenFile: (relativePath: string) => void;
  onRevertFile: (relativePath: string) => Promise<void>;
}

export const GitDiffPanel: React.FC<GitDiffPanelProps> = ({
  wsStatus,
  rawDiff,
  loadingDiff,
  truncated,
  focusedFilePath,
  focusSeq = 0,
  onOpenFile,
  onRevertFile,
}) => {
  const tr = useTr();
  const parsedFiles = useMemo(
    () => parseUnifiedDiff(rawDiff, wsStatus?.changedFiles ?? []),
    [rawDiff, wsStatus?.changedFiles]
  );

  const [filterQuery, setFilterQuery] = useState("");
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [revertingPath, setRevertingPath] = useState<string | null>(null);
  const [highlightPath, setHighlightPath] = useState<string | null>(null);

  // Large Review Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"split" | "unified">("split");
  const [modalSelectedPath, setModalSelectedPath] = useState<string | null>(null);

  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // When auto-following an agent edit, expand & gently highlight that file card
  useEffect(() => {
    if (!focusedFilePath || focusSeq === 0) return;
    const norm = focusedFilePath.replace(/\\/g, "/");
    setCollapsedMap((prev) => ({ ...prev, [norm]: false }));
    setHighlightPath(norm);
    const scrollTimer = window.setTimeout(() => {
      cardRefs.current.get(norm)?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }, 90);
    const clearTimer = window.setTimeout(() => {
      setHighlightPath((cur) => (cur === norm ? null : cur));
    }, 1800);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [focusedFilePath, focusSeq]);

  // Close large modal on Escape
  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen]);

  const visibleFiles = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return parsedFiles;
    return parsedFiles.filter((f) => f.path.toLowerCase().includes(q));
  }, [parsedFiles, filterQuery]);

  const totalAdds = useMemo(
    () => parsedFiles.reduce((sum, f) => sum + f.adds, 0),
    [parsedFiles]
  );
  const totalDels = useMemo(
    () => parsedFiles.reduce((sum, f) => sum + f.dels, 0),
    [parsedFiles]
  );

  // Default expand first 2 files (or all if <= 3) so drawer stays scannable
  const isCardExpanded = (file: ParsedDiffFile, index: number) => {
    if (file.path in collapsedMap) return !collapsedMap[file.path];
    return parsedFiles.length <= 3 || index < 2;
  };

  const anyExpanded = visibleFiles.some((f, idx) => isCardExpanded(f, idx));

  const handleToggleAll = () => {
    const nextCollapsed = anyExpanded;
    const next: Record<string, boolean> = {};
    for (const f of parsedFiles) next[f.path] = nextCollapsed;
    setCollapsedMap(next);
  };

  const handleCopyPath = (path: string) => {
    void navigator.clipboard?.writeText(path);
    setCopiedPath(path);
    window.setTimeout(() => {
      setCopiedPath((cur) => (cur === path ? null : cur));
    }, 1400);
  };

  const handleRevert = async (file: ParsedDiffFile) => {
    const { name } = splitPath(file.path);
    const msg = file.isUntracked
      ? tr(
          `确认删除新建未追踪文件「${name}」吗？此操作无法撤销。`,
          `Delete new untracked file "${name}"? This action cannot be undone.`
        )
      : tr(
          `确认撤销「${name}」的本地修改并恢复到 HEAD 状态吗？此操作无法撤销。`,
          `Revert local changes to "${name}" and restore to HEAD? This action cannot be undone.`
        );
    if (!window.confirm(msg)) return;
    setRevertingPath(file.path);
    try {
      await onRevertFile(file.path);
      if (modalSelectedPath === file.path) setModalSelectedPath(null);
    } finally {
      setRevertingPath(null);
    }
  };

  // Proportional 5-square visual bar
  const statSquares = useMemo(() => {
    const total = totalAdds + totalDels;
    if (total === 0) return ["n", "n", "n", "n", "n"] as const;
    const greenCount = Math.round((totalAdds / total) * 5);
    const redCount = Math.min(5 - greenCount, totalDels > 0 ? Math.max(1, 5 - greenCount) : 0);
    const out: Array<"g" | "r" | "n"> = [];
    for (let i = 0; i < greenCount; i++) out.push("g");
    for (let i = 0; i < redCount; i++) out.push("r");
    while (out.length < 5) out.push("n");
    return out;
  }, [totalAdds, totalDels]);

  if (!wsStatus) {
    return (
      <div className="px-3 py-6 text-center text-[12.5px] text-[#94A3B8]">
        {tr("加载工作区状态...", "Loading workspace status...")}
      </div>
    );
  }

  if (!wsStatus.isGitRepo) {
    return (
      <div className="m-2.5 rounded-[11px] border border-slate-900/[0.07] bg-[#F8FAFC] p-4 text-[13px] text-[#64748B]">
        {tr("当前目录不是 Git 仓库，无法查看 Git 变更差异。", "Current directory is not a Git repository; Git diff is unavailable.")}
      </div>
    );
  }

  if (parsedFiles.length === 0 && !loadingDiff) {
    return (
      <div className="m-2.5 rounded-[11px] border border-slate-900/[0.07] bg-[#F8FAFC] p-5 text-center space-y-1">
        <div className="text-[13px] font-medium text-[#52525B]">{tr("工作区干净", "Working tree clean")}</div>
        <div className="text-[12px] text-[#94A3B8]">
          {tr("暂无未提交的文件改动，Agent 修改文件后会自动呈现。", "No uncommitted changes yet. Changes made by agents will appear here automatically.")}
        </div>
      </div>
    );
  }

  const renderFileCard = (
    file: ParsedDiffFile,
    index: number,
    inModal: boolean
  ) => {
    const badge = normalizeStatusBadge(file.status, tr);
    const { name, dir } = splitPath(file.path);
    const expanded = inModal ? true : isCardExpanded(file, index);
    const isHighlighted = !inModal && highlightPath === file.path;

    return (
      <div
        key={file.path}
        ref={(el) => {
          if (!inModal) {
            if (el) cardRefs.current.set(file.path, el);
            else cardRefs.current.delete(file.path);
          }
        }}
        className={`rounded-[12px] border bg-white overflow-hidden transition-all duration-300 ${
          isHighlighted
            ? "ct-diff-card-highlight border-[#71717A]"
            : "border-[#E2E6EE] shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
        }`}
      >
        <div
          role={inModal ? undefined : "button"}
          tabIndex={inModal ? undefined : 0}
          onClick={() => {
            if (!inModal) {
              setCollapsedMap((prev) => ({
                ...prev,
                [file.path]: expanded,
              }));
            }
          }}
          onKeyDown={(e) => {
            if (!inModal && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              setCollapsedMap((prev) => ({
                ...prev,
                [file.path]: expanded,
              }));
            }
          }}
          className={`px-2.5 py-2 bg-[#FAFBFD] flex items-center gap-1.5 select-none ${
            expanded ? "border-b border-[#EAEDF3]" : ""
          } ${inModal ? "" : "cursor-pointer hover:bg-[#F3F5F9] transition"}`}
        >
          {!inModal && (
            <span
              className={`text-[#64748B] inline-flex transition-transform duration-150 shrink-0 ${
                expanded ? "" : "-rotate-90"
              }`}
            >
              <ChevronDown size={13.5} strokeWidth={2.2} />
            </span>
          )}
          <span
            className={`w-[18px] h-[18px] rounded-[5px] inline-flex items-center justify-center font-mono text-[10px] font-bold shrink-0 ${badge.className}`}
            title={badge.title}
          >
            {badge.label}
          </span>
          <FileTypeIcon fileName={name} size={15} />
          <div className="flex-1 min-w-0 flex flex-col">
            <span
              title={file.path}
              className="font-mono text-[12px] font-semibold text-[#141518] truncate leading-tight"
            >
              {name}
            </span>
            {dir && (
              <span
                title={file.path}
                className="font-mono text-[10.5px] text-[#94A3B8] truncate leading-tight mt-0.5"
              >
                {dir}
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold shrink-0 tabular-nums">
            {file.adds > 0 && (
              <span className="text-[#16A34A]">+{file.adds}</span>
            )}
            {file.dels > 0 && (
              <span className="text-[#DC2626]">-{file.dels}</span>
            )}
          </span>
          <div
            className="flex items-center gap-0.5 shrink-0 ml-0.5"
            onClick={(e) => e.stopPropagation()}
          >
            {file.status.trim().toUpperCase() !== "D" && (
              <button
                type="button"
                onClick={() => {
                  setModalOpen(false);
                  onOpenFile(file.path);
                }}
                title={tr("查看完整文件", "View full file")}
                aria-label={tr(`查看完整文件 ${name}`, `View full file ${name}`)}
                className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center text-[#64748B] hover:bg-[#EAECEF] hover:text-[#141518] transition"
              >
                <FileCode2 size={12.5} />
              </button>
            )}
            <button
              type="button"
              onClick={() => handleCopyPath(file.path)}
              title={tr("复制相对路径", "Copy relative path")}
              aria-label={tr(`复制路径 ${name}`, `Copy path ${name}`)}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center text-[#64748B] hover:bg-[#EAECEF] hover:text-[#141518] transition"
            >
              {copiedPath === file.path ? (
                <Check size={12.5} className="text-[#16A34A]" />
              ) : (
                <Copy size={12} />
              )}
            </button>
            {!inModal && (
              <button
                type="button"
                onClick={() => {
                  setModalSelectedPath(file.path);
                  setModalOpen(true);
                }}
                title={tr("在大屏左右对比中查看", "Open in full-screen side-by-side diff")}
                aria-label={tr(`大屏对比 ${name}`, `Full-screen diff ${name}`)}
                className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center text-[#64748B] hover:bg-[#EAECEF] hover:text-[#141518] transition"
              >
                <Columns2 size={12.5} />
              </button>
            )}
            <button
              type="button"
              disabled={revertingPath === file.path}
              onClick={() => void handleRevert(file)}
              title={file.isUntracked ? tr("删除此新建文件", "Delete this new file") : tr("撤销此文件改动", "Revert changes to this file")}
              aria-label={tr(`撤销 ${name}`, `Revert ${name}`)}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center text-[#64748B] hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-40 transition"
            >
              <RotateCcw size={12} />
            </button>
          </div>
        </div>

        {expanded && (
          inModal && modalMode === "split" ? (
            <SplitDiffTable file={file} />
          ) : (
            <UnifiedDiffTable file={file} />
          )
        )}
      </div>
    );
  };

  const reviewModal = modalOpen
    ? createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr("变更审查", "Change Review")}
          onClick={() => setModalOpen(false)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-6 ct-fade-reveal"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[min(1320px,100%)] h-[min(860px,100%)] rounded-[16px] bg-white shadow-[0_24px_60px_rgba(15,23,42,0.28)] flex flex-col overflow-hidden"
          >
            {/* Modal Topbar */}
            <div className="h-[52px] px-4.5 border-b border-slate-900/[0.08] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-[15px] font-bold text-[#141518]">
                  {tr("变更审查", "Change Review")}
                </span>
                {wsStatus.branch && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-[#F1F5F9] font-mono text-[11.5px] text-[#475569]">
                    <GitBranch size={11.5} />
                    {wsStatus.branch}
                  </span>
                )}
                <span className="text-[12.5px] text-[#64748B] font-mono tabular-nums">
                  {tr(`${parsedFiles.length} 个文件`, parsedFiles.length === 1 ? "1 file" : `${parsedFiles.length} files`)} ·{" "}
                  <span className="text-[#16A34A] font-semibold">
                    +{totalAdds}
                  </span>{" "}
                  <span className="text-[#DC2626] font-semibold">
                    -{totalDels}
                  </span>
                </span>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <div className="ct-segmented h-[30px]">
                  <button
                    type="button"
                    aria-pressed={modalMode === "unified"}
                    onClick={() => setModalMode("unified")}
                    className="ct-segmented-item px-2.5 text-[12px]"
                  >
                    {tr("上下合并", "Unified")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={modalMode === "split"}
                    onClick={() => setModalMode("split")}
                    className="ct-segmented-item px-2.5 text-[12px]"
                  >
                    {tr("左右分栏", "Split")}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  aria-label={tr("关闭变更审查", "Close change review")}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center text-[#64748B] hover:bg-[#F3F4F6] hover:text-[#141518] transition"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Modal Body: Left File Nav + Right Diff View */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div className="w-[264px] shrink-0 border-r border-slate-900/[0.07] bg-[#FAFBFD] overflow-y-auto p-2.5 space-y-1">
                <button
                  type="button"
                  onClick={() => setModalSelectedPath(null)}
                  className={`w-full px-2.5 py-2 rounded-[9px] text-left text-[12.5px] font-semibold transition ${
                    modalSelectedPath === null
                      ? "bg-white text-[#141518] shadow-[0_1px_3px_rgba(15,23,42,0.08)]"
                      : "text-[#52525B] hover:bg-[#EFF2F7]"
                  }`}
                >
                  {tr(`全部变更文件 (${parsedFiles.length})`, `All changed files (${parsedFiles.length})`)}
                </button>
                {parsedFiles.map((f) => {
                  const b = normalizeStatusBadge(f.status, tr);
                  const { name, dir } = splitPath(f.path);
                  const active = modalSelectedPath === f.path;
                  return (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => setModalSelectedPath(f.path)}
                      className={`w-full px-2.5 py-2 rounded-[9px] flex items-center gap-2 text-left transition ${
                        active
                          ? "bg-white shadow-[0_1px_3px_rgba(15,23,42,0.08)]"
                          : "hover:bg-[#EFF2F7]"
                      }`}
                    >
                      <span
                        className={`w-[17px] h-[17px] rounded-[4px] inline-flex items-center justify-center font-mono text-[9.5px] font-bold shrink-0 ${b.className}`}
                      >
                        {b.label}
                      </span>
                      <FileTypeIcon fileName={name} size={14.5} />
                      <div className="flex-1 min-w-0">
                        <div className="font-mono text-[12px] font-semibold text-[#141518] truncate">
                          {name}
                        </div>
                        {dir && (
                          <div className="font-mono text-[10px] text-[#94A3B8] truncate">
                            {dir}
                          </div>
                        )}
                      </div>
                      <span className="font-mono text-[10.5px] font-semibold shrink-0 tabular-nums space-x-1">
                        {f.adds > 0 && (
                          <span className="text-[#16A34A]">+{f.adds}</span>
                        )}
                        {f.dels > 0 && (
                          <span className="text-[#DC2626]">-{f.dels}</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex-1 min-w-0 overflow-y-auto p-4 bg-[#F8F9FC] space-y-3.5">
                {(modalSelectedPath
                  ? parsedFiles.filter((f) => f.path === modalSelectedPath)
                  : parsedFiles
                ).map((file, idx) => renderFileCard(file, idx, true))}
              </div>
            </div>
          </div>
        </div>,
        document.body
      )
    : null;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Compact Summary + Filter Bar */}
      <div className="px-3 py-2.5 border-b border-slate-900/[0.06] bg-[#FAFBFD] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[12.5px] font-semibold text-[#141518] whitespace-nowrap">
              {tr(`${parsedFiles.length} 个文件`, parsedFiles.length === 1 ? "1 file" : `${parsedFiles.length} files`)}
            </span>
            <span className="font-mono text-[11.5px] font-semibold text-[#16A34A] tabular-nums">
              +{totalAdds}
            </span>
            <span className="font-mono text-[11.5px] font-semibold text-[#DC2626] tabular-nums">
              -{totalDels}
            </span>
            <span
              className="inline-flex items-center gap-[2px]"
              aria-hidden="true"
            >
              {statSquares.map((c, idx) => (
                <span
                  key={idx}
                  className={`w-[5.5px] h-[5.5px] rounded-[1.5px] ${
                    c === "g"
                      ? "bg-[#22C55E]"
                      : c === "r"
                        ? "bg-[#EF4444]"
                        : "bg-[#E2E8F0]"
                  }`}
                />
              ))}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setModalSelectedPath(null);
              setModalOpen(true);
            }}
            className="h-[26px] px-2 rounded-[7px] border border-[#D4D7DF] bg-white text-[11.5px] font-semibold text-[#141518] hover:bg-[#141518] hover:border-[#141518] hover:text-white inline-flex items-center gap-1 transition shrink-0"
          >
            <Columns2 size={12} />
            <span>{tr("大屏审查", "Review")}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 flex items-center">
            <Search
              size={12.5}
              className="absolute left-2.5 text-[#94A3B8] pointer-events-none"
            />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={tr("按文件名筛选变更...", "Filter changed files...")}
              className="w-full h-[29px] pl-7 pr-6 rounded-[8px] border border-[#E2E5EB] bg-white text-[12px] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#71717A]"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery("")}
                aria-label={tr("清空筛选", "Clear filter")}
                className="absolute right-2 text-[#94A3B8] hover:text-[#475569]"
              >
                <X size={11.5} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={handleToggleAll}
            className="h-[29px] px-2.5 rounded-[8px] border border-[#E2E5EB] bg-white text-[11.5px] font-medium text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#141518] transition shrink-0"
          >
            {anyExpanded ? tr("全部折叠", "Collapse all") : tr("全部展开", "Expand all")}
          </button>
        </div>
      </div>

      {/* Diff Cards Scrollable List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5 bg-[#F8F9FC]">
        {loadingDiff && parsedFiles.length === 0 ? (
          <div className="py-8 text-center text-[#94A3B8] text-[12.5px]">
            {tr("加载 Git Diff...", "Loading Git diff...")}
          </div>
        ) : visibleFiles.length === 0 ? (
          <div className="py-8 text-center text-[#94A3B8] text-[12.5px]">
            {tr("没有匹配的变更文件", "No matching changed files")}
          </div>
        ) : (
          visibleFiles.map((file, idx) => renderFileCard(file, idx, false))
        )}
        {truncated && (
          <div className="text-center text-[11px] text-[#94A3B8] py-1">
            {tr("部分超大变更已截断，可点击「查看完整文件」浏览全文", 'Some large changes were truncated. Click "View full file" to see the full content.')}
          </div>
        )}
      </div>

      {reviewModal}
    </div>
  );
};
