import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CodeTeamsStorage } from "@codeteams/storage";
import {
  CodeTeamsRuntime,
  WorkspaceManager,
  isMutatingToolPermission,
  parseLeadDispatchPlan,
  parseReviewVerdict,
  resolveWorkflowEdges,
  stripTeamControlTags,
  validateWorkflowDefinition,
} from "@codeteams/engine";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTempGitRepo(dir: string): void {
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@codeteams.local"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "CodeTeams Test"], {
    cwd: dir,
    stdio: "ignore",
  });
  writeFileSync(join(dir, "README.md"), "# Team Test Repo\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows cleanup lag
    }
  }
});

describe("Team Orchestration: Schemas, Parsers, Rework Loops & Worktree Isolation", () => {
  test("validates lead_dispatch teams, fixed_flow reject targets, and parallelGroupId waves", () => {
    const known = new Set(["codex", "claude-code", "antigravity"]);

    const leadValid = validateWorkflowDefinition(
      {
        schemaVersion: 1,
        id: "team-1",
        name: "日常开发团队",
        mode: "lead_dispatch",
        lead: { agentId: "codex" },
        members: [
          {
            id: "m1",
            agentId: "claude-code",
            role: "implement",
            specialty: "后端接口",
            permission: "write",
          },
          {
            id: "m2",
            agentId: "antigravity",
            role: "review",
            specialty: "正确性与异常",
            permission: "readonly",
          },
        ],
        completionRules: {
          requireReview: true,
          autoReworkOnReject: true,
          maxRework: 2,
        },
        executionPolicy: "single_writer_parallel_read",
        steps: [],
      },
      known,
      { requireNonEmpty: true }
    );
    expect(leadValid.valid).toBe(true);

    const invalidReject = validateWorkflowDefinition(
      {
        schemaVersion: 1,
        id: "team-bad",
        name: "Bad Fixed Flow",
        mode: "fixed_flow",
        steps: [
          {
            id: "s1",
            agentId: "codex",
            onRejectTargetStepId: "s1",
          },
        ],
      },
      known,
      { requireNonEmpty: true }
    );
    expect(invalidReject.valid).toBe(false);
    expect(invalidReject.errors.join(" ")).toMatch(/cannot reject back to itself/i);

    // Parallel group wave resolution: [s1] -> [s2, s3] -> [s4]
    const edges = resolveWorkflowEdges({
      steps: [
        { id: "s1", agentId: "codex" },
        { id: "s2", agentId: "claude-code", parallelGroupId: "pg1" },
        { id: "s3", agentId: "antigravity", parallelGroupId: "pg1" },
        { id: "s4", agentId: "codex" },
      ],
    });
    expect(edges.map((e) => `${e.source}->${e.target}`)).toEqual([
      "s1->s2",
      "s1->s3",
      "s2->s4",
      "s3->s4",
    ]);
  });

  test("parses lead dispatch JSON, review verdicts, and readonly mutation checks accurately", () => {
    const members = [
      { id: "impl-1", agentId: "claude-code", role: "implement" as const, permission: "write" as const },
      { id: "rev-1", agentId: "antigravity", role: "review" as const, permission: "readonly" as const },
    ];

    const delegated = parseLeadDispatchPlan(
      `先拆解任务：\n<codeteams_dispatch>{"strategy":"delegate","tasks":[{"memberId":"impl-1","title":"实现登录接口","instruction":"新增 /api/login"}]}</codeteams_dispatch>`,
      members,
      "实现登录系统"
    );
    expect(delegated.strategy).toBe("delegate");
    expect(delegated.tasks).toEqual([
      {
        memberId: "impl-1",
        title: "实现登录接口",
        instruction: "新增 /api/login",
      },
    ]);

    const direct = parseLeadDispatchPlan(
      `简单修改已完成。\n<codeteams_dispatch>{"strategy":"direct","skipReview":true}</codeteams_dispatch>`,
      members,
      "改按钮颜色"
    );
    expect(direct).toEqual({ strategy: "direct", skipReview: true, tasks: [] });

    expect(parseReviewVerdict("发现空指针问题。\nVERDICT: REWORK")).toBe("rework");
    expect(parseReviewVerdict("已验证通过。\n结论：通过")).toBe("pass");
    expect(parseReviewVerdict("审查结论：需修复\n请补充异常处理")).toBe("rework");

    expect(isMutatingToolPermission("edit", "Edit file")).toBe(true);
    expect(isMutatingToolPermission("execute", "rm -rf tmp")).toBe(true);
    expect(isMutatingToolPermission("read", "Read src/index.ts")).toBe(false);
    expect(isMutatingToolPermission("search", "Grep foo")).toBe(false);

    expect(
      stripTeamControlTags(
        '哈喽！我在。\n<codeteams_dispatch>{"strategy":"direct","skipReview":true}</codeteams_dispatch>'
      )
    ).toBe("哈喽！我在。");
    expect(
      stripTeamControlTags(
        '正在回复\n```json\n<codeteams_dispatch>{"strategy":"direct"}</codeteams_dispatch>\n```'
      )
    ).toBe("正在回复");
    expect(
      stripTeamControlTags('流式输出中...\n<codeteams_dispatch>{"strategy":"del')
    ).toBe("流式输出中...");
  });

  test("isolated Git worktree creates outside repo, syncs new files back, and cleans up cleanly", () => {
    const repo = createTempDir("ct-wt-repo-");
    initTempGitRepo(repo);
    const wm = new WorkspaceManager();

    const wt = wm.createIsolatedWorktree(repo, "run-wt-1", "member-impl");
    expect(wt).not.toBeNull();
    expect(existsSync(wt!.worktreePath)).toBe(true);

    writeFileSync(join(wt!.worktreePath, "feature.txt"), "isolated change\n", "utf8");
    const synced = wm.syncIsolatedWorktreeToMain(wt!.worktreePath, repo);
    expect(synced.applied).toBe(true);
    expect(existsSync(join(repo, "feature.txt"))).toBe(true);
    expect(readFileSync(join(repo, "feature.txt"), "utf8")).toBe("isolated change\n");

    wm.removeIsolatedWorktree(wt!.gitRoot, wt!.worktreePath);
    expect(existsSync(wt!.worktreePath)).toBe(false);
  });

  test("lead_dispatch team executes delegate -> review REWORK -> implementer rework -> review PASS -> lead summary", async () => {
    const userData = createTempDir("ct-team-db-");
    const repo = createTempDir("ct-team-repo-");
    initTempGitRepo(repo);

    const scriptDir = createTempDir("ct-mock-team-state-");
    const stateFile = join(scriptDir, "review-count.txt");
    const agentScript = resolve(
      import.meta.dir,
      "../fixtures/mock-team-acp-agent.ts"
    );

    const storage = new CodeTeamsStorage(userData);
    const runtime = new CodeTeamsRuntime(storage);
    try {
      const bunBin = process.execPath;
      const aLead = runtime.registerCustomAgent({
        id: "mock-lead",
        name: "Mock Lead",
        vendor: "Mock",
        officialUrl: "https://example.com/mock-lead",
        command: bunBin,
        args: ["run", agentScript, stateFile, "rework-once"],
        automationPolicy: "allowed",
      });
      const aImpl = runtime.registerCustomAgent({
        id: "mock-impl",
        name: "Mock Impl",
        vendor: "Mock",
        officialUrl: "https://example.com/mock-impl",
        command: bunBin,
        args: ["run", agentScript, stateFile, "rework-once"],
        automationPolicy: "allowed",
      });
      const aRev = runtime.registerCustomAgent({
        id: "mock-rev",
        name: "Mock Reviewer",
        vendor: "Mock",
        officialUrl: "https://example.com/mock-rev",
        command: bunBin,
        args: ["run", agentScript, stateFile, "rework-once"],
        automationPolicy: "allowed",
      });

      const proj = runtime.openProject(repo, "TeamRepo");
      const team = runtime.saveWorkflow({
        name: "日常开发团队",
        description: "按需分派任务，完成后进行独立审查",
        mode: "lead_dispatch",
        lead: { agentId: aLead.id },
        members: [
          { id: "m-impl", agentId: aImpl.id, role: "implement", specialty: "后端", permission: "write" },
          { id: "m-rev", agentId: aRev.id, role: "review", specialty: "边界校验", permission: "readonly" },
        ],
        completionRules: {
          requireReview: true,
          autoReworkOnReject: true,
          maxRework: 2,
        },
        executionPolicy: "single_writer_parallel_read",
        steps: [],
      });

      const run = await runtime.startRun({
        projectId: proj.id,
        workflowId: team.id,
        objective: "实现用户登录接口",
      });
      const done = await runtime.waitForRun(run.id);
      expect(done.state).toBe("completed");

      const detail = runtime.getRun(run.id);
      // Execution order: lead-plan -> impl -> review(REWORK) -> rework(impl) -> review(PASS) -> lead-summary
      expect(detail.nodeRuns.map((n) => n.agentId)).toEqual([
        "mock-lead",
        "mock-impl",
        "mock-rev",
        "mock-impl",
        "mock-rev",
        "mock-lead",
      ]);

      const convDetail = runtime.getConversationDetail(run.conversationId);
      const allText = convDetail.messages.map((m) => m.content).join("\n");
      expect(allText).toContain("审查发现问题，交回 Mock Impl 修复（第 1/2 次返工）");
      expect(allText).toContain("负责人汇总：登录接口已完成并通过独立复审");
      expect(allText).not.toContain("<codeteams_dispatch>");
    } finally {
      await runtime.shutdown();
    }
  }, { timeout: 20_000 });

  test("lead_dispatch direct greeting skips reviewers even with pre-existing dirty files and hides dispatch tag", async () => {
    const userData = createTempDir("ct-direct-db-");
    const repo = createTempDir("ct-direct-repo-");
    initTempGitRepo(repo);
    // Simulate a pre-existing untracked file in the repo BEFORE the user sends "哈喽"
    writeFileSync(join(repo, "untracked_before.py"), "print('hi')\n", "utf8");

    const scriptDir = createTempDir("ct-mock-direct-state-");
    const stateFile = join(scriptDir, "direct-count.txt");
    const agentScript = resolve(
      import.meta.dir,
      "../fixtures/mock-team-acp-agent.ts"
    );

    const storage = new CodeTeamsStorage(userData);
    const runtime = new CodeTeamsRuntime(storage);
    try {
      const bunBin = process.execPath;
      const aLead = runtime.registerCustomAgent({
        id: "direct-lead",
        name: "Direct Lead",
        vendor: "Mock",
        officialUrl: "https://example.com/direct-lead",
        command: bunBin,
        args: ["run", agentScript, stateFile, "direct-greeting"],
        automationPolicy: "allowed",
      });
      const aRev = runtime.registerCustomAgent({
        id: "direct-rev",
        name: "Direct Reviewer",
        vendor: "Mock",
        officialUrl: "https://example.com/direct-rev",
        command: bunBin,
        args: ["run", agentScript, stateFile, "direct-greeting"],
        automationPolicy: "allowed",
      });

      const proj = runtime.openProject(repo, "DirtyRepo");
      const team = runtime.saveWorkflow({
        name: "日常开发团队",
        mode: "lead_dispatch",
        lead: { agentId: aLead.id },
        members: [
          {
            id: "m-rev",
            agentId: aRev.id,
            role: "review",
            permission: "readonly",
          },
        ],
        completionRules: {
          requireReview: true,
          autoReworkOnReject: true,
          maxRework: 2,
        },
        steps: [],
      });

      const run = await runtime.startRun({
        projectId: proj.id,
        workflowId: team.id,
        objective: "哈喽",
      });
      const done = await runtime.waitForRun(run.id);
      expect(done.state).toBe("completed");

      const detail = runtime.getRun(run.id);
      expect(detail.nodeRuns.map((n) => n.agentId)).toEqual(["direct-lead"]);

      const convDetail = runtime.getConversationDetail(run.conversationId);
      const assistantMsgs = convDetail.messages.filter((m) => m.role === "assistant");
      expect(assistantMsgs).toHaveLength(1);
      expect(assistantMsgs[0]!.content).toBe("哈喽！我在，有什么需要帮忙的直接说。");
      expect(assistantMsgs[0]!.content).not.toContain("<codeteams_dispatch>");
    } finally {
      await runtime.shutdown();
    }
  }, { timeout: 20_000 });

  test("fixed_flow step reject target triggers rework and respects maxRework cap without infinite loop", async () => {
    const userData = createTempDir("ct-fixed-db-");
    const repo = createTempDir("ct-fixed-repo-");
    initTempGitRepo(repo);

    const scriptDir = createTempDir("ct-mock-fixed-state-");
    const stateFile = join(scriptDir, "fixed-review-count.txt");
    const agentScript = resolve(
      import.meta.dir,
      "../fixtures/mock-team-acp-agent.ts"
    );

    const storage = new CodeTeamsStorage(userData);
    const runtime = new CodeTeamsRuntime(storage);
    try {
      const bunBin = process.execPath;
      const aImpl = runtime.registerCustomAgent({
        id: "fixed-impl",
        name: "Fixed Impl",
        vendor: "Mock",
        officialUrl: "https://example.com/fixed-impl",
        command: bunBin,
        args: ["run", agentScript, stateFile, "always-rework"],
        automationPolicy: "allowed",
      });
      const aRev = runtime.registerCustomAgent({
        id: "fixed-rev",
        name: "Fixed Reviewer",
        vendor: "Mock",
        officialUrl: "https://example.com/fixed-rev",
        command: bunBin,
        args: ["run", agentScript, stateFile, "always-rework"],
        automationPolicy: "allowed",
      });

      const proj = runtime.openProject(repo, "FixedRepo");
      const wf = runtime.saveWorkflow({
        name: "固定审查流程",
        mode: "fixed_flow",
        steps: [
          {
            id: "step-impl",
            agentId: aImpl.id,
            title: "实现功能",
            role: "implement",
            permission: "write",
            instruction: "实现需求功能",
            inputs: ["objective"],
          },
          {
            id: "step-rev",
            agentId: aRev.id,
            title: "审查验证",
            role: "review",
            permission: "readonly",
            instruction: "审查代码并给出通过或需修复",
            inputs: ["objective", "upstream_results", "git_diff"],
            onRejectTargetStepId: "step-impl",
            maxRework: 1,
          },
        ],
      });

      const run = await runtime.startRun({
        projectId: proj.id,
        workflowId: wf.id,
        objective: "修复表单校验",
      });
      const done = await runtime.waitForRun(run.id);
      expect(done.state).toBe("completed");

      const detail = runtime.getRun(run.id);
      const implAttempts = detail.nodeRuns.filter((n) => n.stepId === "step-impl");
      const revAttempts = detail.nodeRuns.filter((n) => n.stepId === "step-rev");
      expect(implAttempts).toHaveLength(2);
      expect(revAttempts).toHaveLength(2);

      const convDetail = runtime.getConversationDetail(run.conversationId);
      const allText = convDetail.messages.map((m) => m.content).join("\n");
      expect(allText).toContain("「审查验证」判定需修复，退回「实现功能」返工（第 1/1 次）");
      expect(allText).toContain("已达到最多返工次数（1 次）");
    } finally {
      await runtime.shutdown();
    }
  }, { timeout: 20_000 });
});
