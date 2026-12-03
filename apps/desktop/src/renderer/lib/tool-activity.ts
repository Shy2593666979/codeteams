import type { TurnSegment, TurnThoughtSegment, TurnToolSegment } from "@codeteams/shared";

export function toolAction(kind: string): "command" | "edit" | "read" | "other" {
  if (["execute", "command", "shell", "terminal"].includes(kind.toLowerCase())) return "command";
  if (["edit", "write", "move", "delete"].includes(kind.toLowerCase())) return "edit";
  if (kind.toLowerCase() === "read") return "read";
  return "other";
}

/** Only completed tool calls from this message can establish an edited file. */
export function collectTurnEditedFiles(segments: TurnSegment[], workspacePath?: string): string[] {
  const root = workspacePath?.replace(/\\/g, "/").replace(/\/+$/, "");
  const windows = Boolean(root && /^[a-z]:\//i.test(root));
  const files = new Map<string, string>();
  const tools = new Map(segments.filter((segment): segment is TurnToolSegment => segment.type === "tool").map(tool => [tool.toolCallId, tool]));
  for (const tool of tools.values()) {
    if (tool.status !== "completed") continue;
    const paths = tool.diffs?.length
      ? tool.diffs.filter(diff => diff.oldText !== diff.newText).map(diff => diff.path)
      : toolAction(tool.kind) === "edit" ? tool.locations.map(location => location.path) : [];
    for (const rawPath of paths) {
      let path = rawPath.trim().replace(/\\/g, "/");
      if (!path || path.includes("\0")) continue;
      const comparable = windows ? path.toLowerCase() : path;
      const rootPrefix = root ? `${windows ? root.toLowerCase() : root}/` : null;
      if (rootPrefix && comparable.startsWith(rootPrefix)) path = path.slice(rootPrefix.length);
      else if (root && (path.startsWith("/") || /^[a-z]:\//i.test(path))) continue;
      path = path.replace(/^(\.\/)+/, "");
      if (!path || path.split("/").includes("..")) continue;
      const key = windows ? path.toLowerCase() : path;
      if (!files.has(key)) files.set(key, path);
    }
  }
  return [...files.values()];
}

export function summarizeToolActivity(segments: TurnSegment[]): string {
  // A tool update replaces a call, rather than increasing the number of commands.
  const tools = [...new Map(segments.filter((s): s is TurnToolSegment => s.type === "tool").map(s => [s.toolCallId, s])).values()];
  const counts = { command: 0, read: 0, other: 0 };
  const edited = new Set<string>();
  let editsWithoutPaths = 0;
  for (const tool of tools) {
    const kind = toolAction(tool.kind);
    if (kind !== "edit") { counts[kind]++; continue; }
    const paths = [...(tool.diffs ?? []).map(diff => diff.path), ...tool.locations.map(location => location.path)].filter(Boolean);
    if (!paths.length) editsWithoutPaths++;
    for (const path of paths) edited.add(path.replace(/\\/g, "/"));
  }
  const parts: string[] = [];
  if (counts.command) parts.push(`运行了 ${counts.command} 条命令`);
  if (edited.size) parts.push(`编辑了 ${edited.size} 个文件`);
  if (editsWithoutPaths) parts.push(`执行了 ${editsWithoutPaths} 次编辑`);
  if (counts.read) parts.push(`读取了 ${counts.read} 次`);
  if (counts.other) parts.push(`执行了 ${counts.other} 项其他操作`);
  if (parts.length) return parts.join("、");
  if (segments.some(segment => segment.type === "plan")) return "执行计划";
  const elapsed = segments.reduce((sum, s) => sum + (s.type === "thought" ? s.durationMs ?? 0 : 0), 0);
  if (elapsed >= 1000) {
    const seconds = Math.round(elapsed / 1000);
    return seconds < 60 ? `用时 ${seconds} 秒` : `用时 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  }
  return "思考过程";
}

export function groupTurnSegments(segments: TurnSegment[]) {
  const blocks: Array<{ kind: "text"; text: string } | { kind: "thought"; segment: TurnThoughtSegment } | { kind: "activity"; segments: TurnSegment[] }> = [];
  for (const segment of segments) {
    if (segment.type === "text") blocks.push({ kind: "text", text: segment.text });
    else if (segment.type === "thought") blocks.push({ kind: "thought", segment });
    else {
      const last = blocks.at(-1);
      if (last?.kind === "activity") last.segments.push(segment);
      else blocks.push({ kind: "activity", segments: [segment] });
    }
  }
  return blocks;
}
