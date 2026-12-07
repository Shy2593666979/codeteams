import { test, expect, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("Neutral workflow editor keeps members left and a selectable, editable flow on the right", async ({}, testInfo) => {
  const data = mkdtempSync(join(tmpdir(), "ct-editor-layout-"));
  const projectPath = mkdtempSync(join(tmpdir(), "ct-editor-project-"));
  writeFileSync(join(projectPath, "README.md"), "# Editor layout fixture\n");
  const bun = process.platform === "win32" ? join(process.env.USERPROFILE!, ".bun/bin/bun.exe") : "bun";
  const ids = JSON.parse(execFileSync(bun, ["run", resolve("tests/fixtures/seed-team-flow.ts"), data, projectPath], { encoding: "utf8" }));
  const app = await electron.launch({ args: [resolve("apps/desktop")], env: { ...process.env, CODETEAMS_USER_DATA_DIR: data, CODETEAMS_USE_COMPILED_CORE: "0" } });
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.locator(".ct-sidebar").waitFor();
    const workflow = await page.evaluate(async projectId => {
      return await window.codeteams.rpc<"workflows.save", { id: string }>("workflows.save", {
        projectId, name: "日常开发团队", description: "分析、实现与独立复核", mode: "fixed_flow",
        lead: { agentId: "codex" },
        members: [
          { id: "impl", agentId: "codex", role: "implement", permission: "write" },
          { id: "reviewer", agentId: "codebuddy-code", role: "review", permission: "readonly" },
        ],
        steps: [
          { id: "plan", title: "分析与分工", agentId: "codex", role: "plan", permission: "readonly", instruction: "先分析需求" },
          { id: "implement", title: "实现与自测", agentId: "codex", role: "implement", permission: "write", instruction: "实现并验证" },
          { id: "review", title: "独立复核", agentId: "codebuddy-code", role: "review", permission: "readonly", instruction: "检查上游输出", onRejectTargetStepId: "implement", maxRework: 1 },
          { id: "summary", title: "汇总交付", agentId: "codex", role: "plan", permission: "readonly", instruction: "汇总结果" },
        ],
      });
    }, ids.projectId);
    await page.evaluate(id => { location.hash = `/workflows/${id}`; }, workflow.id);
    const editor = page.locator(".ct-workflow-editor");
    await expect(page.getByRole("textbox", { name: "团队名称" })).toHaveValue("日常开发团队");
    const members = editor.locator(".ct-editor-members");
    const canvas = editor.locator(".ct-office-flow-canvas");
    await expect(canvas.locator(".react-flow__node")).toHaveCount(4);
    const memberBox = (await members.boundingBox())!, canvasBox = (await canvas.boundingBox())!;
    expect(canvasBox.x).toBeGreaterThan(memberBox.x + memberBox.width);
    await expect(editor.locator(".ct-editor-member-card")).toHaveCount(3);
    await members.locator("summary").first().click();
    await expect(members.getByLabel("负责人 Agent", { exact: true })).toBeVisible();
    await members.locator("summary").first().click();
    await canvas.locator(".react-flow__node").filter({ hasText: "独立复核" }).click();
    await expect(editor.locator(".ct-editor-step-detail")).toContainText("独立复核");
    const instruction = editor.locator(".ct-editor-step-detail textarea").first();
    await instruction.fill("核对异常处理和测试覆盖，并输出复核结论。");
    await editor.locator(".ct-editor-layout").evaluate(element => {
      element.parentElement!.scrollTop = 0;
    });
    await expect(editor.locator(".ct-editor-mode-picker").getByText("固定流程", { exact: true })).toBeVisible();
    await expect(editor.locator(".ct-editor-mode-picker").getByText("负责人调度", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("workflow-editor-neutral.png") });
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(editor.getByText("已保存", { exact: true })).toBeVisible();
    const saved = await page.evaluate(id => window.codeteams.rpc<"workflows.get", { definition: { steps: Array<{ id: string; instruction: string }> } }>("workflows.get", { workflowId: id }), workflow.id);
    expect(saved.definition.steps.find(step => step.id === "review")?.instruction).toContain("核对异常处理");
    await page.evaluate(() => { location.hash = "/"; });
    await expect(page.locator(".ct-home")).toHaveCSS("background-color", "rgb(247, 247, 248)");
    await page.screenshot({ path: testInfo.outputPath("home-restored.png") });
    expect(errors).toEqual([]);
  } finally {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* Already closed. */ }
    } else await app.close();
  }
});
