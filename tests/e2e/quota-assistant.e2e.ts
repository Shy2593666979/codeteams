import { test, expect, _electron as electron } from "@playwright/test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { defaultQuotaConfig } from "../../apps/desktop/src/main/toolkit/quota-assistant/service";

test("Quota card config, search, inbox and narrow layout without real Codex requests", async ({}, testInfo) => {
  const data = mkdtempSync(join(tmpdir(), "ct-quota-ui-"));
  const dir = join(data, "toolkit/quota-assistant"); mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, config: defaultQuotaConfig, observation: { account: "fixture", bucket: "codex", used: 28, observedAt: Date.now(), resetsAt: Date.now() + 3600_000 }, notices: [{ id: "fixture-reset", title: "Codex 额度已恢复", body: "五小时额度剩余 72%", at }], notified: [], attemptedAt: 0, attemptedDay: "" }));
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env, CODETEAMS_USER_DATA_DIR: data, CODETEAMS_USE_COMPILED_CORE: "0" } });
  try {
    const page = await app.firstWindow(); await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("link", { name: "工具箱", exact: true }).click();
    const card = page.getByTestId("quota-assistant-card");
    await expect(card.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    await expect(card).toContainText("72%");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("codeteams.notifications.v1") || "[]").filter((n: any) => n.id === "quota-fixture-reset").length)).toBe(1);
    const siblings = page.locator(".ct-toolkit-grid > article:not(.ct-quota-card)");
    const originalHeights = await siblings.evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
    await card.getByRole("button", { name: "配置", exact: true }).click();
    const drawer = page.locator(".ct-toolkit aside");
    await expect(drawer.getByRole("button", { name: "保存配置", exact: true })).toBeVisible();
    const expandedHeights = await siblings.evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
    expandedHeights.forEach((height, index) => expect(Math.abs(height - originalHeights[index]!)).toBeLessThan(2));
    await page.screenshot({ path: testInfo.outputPath("independent-card-heights.png") });
    await drawer.getByLabel("提前开启时间").fill("08:10");
    await drawer.getByLabel("仅工作日").uncheck();
    await drawer.getByRole("button", { name: "保存配置", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    const stored = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    expect(stored.config).toMatchObject({ enabled: false, time: "08:10", weekdaysOnly: false });
    expect(stored.attemptedAt).toBe(0);
    await page.getByLabel("搜索工具或任务", { exact: true }).fill("Codex");
    await expect(page.locator(".ct-toolkit article")).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath("quota-card.png") });
    await card.getByRole("button", { name: "配置", exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath("quota-config.png") });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(960, 780));
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await drawer.getByRole("button", { name: "关闭额度配置" }).click();
    await page.getByLabel("搜索工具或任务", { exact: true }).fill("not-found-at-all");
    await expect(page.getByText("暂无匹配的工具。", { exact: true })).toBeVisible();
  } finally {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch { /* The isolated app may already have exited. */ }
    } else await app.close();
  }
});
