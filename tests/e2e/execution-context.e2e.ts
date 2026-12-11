import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("context delivery stays in the backend without extra chat UI", async ({}, info) => {
  const data = mkdtempSync(join(tmpdir(), "ct-context-ui-"));
  const repo = mkdtempSync(join(tmpdir(), "ct-context-repo-"));
  const ids = JSON.parse(execFileSync(process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun",
    ["run", resolve("tests/fixtures/seed-chat-navigation.ts"), data, repo], { encoding: "utf8" }));
  const launch = () => electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env,
    CODETEAMS_USER_DATA_DIR: data, CODETEAMS_USE_COMPILED_CORE: "0", MOCK_DELAY_MS: "200", MOCK_ACTIVITY_DELAY_MS: "400" } });
  let app = await launch();
  const stop = async () => {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
    } else app.process().kill();
  };
  try {
    let page = await app.firstWindow();
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.empty);
    await page.locator(".ct-chat-composer").waitFor();
    await page.evaluate(id => window.codeteams.rpc("conversations.send", { conversationId: id, content: "约束：保留用户原有改动", permissionMode: "ask" }), ids.empty);
    await expect(page.locator(".ct-context-status, .ct-context-details, .ct-context-popover")).toHaveCount(0);
    const delivery = await page.evaluate(async id => (await window.codeteams.rpc("conversations.get", { conversationId: id }) as any).contextDelivery, ids.empty);
    expect(delivery.status).toBe("completed");
    expect(delivery.packet.sections.some((s: any) => s.kind === "working_state" && s.content.includes("保留用户原有改动"))).toBe(true);
    expect((await page.evaluate(id => window.codeteams.rpc("conversations.getWorkingState", { conversationId: id }), ids.empty) as any).version).toBe(1);
    await page.screenshot({ path: info.outputPath("chat-without-context-ui.png") });
    await stop();
    app = await launch();
    page = await app.firstWindow();
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.empty);
    await page.locator(".ct-chat-composer").waitFor();
    await page.evaluate(id => window.codeteams.rpc("conversations.send", { conversationId: id, content: "Continue after restart.", permissionMode: "ask" }), ids.empty);
    await expect.poll(() => page.evaluate(async id => (await window.codeteams.rpc("conversations.get", { conversationId: id }) as any).contextDelivery?.packet.recoveryMode, ids.empty)).toBe("rebuilt");
    await expect(page.locator(".ct-context-status, .ct-context-details, .ct-context-popover")).toHaveCount(0);
    await page.evaluate(id => window.codeteams.rpc("conversations.send", { conversationId: id, content: "Inspect once more.", async: true, permissionMode: "ask" }), ids.empty);
    await expect.poll(() => page.evaluate(async id => (await window.codeteams.rpc("conversations.get", { conversationId: id }) as any).contextDelivery?.status, ids.empty)).toBe("sent");
    await page.evaluate(id => window.codeteams.rpc("conversations.cancel", { conversationId: id }), ids.empty);
    await expect.poll(() => page.evaluate(async id => (await window.codeteams.rpc("conversations.get", { conversationId: id }) as any).contextDelivery?.status, ids.empty)).toBe("uncertain");
    await expect(page.locator(".ct-context-status, .ct-context-details, .ct-context-popover")).toHaveCount(0);
  } finally { await stop(); }
});
