import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InlineActivityDisclosure } from "../../apps/desktop/src/renderer/components/AcpActivityPanel";
import type { TurnToolSegment, TurnSegment } from "@codeteams/shared";
import { collectTurnEditedFiles, groupTurnSegments, summarizeToolActivity } from "../../apps/desktop/src/renderer/lib/tool-activity";
import { TurnEditedFiles } from "../../apps/desktop/src/renderer/components/TurnEditedFiles";

const tool = (id: string, kind: string, paths: string[] = []): TurnToolSegment => ({ type: "tool", toolCallId: id, title: id, kind, status: "completed", locations: paths.map(path => ({ path })), rawInputPreview: null, rawOutputPreview: null, contentPreview: null });

test("edited files come only from completed edits or explicit diffs in this turn", () => {
  const failed = { ...tool("failed", "edit", ["failed.py"]), status: "failed" };
  const pending = { ...tool("pending", "write", ["pending.py"]), status: "in_progress" };
  const patch = { ...tool("patch", "execute"), diffs: [{ path: "patched.py", oldText: "old", newText: "new" }] };
  const unchanged = { ...tool("same", "edit", ["same.py"]), diffs: [{ path: "same.py", oldText: "same", newText: "same" }] };
  expect(collectTurnEditedFiles([tool("read", "read", ["read.py"]), tool("cmd", "execute", ["command.py"]), failed, pending, unchanged, patch, tool("write", "write", ["new.py"])])).toEqual(["patched.py", "new.py"]);
});

test("edited paths normalize to the workspace and reject outside paths", () => {
  expect(collectTurnEditedFiles([
    tool("one", "edit", ["C:\\Repo\\src\\app.ts", "./src/app.ts", "C:/Elsewhere/private.txt", "../outside.txt"]),
    tool("two", "write", ["c:/repo/src/APP.ts"]),
  ], "C:\\Repo")).toEqual(["src/app.ts"]);
});

test("read-only turns and legacy messages do not show a changed-file panel", () => {
  const edited = tool("edit", "edit", ["scripts/check_ip.py"]);
  expect(collectTurnEditedFiles([edited])).toEqual(["scripts/check_ip.py"]);
  expect(collectTurnEditedFiles([tool("status", "execute"), { type: "text", text: "当前时间" }])).toEqual([]);
  expect(renderToStaticMarkup(React.createElement(TurnEditedFiles, { segments: [], onOpenFile: () => {} }))).toBe("");
});

test("activity summaries count commands and distinct files rather than generic operations", () => {
  const segments = [tool("cmd-1", "execute"), tool("cmd-2", "shell"), tool("edit-1", "edit", ["src/app.ts"]), tool("edit-2", "write", ["src/app.ts"])];
  expect(summarizeToolActivity(segments)).toBe("运行了 2 条命令、编辑了 1 个文件");
});

test("updated calls are deduplicated, and unknown edit paths are not invented", () => {
  expect(summarizeToolActivity([tool("cmd", "command"), tool("cmd", "command")])).toBe("运行了 1 条命令");
  expect(summarizeToolActivity([tool("edit", "edit")])).toBe("执行了 1 次编辑");
  expect(summarizeToolActivity([tool("read", "read"), tool("search", "search")])).toBe("读取了 1 次、执行了 1 项其他操作");
});

test("activity grouping preserves text and tool chronology across multiple summaries", () => {
  const first = tool("first", "execute"), second = tool("second", "edit", ["a.ts"]);
  const thought: TurnSegment = { type: "thought", text: "检查结果" };
  const segments: TurnSegment[] = [first, { type: "text", text: "结果说明" }, second, thought];
  expect(groupTurnSegments(segments)).toEqual([{ kind: "activity", segments: [first] }, { kind: "text", text: "结果说明" }, { kind: "activity", segments: [second] }, { kind: "thought", segment: thought }]);
});

test("thoughts interrupt tool groups and never become nested execution details", () => {
  const first = tool("first", "execute"), second = tool("second", "execute");
  const thought: TurnSegment = { type: "thought", text: "检查命令结果", durationMs: 1200 };
  expect(groupTurnSegments([thought, first, thought, second, thought])).toEqual([
    { kind: "thought", segment: thought }, { kind: "activity", segments: [first] },
    { kind: "thought", segment: thought }, { kind: "activity", segments: [second] },
    { kind: "thought", segment: thought },
  ]);
});

test("running activity groups open while completed and historical groups collapse", () => {
  const running = { ...tool("git status", "execute"), status: "in_progress" };
  const live = renderToStaticMarkup(React.createElement(InlineActivityDisclosure, { segments: [running], isActive: true }));
  expect(live).toContain('aria-expanded="true"');
  expect(live).toContain("正在运行");
  expect(live).toContain('data-state="running"');
  const done = renderToStaticMarkup(React.createElement(InlineActivityDisclosure, { segments: [tool("git status", "execute")], isActive: true }));
  expect(done).toContain('aria-expanded="false"');
  expect(done).not.toContain("正在运行");
  const historical = renderToStaticMarkup(React.createElement(InlineActivityDisclosure, { segments: [tool("git status", "execute")] }));
  expect(historical).toContain('aria-expanded="false"');
  expect(historical).not.toContain("ct-acp-compact");
});
