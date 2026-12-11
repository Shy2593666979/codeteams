import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("CLI import previews all adapters, supports cancellation and creates a background conversation", async ({}, info) => {
  const data = mkdtempSync(join(tmpdir(), "ct-cli-ui-"));
  const repo = mkdtempSync(join(tmpdir(), "ct-cli-repo-"));
  execFileSync(process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun",
    ["run", resolve("tests/fixtures/seed-chat-navigation.ts"), data, repo], { encoding: "utf8" });
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env, CODETEAMS_USER_DATA_DIR: data, CODETEAMS_USE_COMPILED_CORE: "0" } });
  try {
    const page = await app.firstWindow();
    const project = await page.evaluate(async () => (await window.codeteams.rpc("projects.list") as any[])[0]);
    const before = await page.evaluate(async () => (await window.codeteams.rpc("conversations.list") as any[]).length);
    await page.evaluate(id => { location.hash = `/projects/${id}`; }, project.id);
    await page.getByRole("button", { name: "导入 CLI 对话", exact: true }).click();
    let dialog = page.getByRole("dialog", { name: "导入 CLI 对话" });
    await expect(dialog.getByLabel("来源 Agent").locator("option")).toHaveCount(20);
    const file = { name: "cli-history.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ messages: [
      { role: "user", content: "Keep the existing interface." }, { role: "assistant", content: "Earlier answer from CLI." },
    ] })) };
    await dialog.locator('input[type="file"]').setInputFiles(file);
    await expect(dialog.getByText("Keep the existing interface.", { exact: true })).toBeVisible();
    expect(await page.evaluate(async () => (await window.codeteams.rpc("conversations.list") as any[]).length)).toBe(before);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "导入 CLI 对话", exact: true }).click();
    dialog = page.getByRole("dialog", { name: "导入 CLI 对话" });
    await dialog.locator('input[type="file"]').setInputFiles(file);
    await expect(dialog.getByRole("button", { name: "确认导入", exact: true })).toBeEnabled();
    await expect(dialog.getByLabel("导入方式").locator("option")).toHaveCount(1);
    await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); document.documentElement.style.colorScheme = "dark"; });
    await page.screenshot({ path: info.outputPath("cli-import-dark.png"), animations: "disabled" });
    const dimensions = await dialog.evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1);
    await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "light"); document.documentElement.style.colorScheme = "light"; });
    await page.screenshot({ path: info.outputPath("cli-import-light.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "确认导入", exact: true }).click();
    await expect(page.locator(".ct-chat-composer")).toBeVisible();
    await expect(page.getByText("Earlier answer from CLI.", { exact: true })).toBeVisible();
    const imported = await page.evaluate(async () => {
      const id = location.hash.split("/").at(-1)!;
      return window.codeteams.rpc("conversations.get", { conversationId: id });
    }) as any;
    expect(imported.messages.filter((m: any) => m.metadata?.cliImport)).toHaveLength(2);
    expect(imported.contextDelivery).toBeNull();
    await expect(page.locator(".ct-context-status, .ct-context-details, .ct-context-popover")).toHaveCount(0);
  } finally {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
    } else app.process().kill();
  }
});
