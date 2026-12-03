import type { TurnSegment, TurnToolDiff, TurnToolSegment } from "@codeteams/shared";
import { collectTurnEditedFiles } from "./tool-activity";

export interface TurnFileChange { path: string; diffs: TurnToolDiff[]; added: number; removed: number; approximate: boolean }
export interface TurnReview { files: TurnFileChange[]; seq: number }
export interface TurnOutputAsset {
  /** Workspace-relative path when scope === "workspace", or normalized absolute path when scope === "external" */
  path: string;
  name: string;
  scope: "workspace" | "external";
}

export function isOutputAsset(path: string): boolean {
  return /\.(mp3|wav|ogg|m4a|flac|aac|mp4|mov|webm|png|jpe?g|gif|webp|avif|svg|pdf|docx?|xlsx?|pptx?|zip|7z|tar|gz)$/i.test(path);
}

export function isPreviewableImageAsset(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|avif)$/i.test(path);
}

export function normalizeMarkdownLocalTarget(rawHref: string): string | null {
  let target = rawHref.trim();
  if (!target) return null;
  if (target.startsWith("<") && target.endsWith(">")) {
    target = target.slice(1, -1).trim();
  }
  // Strip optional Markdown link title: path "title"
  const titleSplit = target.match(/^(\S+)\s+["'(]/);
  if (titleSplit?.[1]) target = titleSplit[1];
  if (/^(https?:|mailto:|tel:|#|javascript:|data:)/i.test(target)) return null;
  if (/^file:\/\//i.test(target)) {
    target = target.replace(/^file:\/+/i, (m) =>
      /^file:\/+[A-Za-z]:/i.test(target) ? "" : "/"
    );
  }
  try {
    target = decodeURIComponent(target);
  } catch {
    // Keep raw target if malformed percent-encoding
  }
  target = target.replace(/[?#].*$/, "").replace(/\\/g, "/").trim();
  if (!target || target.includes("\0")) return null;
  return target;
}

export function classifyLocalFilePath(
  rawPath: string,
  workspacePath?: string
): { path: string; scope: "workspace" | "external" } | null {
  const cleaned = normalizeMarkdownLocalTarget(rawPath);
  if (!cleaned) return null;

  const root = workspacePath?.replace(/\\/g, "/").replace(/\/+$/, "");
  const windows = Boolean(
    (root && /^[a-z]:\//i.test(root)) || /^[a-z]:\//i.test(cleaned)
  );
  const comparable = windows ? cleaned.toLowerCase() : cleaned;
  const rootPrefix = root ? `${windows ? root.toLowerCase() : root}/` : null;

  if (rootPrefix && comparable.startsWith(rootPrefix)) {
    const rel = cleaned.slice(rootPrefix.length).replace(/^(\.\/)+/, "");
    if (!rel || rel.split("/").includes("..")) return null;
    return { path: rel, scope: "workspace" };
  }

  const isAbsolute = cleaned.startsWith("/") || /^[a-z]:\//i.test(cleaned);
  if (isAbsolute) {
    if (cleaned.split("/").includes("..")) return null;
    return { path: cleaned, scope: "external" };
  }

  const rel = cleaned.replace(/^(\.\/)+/, "");
  if (!rel || rel.split("/").includes("..")) return null;
  return { path: rel, scope: "workspace" };
}

const MARKDOWN_LINK_OR_IMG_RE = /!?\[[^\]]*\]\(([^)\r\n]+)\)/g;

/**
 * Collect output assets (images, audio, video, docs, archives) produced or displayed in a turn:
 * 1) Edited workspace assets from tool calls
 * 2) Completed image-view / image-generation tool locations (including external generated_images)
 * 3) Local file links/images embedded in assistant Markdown text
 */
export function collectTurnOutputAssets(
  segments: TurnSegment[],
  workspacePath?: string,
  fallbackText?: string
): TurnOutputAsset[] {
  const isWin = Boolean(
    workspacePath && /^[a-z]:[\\/]/i.test(workspacePath)
  );
  const byKey = new Map<string, TurnOutputAsset>();

  const pushCandidate = (rawPath: string) => {
    const classified = classifyLocalFilePath(rawPath, workspacePath);
    if (!classified || !isOutputAsset(classified.path)) return;
    const key =
      isWin || /^[a-z]:\//i.test(classified.path)
        ? `${classified.scope}:${classified.path.toLowerCase()}`
        : `${classified.scope}:${classified.path}`;
    if (byKey.has(key)) return;
    const name = classified.path.split("/").at(-1) || classified.path;
    byKey.set(key, {
      path: classified.path,
      name,
      scope: classified.scope,
    });
  };

  // 1) Workspace edited output assets
  for (const editedPath of collectTurnEditedFiles(segments, workspacePath)) {
    if (isOutputAsset(editedPath)) {
      pushCandidate(editedPath);
    }
  }

  // 2) Completed image-view / image-generation tool calls
  const tools = new Map(
    segments
      .filter((segment): segment is TurnToolSegment => segment.type === "tool")
      .map((tool) => [tool.toolCallId, tool])
  );
  for (const tool of tools.values()) {
    if (tool.status !== "completed") continue;
    const isImageTool =
      /\bview\s+image\b|\bimage\s+generation\b|\bgenerate_image\b/i.test(
        tool.title
      );
    if (!isImageTool) continue;
    for (const loc of tool.locations ?? []) {
      if (loc.path) pushCandidate(loc.path);
    }
    const titlePathMatch = tool.title.match(
      /(?:view\s+image\s+)(.+)$/i
    );
    if (titlePathMatch?.[1]) {
      pushCandidate(titlePathMatch[1].trim().replace(/^["']|["']$/g, ""));
    }
  }

  // 3) Markdown local links & images in text segments (or fallback content)
  const textBlocks = segments
    .filter((s): s is Extract<TurnSegment, { type: "text" }> => s.type === "text")
    .map((s) => s.text);
  if (textBlocks.length === 0 && fallbackText) {
    textBlocks.push(fallbackText);
  }
  for (const text of textBlocks) {
    MARKDOWN_LINK_OR_IMG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MARKDOWN_LINK_OR_IMG_RE.exec(text)) !== null) {
      if (match[1]) pushCandidate(match[1]);
    }
  }

  return [...byKey.values()];
}

function lines(text: string | null) {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

export function countChangedLines(diff: TurnToolDiff) {
  const oldLines = lines(diff.oldText), newLines = lines(diff.newText);
  let start = 0, oldEnd = oldLines.length, newEnd = newLines.length;
  while (start < oldEnd && start < newEnd && oldLines[start] === newLines[start]) start++;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd--; }
  const m = oldEnd - start, n = newEnd - start;
  if (m * n > 2_000_000) return { added: n, removed: m, approximate: true };
  const row = new Uint32Array(n + 1);
  for (let i = 0; i < m; i++) {
    let diagonal = 0;
    for (let j = 0; j < n; j++) {
      const prior = row[j + 1]!;
      row[j + 1] = oldLines[start + i] === newLines[start + j] ? diagonal + 1 : Math.max(row[j + 1]!, row[j]!);
      diagonal = prior;
    }
  }
  const common = row[n]!;
  return { added: n - common, removed: m - common, approximate: false };
}

export function collectTurnChanges(segments: TurnSegment[], workspacePath?: string): TurnFileChange[] {
  const paths = collectTurnEditedFiles(segments, workspacePath);
  const keyFor = (path: string) => workspacePath && /^[a-z]:[\\/]/i.test(workspacePath) ? path.toLowerCase() : path;
  const files = new Map(paths.map(path => [keyFor(path), { path, diffs: [], added: 0, removed: 0, approximate: false } as TurnFileChange]));
  const tools = new Map(segments.filter((segment): segment is TurnToolSegment => segment.type === "tool").map(tool => [tool.toolCallId, tool]));
  for (const tool of tools.values()) {
    if (tool.status !== "completed") continue;
    for (const diff of tool.diffs ?? []) {
      const path = collectTurnEditedFiles([{ ...tool, diffs: [diff], locations: [] }], workspacePath)[0];
      const file = path ? files.get(keyFor(path)) : undefined;
      if (!file) continue;
      const previous = file.diffs.at(-1);
      // Consecutive full snapshots can be combined into this turn's net diff.
      if (previous && previous.newText === diff.oldText) previous.newText = diff.newText;
      else file.diffs.push({ ...diff, path: file.path });
    }
  }
  for (const file of files.values()) for (const diff of file.diffs) {
    const stats = countChangedLines(diff);
    file.added += stats.added; file.removed += stats.removed; file.approximate ||= stats.approximate;
  }
  return [...files.values()];
}
