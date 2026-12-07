import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("Reference chat workspace: tabs, aligned composer, real files, terminal, diff and narrow layout", async ({}, testInfo) => {
  const dataDir = mkdtempSync(join(tmpdir(), "ct-workspace-ui-"));
  const projectDir = mkdtempSync(join(tmpdir(), "ct-workspace-project-"));
  writeFileSync(join(projectDir, "README.md"), "# Chat workspace preview\n\nA local fixture for file preview.\n");
  mkdirSync(join(projectDir, "src"));
  writeFileSync(join(projectDir, "src", "index.ts"), "export const ready = true;\n");
  const wav = Buffer.alloc(8044, 128);
  wav.write("RIFF", 0); wav.writeUInt32LE(8036, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(8000, 40);
  writeFileSync(join(projectDir, "output.wav"), wav);
  writeFileSync(join(projectDir, "preview.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=", "base64"));
  execFileSync("git", ["init", "-b", "main", projectDir]);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: projectDir, stdio: "pipe" });
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture main");
  git("switch", "-c", "feature/demo");
  writeFileSync(join(projectDir, "README.md"), "# Feature branch preview\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture feature");
  git("switch", "main");
  const bun = process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun";
  const ids = JSON.parse(execFileSync(bun, ["run", resolve("tests/fixtures/seed-chat-navigation.ts"), dataDir, projectDir], { encoding: "utf8" }));
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env, CODETEAMS_USER_DATA_DIR: dataDir, CODETEAMS_USE_COMPILED_CORE: "0", MOCK_DELAY_MS: "900", MOCK_ACTIVITY_DELAY_MS: "700" } });
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.locator(".ct-sidebar").waitFor();
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.monochrome);
    await expect(page.getByRole("tab", { name: "查看当前的项目" })).toHaveAttribute("aria-selected", "true");
    const sidebar = page.locator(".ct-sidebar");
    const searchInput = sidebar.getByRole("textbox", { name: "搜索对话或项目" });
    await expect(searchInput).toHaveCount(0);
    const addDirectory = sidebar.getByRole("button", { name: "打开项目目录", exact: true });
    const searchButton = sidebar.getByRole("button", { name: "搜索对话或项目", exact: true });
    expect((await searchButton.boundingBox())!.x).toBeGreaterThan((await addDirectory.boundingBox())!.x);
    await expect(addDirectory).toHaveText("");
    await searchButton.click();
    await expect(searchInput).toBeFocused();
    await searchInput.fill("单轮对话");
    await expect(sidebar.getByText("单轮对话", { exact: true })).toBeVisible();
    await expect(sidebar.getByText("查看当前的项目", { exact: true })).toHaveCount(0);
    await searchInput.press("Escape");
    await expect(searchInput).toHaveCount(0);
    await expect(sidebar.getByText("查看当前的项目", { exact: true })).toBeVisible();
    await page.keyboard.press("Control+k");
    await expect(searchInput).toBeFocused();
    await searchInput.press("Escape");
    const drawer = page.locator(".ct-chat-drawer");
    await expect(drawer).toBeVisible();
    await expect(page.locator(".ct-output-speed")).toHaveCount(0);
    await expect(page.locator(".ct-chat-composer-wrap")).toHaveCSS("padding-top", "0px");
    await expect(page.locator(".ct-chat-transcript")).toHaveCSS("overflow", "hidden");
    const codexSvg = await page.evaluate(async () => {
      const logos = await window.codeteams.getAgentLogos();
      return atob(logos.codex!.dataUri!.split(",")[1]!);
    });
    expect(codexSvg).toMatch(/#(?:18181B|111113)/);
    expect(codexSvg).not.toContain("#10A37F");
    await expect(page.locator(".ct-chat-assistant > .ct-chat-agent-heading").first()).toBeVisible();
    await expect(page.locator(".ct-chat-assistant > .ct-chat-agent-heading").first().getByRole("img", { name: "Codex", exact: true })).toBeVisible();
    const body = await page.locator(".ct-chat-response-content").first().boundingBox();
    const composer = await page.locator(".ct-chat-composer").boundingBox();
    expect(Math.abs(body!.x - composer!.x)).toBeLessThan(2);
    await expect(page.locator(".ct-chat-response-content").first()).toHaveCSS("padding-left", "44px");
    const agentName = await page.locator(".ct-chat-agent-heading").first().locator(":scope > span").nth(1).boundingBox();
    const firstTextBlock = await page.locator(".ct-chat-response-content").first().locator(":scope > div").first().boundingBox();
    expect(Math.abs(firstTextBlock!.x - agentName!.x)).toBeLessThan(2);
    const checkComposerCentered = async () => {
      const main = (await page.locator(".ct-chat-main").boundingBox())!;
      const input = (await page.locator(".ct-chat-composer").boundingBox())!;
      expect(Math.abs((input.x + input.width / 2) - (main.x + main.width / 2))).toBeLessThan(2);
    };
    await page.getByRole("button", { name: "工作区", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    expect(Math.abs((await page.locator(".ct-chat-composer").boundingBox())!.width - composer!.width)).toBeLessThan(2);
    await checkComposerCentered();
    await page.screenshot({ path: testInfo.outputPath("composer-workspace-closed.png") });
    await page.getByRole("button", { name: "工作区", exact: true }).click();
    await expect(drawer).toBeVisible();
    await checkComposerCentered();
    await drawer.getByRole("button", { name: "README.md", exact: true }).click();
    await expect(drawer).toContainText("Chat workspace preview");
    const contextStrip = page.locator(".ct-chat-context-strip");
    await expect(contextStrip).not.toContainText("本机");
    const branchTrigger = contextStrip.getByRole("button", { name: "切换分支", exact: true });
    await expect(branchTrigger).toContainText("main");
    await branchTrigger.click();
    const branchDialog = page.getByRole("dialog", { name: "切换 Git 分支" });
    await expect(branchDialog.getByRole("button", { name: "切换到分支 main", exact: true })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath("branch-picker.png") });
    await branchDialog.getByRole("button", { name: "切换到分支 feature/demo", exact: true }).click();
    await expect(branchDialog).toHaveCount(0);
    await expect(branchTrigger).toContainText("feature/demo");
    await expect(drawer).toContainText("Feature branch preview");
    expect(readFileSync(join(projectDir, "README.md"), "utf8")).toContain("Feature branch preview");
    writeFileSync(join(projectDir, "untracked.txt"), "preserve untracked work");
    await expect(page.locator(".ct-turn-edited-files")).toHaveCount(0);
    await branchTrigger.click();
    await branchDialog.getByRole("button", { name: "切换到分支 main", exact: true }).click();
    await expect(branchDialog.getByRole("alert")).toContainText("未提交");
    await expect(branchTrigger).toContainText("feature/demo");
    expect(readFileSync(join(projectDir, "untracked.txt"), "utf8")).toBe("preserve untracked work");
    unlinkSync(join(projectDir, "untracked.txt"));
    await branchDialog.getByRole("button", { name: "切换到分支 main", exact: true }).click();
    await expect(branchDialog).toHaveCount(0);
    await expect(drawer).toContainText("Chat workspace preview");
    await drawer.getByRole("button", { name: "文件树", exact: true }).click();
    await expect(drawer.getByRole("button", { name: "src", exact: true })).toBeVisible();
    const paneTabs = page.locator(".ct-chat-pane-tabs");
    const titleBar = await page.locator(".ct-chat-workspace-header").boundingBox();
    const panelTabs = await paneTabs.boundingBox();
    expect(panelTabs!.y).toBeGreaterThanOrEqual(titleBar!.y + titleBar!.height);
    const openWorkspaceTool = async (label: string) => {
      await drawer.getByRole("button", { name: "新建工作区标签", exact: true }).click();
      await drawer.getByRole("button", { name: label, exact: true }).click();
    };
    await openWorkspaceTool("打开终端");
    await expect(drawer.getByRole("button", { name: "新建终端", exact: true })).toBeVisible();
    const terminalCloseButtons = drawer.getByRole("button", { name: /^关闭 (PowerShell|pwsh|cmd|bash|zsh|sh)/ });
    await expect(terminalCloseButtons).toHaveCount(1);
    await expect(drawer.getByRole("button", { name: "清空终端", exact: true })).toHaveCount(0);
    await expect(drawer.getByRole("button", { name: "重启终端", exact: true })).toHaveCount(0);
    await terminalCloseButtons.first().click();
    await expect(terminalCloseButtons).toHaveCount(0);
    await drawer.getByRole("button", { name: "新建终端", exact: true }).click();
    await expect(terminalCloseButtons).toHaveCount(1);
    await openWorkspaceTool("查看差异");
    await expect(paneTabs.locator("[data-active]").getByRole("button", { name: "差异", exact: true })).toBeVisible();
    await paneTabs.getByRole("button", { name: "文件夹", exact: true }).click();
    const activitySummary = page.getByRole("button", { name: /运行了 2 条命令/ });
    await expect(activitySummary).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".ct-acp-compact")).toHaveCount(0);
    await expect(page.locator(".ct-chat-response-content > .ct-thought-block")).toHaveCount(1);
    await expect(page.locator(".ct-activity-group .ct-thought-block")).toHaveCount(0);
    await activitySummary.click();
    await expect(activitySummary).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".ct-acp-compact")).toHaveCount(3);
    await activitySummary.click();
    await expect(page.locator(".ct-acp-compact")).toHaveCount(0);
    await page.locator(".ct-chat-scrollport").evaluate(el => { el.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath("chat-workspace.png") });
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.single);
    await expect(page.getByRole("tab", { name: "单轮对话", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".ct-turn-change-summary")).toContainText("1 个文件已修改");
    await expect(page.locator(".ct-turn-change-summary")).toContainText("+2");
    await expect(page.locator(".ct-turn-change-summary")).toContainText("−1");
    await expect(page.locator(".ct-turn-edited-files")).not.toContainText("??");
    await expect(page.locator(".ct-output-file-card")).toHaveCount(2);
    await expect(page.locator(".ct-output-file-card").filter({ hasText: "output.wav" })).toContainText("7.9 KB");
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(drawer.locator(".ct-turn-review-panel")).toContainText("README.md");
    await expect(drawer.locator(".ct-turn-review-panel")).toContainText("# Before");
    await expect(drawer.locator(".ct-turn-review-panel")).toContainText("# After");
    await expect(drawer.locator(".ct-turn-review-panel")).not.toContainText("output.wav");
    await page.screenshot({ path: testInfo.outputPath("turn-outputs-review.png") });
    await openWorkspaceTool("查看产物");
    const outputs = drawer.getByRole("region", { name: "会话产物" });
    await expect(outputs.getByRole("button", { name: "output.wav", exact: true })).toHaveCount(1);
    await expect(outputs.getByRole("button", { name: "preview.png", exact: true })).toBeVisible();
    await outputs.getByRole("textbox", { name: "搜索产物" }).fill("output");
    await expect(outputs.getByRole("button", { name: "preview.png", exact: true })).toHaveCount(0);
    await outputs.getByRole("textbox", { name: "搜索产物" }).fill("");
    await page.screenshot({ path: testInfo.outputPath("workspace-outputs.png") });
    await outputs.getByRole("button", { name: "output.wav", exact: true }).click();
    await expect(drawer.locator("audio")).toBeVisible();
    await expect.poll(() => drawer.locator("audio").evaluate((audio: HTMLAudioElement) => audio.duration)).toBe(1);
    await page.locator(".ct-output-file-card").filter({ hasText: "preview.png" }).click();
    await expect(drawer.locator('.ct-output-media-preview img')).toBeVisible();
    await expect.poll(() => drawer.locator('.ct-output-media-preview img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
    await page.getByRole("tab", { name: "查看当前的项目", exact: true }).click();
    await expect(page.locator('[data-testid="chat-header-title"]')).toHaveText("查看当前的项目");
    await page.getByRole("button", { name: "关闭标签：单轮对话", exact: true }).click();
    await expect(page.getByRole("tab", { name: "单轮对话", exact: true })).toHaveCount(0);
    const conversations = await page.evaluate(() => window.codeteams.rpc("conversations.list", { includeArchived: false })) as Array<{ id: string }>;
    expect(conversations.some(conversation => conversation.id === ids.single)).toBe(true);
    const sidebarWidth = (await page.locator(".ct-sidebar").boundingBox())!.width;
    const workspaceWidth = (await drawer.boundingBox())!.width;
    const composerWidth = (await page.locator(".ct-chat-composer").boundingBox())!.width;
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1920, 1000));
    await expect.poll(async () => (await page.locator(".ct-sidebar").boundingBox())!.width).toBeGreaterThan(sidebarWidth + 30);
    await expect.poll(async () => (await drawer.boundingBox())!.width).toBeGreaterThan(workspaceWidth + 40);
    await expect.poll(async () => (await page.locator(".ct-chat-composer").boundingBox())!.width).toBeGreaterThan(composerWidth + 100);
    const geometry = () => page.evaluate(() => {
      const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const main = bounds(".ct-chat-main");
      const transcript = bounds("[data-chat-transcript-content]");
      const composer = bounds(".ct-chat-composer");
      return {
        leftGap: transcript.left - main.left,
        rightGap: main.right - transcript.right,
        centered: Math.abs((composer.left + composer.width / 2) - (main.left + main.width / 2)),
        headerAligned: Math.abs(bounds(".ct-chat-header-inspector").width - bounds(".ct-chat-drawer").width),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    // Window resizing and the inspector's width transition settle independently.
    // Assert the final layout instead of sampling an intermediate animation frame.
    await expect.poll(async () => (await geometry()).leftGap).toBeLessThanOrEqual(29);
    await expect.poll(async () => (await geometry()).rightGap).toBeLessThanOrEqual(40);
    await expect.poll(async () => (await geometry()).centered).toBeLessThan(2);
    await expect.poll(async () => (await geometry()).headerAligned).toBeLessThan(2);
    expect((await geometry()).overflow).toBe(false);
    await page.screenshot({ path: testInfo.outputPath("chat-workspace-wide.png") });
    const wideComposer = (await page.locator(".ct-chat-composer").boundingBox())!;
    await page.getByRole("button", { name: "工作区", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    expect(Math.abs((await page.locator(".ct-chat-composer").boundingBox())!.width - wideComposer.width)).toBeLessThan(2);
    await checkComposerCentered();
    await page.getByRole("button", { name: "工作区", exact: true }).click();
    await expect(drawer).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(960, 780));
    expect(await page.locator(".ct-chat").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "工作区", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("chat-workspace-narrow.png") });
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.empty);
    await expect(page.getByRole("tab", { name: "空对话", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".ct-output-speed")).toHaveCount(0);
    await page.evaluate(id => window.codeteams.rpc("conversations.send", {
      conversationId: id, content: "Measure output speed", permissionMode: "ask", async: true,
    }), ids.empty);
    const activeThought = page.locator(".ct-chat-streaming .ct-thought-block > button");
    await expect(activeThought).toHaveAttribute("aria-expanded", "true");
    const runningActivity = page.getByRole("button", { name: /读取了 1 次/ });
    await expect(runningActivity).toHaveAttribute("aria-expanded", "true");
    await expect(activeThought).toHaveAttribute("aria-expanded", "false");
    await expect(runningActivity).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".ct-output-speed")).toHaveText(/^\d+\.\d Tokens\/s$/);
    await expect(page.locator(".ct-output-speed")).toHaveAttribute("data-source", "tokenizer");
    await page.screenshot({ path: testInfo.outputPath("output-speed-running.png") });
    await expect(page.locator(".ct-output-speed")).toHaveCount(0, { timeout: 10000 });
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.monochrome);
    await expect(page.locator(".ct-output-speed")).toHaveCount(0);
    await page.evaluate(id => { location.hash = `/chat/${id}`; }, ids.empty);
    await expect(page.locator(".ct-output-speed")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("output-speed-finished.png") });
    await page.evaluate(id => window.codeteams.rpc("conversations.send", {
      conversationId: id, content: "Measure cancellation", permissionMode: "ask", async: true,
    }), ids.empty);
    await expect(page.locator(".ct-output-speed")).toHaveText(/^\d+\.\d Tokens\/s$/);
    await page.evaluate(id => window.codeteams.rpc("conversations.cancel", { conversationId: id }), ids.empty);
    await expect(page.locator(".ct-output-speed")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
      catch { /* Electron may already have exited. */ }
    }
    else app.process().kill();
  }
});
