import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("Monochrome chat keeps tool details, readable code, brand logos and status colors", async ({}, testInfo) => {
  const dataDir = mkdtempSync(join(tmpdir(), "ct-mono-data-"));
  const projectDir = mkdtempSync(join(tmpdir(), "ct-mono-repo-"));
  const bun = process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun";
  const ids = JSON.parse(execFileSync(bun, ["run", resolve("tests/fixtures/seed-chat-navigation.ts"), dataDir, projectDir], {
    encoding: "utf8",
    env: { ...process.env, MOCK_COMPLETION_REPORT: "1" },
  }));
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env, CODETEAMS_USER_DATA_DIR: dataDir, CODETEAMS_USE_COMPILED_CORE: "0" } });
  try {
    const page = await app.firstWindow();
    await page.locator(".ct-sidebar").waitFor();
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.monochrome);
    const report = page.locator(".ct-chat-completion-report");
    await expect(report.getByRole("heading", { name: "任务完成报告" })).toBeVisible();
    const processDetails = report.locator("details");
    await expect(processDetails.locator(".ct-chat-completion-process-body")).toBeHidden();
    await expect(report.locator(".ct-chat-file-link")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.locator(".ct-chat-scrollport").evaluate(el => { el.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath("monochrome-chat.png") });
    await processDetails.locator("summary").click();
    await expect(processDetails.getByText(/先核对项目说明/)).toBeVisible();
    await expect(page.getByRole("button", { name: /运行了 2 条命令/ })).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: /运行了 2 条命令/ }).click();
    await expect(page.locator(".ct-acp-activity")).toHaveCount(3);
    await page.locator(".ct-activity-group").first().evaluate(element => element.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: testInfo.outputPath("activity-typography-expanded.png") });
    const code = page.locator(".ct-markdown code").filter({ hasText: "src/evalweave/" });
    await expect(code).toHaveCSS("color", "rgb(39, 39, 42)");
    await expect(code).toHaveCSS("background-color", "rgb(244, 244, 245)");
    await expect(page.locator(".ct-acp-activity").first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.locator(".ct-acp-activity").first().getByText("执行失败", { exact: true })).toBeVisible();
    await expect(page.locator(".ct-acp-activity").first()).toHaveAttribute("data-state", "failed");
    await expect(page.locator(".ct-acp-activity").last()).toHaveAttribute("data-state", "completed");
    await expect(page.locator(".ct-acp-activity").first().getByText("已运行", { exact: true })).toBeVisible();
    await page.locator(".ct-acp-activity").first().getByRole("button").click();
    await expect(page.getByText("Windows process startup error 1385", { exact: true }).first()).toBeVisible();
  } finally {
    // Isolated read-only fixture: do not wait on an unrelated native quit dialog.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else app.process().kill();
  }
});
