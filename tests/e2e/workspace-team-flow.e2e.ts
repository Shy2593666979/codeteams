import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("Temporary team DAG opens in the workspace and displays review, rework and delivery", async ({}, testInfo) => {
  const data = mkdtempSync(join(tmpdir(), "ct-flow-data-"));
  const projectPath = mkdtempSync(join(tmpdir(), "ct-flow-project-"));
  writeFileSync(join(projectPath, "README.md"), "# Demo project\n");
  const bun = process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun";
  const ids = JSON.parse(execFileSync(bun, ["run", resolve("tests/fixtures/seed-team-flow.ts"), data, projectPath], { encoding: "utf8" })) as { projectId: string; conversationId: string };
  const app = await electron.launch({
    args: [resolve("apps/desktop")],
    env: { ...process.env, CODETEAMS_USER_DATA_DIR: data, CODETEAMS_USE_COMPILED_CORE: "0", MOCK_FLOW_REVIEW_MS: "10000" },
  });
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".ct-sidebar").waitFor();
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.conversationId);
    await expect(page.getByTestId("chat-header-title")).toHaveText("协作流程预览");
    await page.evaluate(async ids => {
      await window.codeteams.rpc("team.start", {
        ...ids, teamMode: true, input: "@Codex 你帮我看下当前项目还需要什么优化的，@WorkBuddy 你帮我看下codex做的怎么样",
      });
    }, ids);
    const flow = page.getByTestId("workspace-team-flow");
    await expect(flow).toBeVisible();
    await expect(flow.getByRole("button", { name: /正在执行.*复核建议/ })).toBeVisible();
    await expect(flow.getByRole("button", { name: /等待上游.*汇总/ })).toBeVisible();
    await expect(flow.locator(".ct-office-avatar img").first()).toBeVisible();
    await expect(flow.getByRole("progressbar")).toHaveAttribute("max", "3");
    await expect(flow.getByRole("button", { name: /按需安排 补充分析/ })).toHaveAttribute("aria-disabled", "true");
    await expect(flow.locator(".ct-team-flow-head,.ct-office-clip,.ct-office-sparkles,.ct-office-footer")).toHaveCount(0);
    const balanced = () => flow.locator(".ct-team-flow-view").evaluate(element => {
      const view = element.getBoundingClientRect();
      const graph = element.querySelector(".ct-team-flow-graph")!.getBoundingClientRect();
      return Math.abs((graph.top - view.top) - (view.bottom - graph.bottom));
    });
    await expect.poll(balanced).toBeLessThan(12);
    await flow.screenshot({ path: testInfo.outputPath("team-flow-live.png") });
    await page.locator(".ct-chat-drawer").screenshot({ path: testInfo.outputPath("team-office-workspace.png") });
    await page.screenshot({ path: testInfo.outputPath("team-office-desktop.png") });
    const metrics = await page.locator(".ct-chat-drawer").evaluate(panel => {
      const origin = panel.getBoundingClientRect();
      return [...panel.querySelectorAll<HTMLElement>(".ct-team-flow-node")]
        .map(item => {
          const box = item.getBoundingClientRect();
          const text = item.querySelector<HTMLElement>("strong") ?? item;
          const css = getComputedStyle(text);
          return { text: item.textContent, x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height, fontSize: css.fontSize, fontWeight: css.fontWeight };
        });
    });
    writeFileSync(testInfo.outputPath("team-office-metrics.json"), JSON.stringify(metrics, null, 2));
    await page.locator(".ct-chat-drawer").evaluate(element => (element as HTMLElement).style.setProperty("width", "340px", "important"));
    await expect(flow.locator(".ct-team-flow-view")).toBeVisible();
    await expect.poll(() => flow.locator(".ct-team-flow-view").evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await flow.screenshot({ path: testInfo.outputPath("team-office-narrow.png") });
    const fits = await flow.evaluate(element => {
      const viewport = element.getBoundingClientRect();
      return [...element.querySelectorAll<HTMLElement>(".ct-team-flow-node")]
        .every(item => item.getBoundingClientRect().right <= viewport.right + 1);
    });
    expect(fits).toBe(true);
    await page.locator(".ct-chat-drawer").evaluate(element => (element as HTMLElement).style.removeProperty("width"));
    await expect(flow.getByRole("button", { name: /WorkBuddy.*需补充.*复核/ })).toBeVisible({ timeout: 15000 });
    await expect(flow.getByRole("button", { name: /已完成.*汇总建议/ })).toBeVisible();
    await flow.getByRole("button", { name: /已完成.*汇总建议/ }).click();
    const viewReply = flow.getByRole("button", { name: "在聊天中查看回复" });
    await expect(viewReply).toBeVisible();
    await viewReply.click();
    await expect(page.locator("[data-team-task='summary']")).toBeFocused();
    await flow.screenshot({ path: testInfo.outputPath("team-flow-complete.png") });
    await page.locator(".ct-workspace-file-tab").filter({ has: page.getByRole("button", { name: "协作", exact: true }) }).hover();
    await page.getByRole("button", { name: "关闭 协作" }).click();
    await expect(flow).toHaveCount(0);
  } finally {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* Already closed. */ }
    } else await app.close();
  }
});
