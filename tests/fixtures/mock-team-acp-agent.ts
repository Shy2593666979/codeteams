#!/usr/bin/env bun
import * as acp from "@agentclientprotocol/sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const stateFile = process.argv[2] || "";
const mode = process.argv[3] || "rework-once";

const stdoutStream = new WritableStream<Uint8Array>({
  write(chunk) {
    process.stdout.write(chunk);
  },
});
const stdinStream = Bun.stdin.stream();
const stream = acp.ndJsonStream(stdoutStream, stdinStream);

const mockAgent = acp.agent({ name: "mock-team-agent" });

mockAgent.onRequest(acp.methods.agent.initialize, async ({ params }) => ({
  protocolVersion: Math.min(params.protocolVersion, acp.PROTOCOL_VERSION),
  agentCapabilities: { loadSession: false },
  agentInfo: { name: "mock-team-agent", title: "Mock Team Agent", version: "1.0.0" },
}));

mockAgent.onRequest(acp.methods.agent.session.new, async () => ({
  sessionId: `team_sess_${randomUUID().slice(0, 8)}`,
}));

mockAgent.onRequest(
  acp.methods.agent.session.prompt,
  async ({ params, client }) => {
    const text = params.prompt
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n");

    let reply = "Done.";
    if (mode === "workspace-flow") {
      if (text.includes("# Team Mission Planner")) {
        await Bun.sleep(650);
        const task = (id: string, title: string, role: string, memberId: string, dependsOn: string[]) =>
          ({ id, title, role, objective: title, memberId, dependsOn, permission: "readonly", binding: "required" });
        reply = `<codeteams_plan>${JSON.stringify({
          objective: "分析项目并复核优化建议", planVersion: 1, tasks: [
            task("analyze", "整理优化点", "researcher", "member-codex", []),
            task("review", "复核建议", "reviewer", "member-codebuddy-code", ["analyze"]),
            task("summary", "汇总建议", "researcher", "member-codex", ["review"]),
          ],
        })}</codeteams_plan>`;
      } else if (/^task: review\s/m.test(text)) {
        await Bun.sleep(Number(process.env.MOCK_FLOW_REVIEW_MS) || 1400);
        reply = "请补充取消导出的场景。\nVERDICT: REWORK";
      } else if (/^task: reverify-review-r1\s/m.test(text)) {
        reply = "补充后已覆盖取消导出的场景。\nVERDICT: PASS";
      } else {
        await Bun.sleep(450);
        reply = "建议补齐导出状态和错误提示。";
      }
    } else if (text.includes("# Team Lead Role")) {
      if (mode === "direct-greeting") {
        reply =
          '哈喽！我在，有什么需要帮忙的直接说。\n<codeteams_dispatch>{"strategy":"direct","skipReview":false}</codeteams_dispatch>';
      } else {
        reply =
          '将实现任务分派给实现成员。\n<codeteams_dispatch>{"strategy":"delegate","tasks":[{"memberId":"m-impl","title":"实现登录接口","instruction":"编写登录接口并补充校验"}]}</codeteams_dispatch>';
      }
    } else if (
      text.includes("# Independent Code Review") ||
      text.includes('"审查验证"')
    ) {
      const count =
        stateFile && existsSync(stateFile)
          ? Number(readFileSync(stateFile, "utf8"))
          : 0;
      if (stateFile) writeFileSync(stateFile, String(count + 1), "utf8");
      if (mode === "always-rework" || count === 0) {
        reply = "发现缺失空密码校验。\nVERDICT: REWORK";
      } else {
        reply = "所有问题已修复。\nVERDICT: PASS";
      }
    } else if (text.includes("## Rework Required")) {
      reply = "已按审查意见补充空密码校验并通过单测。";
    } else if (text.includes("# Team Final Synthesis")) {
      reply = "负责人汇总：登录接口已完成并通过独立复审，全部问题已清零。";
    } else {
      reply = "已完成初步登录接口实现。";
    }

    await client.notify(acp.methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: reply },
      },
    });
    return { stopReason: "end_turn" };
  }
);

const conn = mockAgent.connect(stream);
await conn.closed;
