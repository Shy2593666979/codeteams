import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("independent chats in one project can run together and stopping one leaves the other active", async () => {
  const data = mkdtempSync(join(tmpdir(), "ct-independent-ui-"));
  const repo = mkdtempSync(join(tmpdir(), "ct-independent-repo-"));
  const ids = JSON.parse(execFileSync(process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun",
    ["run", resolve("tests/fixtures/seed-chat-navigation.ts"), data, repo], { encoding: "utf8" }));
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env,
    CODETEAMS_USER_DATA_DIR: data, CODETEAMS_USE_COMPILED_CORE: "0", MOCK_DELAY_MS: "1000", MOCK_ACTIVITY_DELAY_MS: "300" } });
  try {
    const page = await app.firstWindow();
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.empty);
    await page.locator(".ct-chat-composer textarea").fill("FIRST_PRIVATE_CURRENT_REQUEST");
    await page.locator(".ct-chat-composer").getByRole("button", { name: "开始任务", exact: true }).click();
    await expect.poll(() => page.evaluate(async id => (await window.codeteams.rpc("conversations.get", { conversationId: id }) as any).contextDelivery?.status, ids.empty)).toBe("sent");
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.single);
    await page.locator(".ct-chat-composer textarea").fill("SECOND_PRIVATE_CURRENT_REQUEST");
    await page.locator(".ct-chat-composer").getByRole("button", { name: "开始任务", exact: true }).click();
    await expect.poll(() => page.evaluate(async id => (await window.codeteams.rpc("conversations.get", { conversationId: id }) as any).contextDelivery?.status, ids.single)).toBe("sent");
    const details = await page.evaluate(async ids => Promise.all([ids.empty, ids.single].map(conversationId => window.codeteams.rpc("conversations.get", { conversationId }))), ids) as any[];
    expect(details.every(d => d.activeTurn?.state === "running")).toBe(true);
    expect(details[0].contextDelivery.packet.executionSessionId).not.toBe(details[1].contextDelivery.packet.executionSessionId);
    expect(JSON.stringify(details[0].contextDelivery.packet)).not.toContain("SECOND_PRIVATE_CURRENT_REQUEST");
    expect(JSON.stringify(details[1].contextDelivery.packet)).not.toContain("FIRST_PRIVATE_CURRENT_REQUEST");
    await expect(page.getByText(/Workspace for project|同一项目的对话.+仍在处理中/)).toHaveCount(0);
    await page.evaluate(id => window.codeteams.rpc("conversations.cancel", { conversationId: id }), ids.empty);
    expect((await page.evaluate(async id => window.codeteams.rpc("conversations.get", { conversationId: id }), ids.single) as any).activeTurn?.state).toBe("running");
    await page.evaluate(id => window.codeteams.rpc("conversations.cancel", { conversationId: id }), ids.single);
  } finally {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
    } else app.process().kill();
  }
});
