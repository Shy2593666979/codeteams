import { expect, test } from "bun:test";
import type { TurnToolDiff, TurnToolSegment } from "@codeteams/shared";
import { collectTurnChanges, collectTurnOutputAssets, countChangedLines, isOutputAsset } from "../../apps/desktop/src/renderer/lib/turn-output";

const edit = (id: string, diff: TurnToolDiff): TurnToolSegment => ({ type: "tool", toolCallId: id, kind: "edit", title: id, status: "completed", locations: [], diffs: [diff], rawInputPreview: null, rawOutputPreview: null, contentPreview: null });
test("line counts preserve unchanged context and trailing newline conventions", () => {
  expect(countChangedLines({ path: "a", oldText: "same\r\nold\r\nend\r\n", newText: "same\nnew\nextra\nend\n" })).toEqual({ added: 2, removed: 1, approximate: false });
  expect(countChangedLines({ path: "new", oldText: null, newText: "one\ntwo\n" })).toEqual({ added: 2, removed: 0, approximate: false });
  expect(countChangedLines({ path: "gone", oldText: "one\n", newText: "" })).toEqual({ added: 0, removed: 1, approximate: false });
});
test("consecutive edits produce a net snapshot without mutating message history", () => {
  const first = edit("one", { path: "a.ts", oldText: "a\n", newText: "b\n" });
  const second = edit("two", { path: "a.ts", oldText: "b\n", newText: "c\nd\n" });
  const files = collectTurnChanges([first, second]);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({ added: 2, removed: 1, diffs: [{ path: "a.ts", oldText: "a\n", newText: "c\nd\n" }] });
  expect(first.diffs![0]!.newText).toBe("b\n");
});
test("failed tools and unrelated workspace files cannot leak into a review", () => {
  const failed = { ...edit("fail", { path: "failed.ts", oldText: null, newText: "no" }), status: "failed" };
  expect(collectTurnChanges([failed])).toEqual([]);
  expect(collectTurnChanges([{ ...edit("unknown", { path: "unknown.ts", oldText: null, newText: "" }), diffs: [], locations: [{ path: "unknown.ts" }] }])[0]).toMatchObject({ path: "unknown.ts", diffs: [] });
  expect(isOutputAsset("04_track.MP3")).toBe(true);
  expect(isOutputAsset("report.pdf")).toBe(true);
  expect(isOutputAsset("src/app.tsx")).toBe(false);
});

test("collectTurnOutputAssets extracts Codex View Image tools, Markdown local links, and deduplicates", () => {
  const generatedPng = "C:\\Users\\demo\\.codex\\generated_images\\sess\\exec-1.png";
  const viewImageTool: TurnToolSegment = {
    type: "tool",
    toolCallId: "view-1",
    kind: "read",
    title: `View Image ${generatedPng}`,
    status: "completed",
    locations: [{ path: generatedPng, line: null }],
    rawInputPreview: null,
    rawOutputPreview: null,
    contentPreview: null,
  };
  const assets = collectTurnOutputAssets(
    [
      viewImageTool,
      {
        type: "text",
        text: "已生成：[点击打开图片](C:/Users/demo/.codex/generated_images/sess/exec-1.png)，另有 ![海报](output/poster.png) 和来源 [财联社](https://m.cls.cn/detail/1)。",
      },
    ],
    "D:\\work\\demo"
  );
  expect(assets).toEqual([
    {
      path: "C:/Users/demo/.codex/generated_images/sess/exec-1.png",
      name: "exec-1.png",
      scope: "external",
    },
    {
      path: "output/poster.png",
      name: "poster.png",
      scope: "workspace",
    },
  ]);
});
