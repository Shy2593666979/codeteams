import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("voice typing focuses the composer, invokes Windows IPC and preserves Chinese input", async () => {
  test.skip(process.platform !== "win32", "Windows voice typing required");
  const helper = resolve("apps/desktop/resources/bin/codeteams-speech.exe");
  test.skip(!existsSync(helper), "Build the speech helper first");
  const dir = mkdtempSync(join(tmpdir(), "ct-typing-e2e-"));
  const bundle = join(dir, "typing-ipc.cjs");
  const bun = join(process.env.USERPROFILE!, ".bun/bin/bun.exe");
  execFileSync(bun, ["build", resolve("tests/fixtures/speech-typing-ipc.ts"), "--target=node", "--format=cjs", "--external=electron", "--outfile", bundle], { windowsHide: true });
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: {
    ...process.env, CODETEAMS_USER_DATA_DIR: join(dir, "data"), CODETEAMS_USE_COMPILED_CORE: "0",
  } });
  try {
    const page = await app.firstWindow();
    await page.locator(".ct-voice-button").waitFor();
    await app.evaluate(({ ipcMain, BrowserWindow }, args) => {
      BrowserWindow.getAllWindows()[0]!.focus();
      ipcMain.removeHandler("codeteams:speech");
      process.getBuiltinModule("module").createRequire(args.bundle)(args.bundle).install(args.helper);
    }, { bundle, helper });
    const input = page.locator("textarea").first();
    await input.fill("中文草稿");
    await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(2, 2));
    await page.locator(".ct-voice-button").click();
    await expect(input).toBeFocused();
    await expect(page.locator(".ct-voice-button")).toBeEnabled();
    const calls = await app.evaluate((_, path) => process.getBuiltinModule("module").createRequire(path)(path).getCalls(), bundle);
    expect(calls).toHaveLength(1);
    expect(BigInt(calls[0])).toBeGreaterThan(0n);
    await expect(input).toHaveValue("中文草稿");
    // System typing must use the textarea's standard input/onChange path.
    await page.keyboard.insertText("系统语音");
    await expect(input).toHaveValue("中文系统语音草稿");
    await expect(page.locator(".ct-voice-error")).toHaveCount(0);
  } finally {
    execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  }
});
