import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("activity styles preview independently, apply to chat and persist across reload", async ({}, info) => {
  const data = mkdtempSync(join(tmpdir(), "ct-activity-styles-"));
  const repo = mkdtempSync(join(tmpdir(), "ct-activity-styles-repo-"));
  const ids = JSON.parse(execFileSync(process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun",
    ["run", resolve("tests/fixtures/seed-chat-navigation.ts"), data, repo], { encoding: "utf8" }));
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env, CODETEAMS_USER_DATA_DIR: data, CODETEAMS_USE_COMPILED_CORE: "0" } });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.locator(".ct-sidebar").waitFor();
    await page.evaluate(() => { location.hash = "/settings"; });
    const picker = page.getByRole("region", { name: "工具与思考样式" });
    await expect(picker.locator(".ct-activity-style-option")).toHaveCount(4);
    await expect(picker.getByRole("button", { name: "简洁文字", exact: true })).toHaveAttribute("aria-pressed", "true");
    await picker.screenshot({ path: info.outputPath("activity-styles-light.png"), animations: "disabled" });
    await picker.getByRole("button", { name: "浅底标签", exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await window.codeteams.rpc("settings.getAll") as any).chatActivityStyle)).toBe("label");
    // The other three previews retain their own styles when the global selection changes.
    for (const style of ["plain", "label", "flow", "terminal"]) {
      await expect(picker.locator(`.ct-activity-disclosure[data-activity-style="${style}"]`)).toHaveCount(3);
    }
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.monochrome);
    const group = page.locator(".ct-activity-group").first();
    await expect(group).toHaveAttribute("data-activity-style", "label");
    await group.locator(":scope > button").click();
    await expect(group.locator(".ct-acp-activity")).toHaveCount(3);
    await page.evaluate(() => { location.hash = "/settings"; });
    const flow = picker.getByRole("button", { name: "细线流程", exact: true });
    await flow.focus(); await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(async () => (await window.codeteams.rpc("settings.getAll") as any).chatActivityStyle)).toBe("flow");
    await page.reload();
    await expect(flow).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "暗色", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await picker.screenshot({ path: info.outputPath("activity-styles-dark.png"), animations: "disabled" });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setMinimumSize(760, 600);
      window.setSize(880, 900);
    });
    await expect.poll(() => page.evaluate(() => innerWidth <= 880)).toBe(true);
    await picker.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect.poll(() => picker.locator(".ct-activity-style-option").evaluateAll(elements => {
      const left = elements[0]!.getBoundingClientRect().left;
      return elements.every(element => Math.abs(element.getBoundingClientRect().left - left) < 1);
    })).toBe(true);
    await picker.getByRole("button", { name: "终端等宽", exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await window.codeteams.rpc("settings.getAll") as any).chatActivityStyle)).toBe("terminal");
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.monochrome);
    await expect(group).toHaveAttribute("data-activity-style", "terminal");
    expect(errors).toEqual([]);
  } finally {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
    } else app.process().kill();
  }
});
