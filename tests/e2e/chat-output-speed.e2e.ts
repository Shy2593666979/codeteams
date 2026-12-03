import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("Output speed starts on send and expires three seconds after completion", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ct-speed-data-"));
  const projectDir = mkdtempSync(join(tmpdir(), "ct-speed-project-"));
  const bun = process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun";
  const ids = JSON.parse(execFileSync(bun, ["run", resolve("tests/fixtures/seed-chat-navigation.ts"), dataDir, projectDir], { encoding: "utf8" }));
  const app = await electron.launch({
    args: [resolve("apps/desktop")],
    env: {
      ...process.env,
      CODETEAMS_USER_DATA_DIR: dataDir,
      CODETEAMS_USE_COMPILED_CORE: "0",
      MOCK_DELAY_MS: "1000",
      MOCK_ACTIVITY_DELAY_MS: "700",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.locator(".ct-sidebar").waitFor();
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.empty);
    const speed = page.locator(".ct-output-speed");
    const draft = page.locator(".ct-chat-composer textarea");
    await draft.fill("Measure the chat output speed");
    await expect(speed).toHaveCount(0);
    await page.locator(".ct-chat-composer").getByRole("button", { name: "开始任务", exact: true }).click();
    await expect(speed).toHaveText("0.0 Tokens/s");
    await expect(speed).toHaveAttribute("data-phase", "waiting");
    await expect(speed).toHaveAttribute("data-phase", "streaming", { timeout: 15_000 });
    await expect(speed).toHaveAttribute("data-source", "tokenizer");
    await expect(speed).toHaveAttribute("data-phase", "finished", { timeout: 15_000 });

    const finishedAt = Date.now();
    await expect(speed).toHaveText(/^\d+\.\d Tokens\/s$/);
    await expect(speed).not.toHaveText("0.0 Tokens/s");
    const latestFooter = page.locator(".ct-turn-footer").last();
    await expect(latestFooter).toContainText(/Tokens/);
    const copy = latestFooter.getByRole("button", { name: "复制", exact: true });
    await expect(copy).toHaveText("");
    await copy.click();
    await expect(latestFooter.getByRole("button", { name: "已复制", exact: true })).toBeVisible();
    await expect(speed).toHaveCount(0);
    expect(Date.now() - finishedAt).toBeGreaterThanOrEqual(2_500);

    await draft.fill("Measure a second turn");
    await page.locator(".ct-chat-composer").getByRole("button", { name: "开始任务", exact: true }).click();
    await expect(speed).toHaveText("0.0 Tokens/s");
    await page.evaluate(id => window.codeteams.rpc("conversations.cancel", { conversationId: id }), ids.empty);
    await expect(speed).toHaveAttribute("data-phase", "finished");
    await expect(speed).toHaveCount(0);
  } finally {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      } catch { /* Electron may already have exited. */ }
    } else {
      await app.close();
    }
  }
});
