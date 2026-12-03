import { describe, expect, test } from "bun:test";
import { ContextEngine } from "../../packages/engine/src/context-engine";
import type { WorkspaceStatus } from "../../packages/shared/src/models";

const fakeWorkspaceStatus: WorkspaceStatus = {
  projectId: "proj-1",
  canonicalPath: "/tmp/repo",
  isGitRepo: true,
  gitRoot: "/tmp/repo",
  branch: "main",
  head: "abc1234",
  changedFiles: [{ status: "M", path: "src/styles.css" }],
  diffSummary: "1 file changed",
  lockedByRunId: null,
};

function selectDeltaMessages(params: {
  messages: Array<{
    id: string;
    role: "user" | "assistant" | "system";
    agentId?: string | null;
    sessionId?: string | null;
    nodeRunId?: string | null;
    kind?: string;
    content: string;
  }>;
  currentUserMessageId: string;
  targetAgentId: string;
  targetSessionId: string;
}) {
  const prior = params.messages.filter(
    (m) =>
      m.id !== params.currentUserMessageId &&
      (m.role === "user" || m.role === "assistant") &&
      (!m.kind || m.kind === "text" || m.kind === "final_summary") &&
      m.content.trim().length > 0
  );
  if (prior.length === 0) return [];
  let lastOwnIdx = -1;
  for (let i = prior.length - 1; i >= 0; i--) {
    const m = prior[i]!;
    if (
      m.role === "assistant" &&
      (m.sessionId === params.targetSessionId ||
        (m.agentId === params.targetAgentId && !m.nodeRunId))
    ) {
      lastOwnIdx = i;
      break;
    }
  }
  const unseen = lastOwnIdx >= 0 ? prior.slice(lastOwnIdx + 1) : prior;
  const hasOther = unseen.some(
    (m) =>
      m.role === "assistant" &&
      (m.agentId !== params.targetAgentId || Boolean(m.nodeRunId))
  );
  return hasOther ? unseen : [];
}

describe("Single-agent incremental cross-agent context sync", () => {
  test("Back-and-forth Codex <-> AGY switching passes ONLY unseen turns with zero duplication", () => {
    const messages: Array<{
      id: string;
      role: "user" | "assistant" | "system";
      agentId?: string | null;
      sessionId?: string | null;
      nodeRunId?: string | null;
      content: string;
    }> = [];

    // Turn 1: User -> Codex (fresh conversation)
    messages.push({ id: "u1", role: "user", content: "看看 styles.css" });
    expect(
      selectDeltaMessages({
        messages,
        currentUserMessageId: "u1",
        targetAgentId: "codex",
        targetSessionId: "s-codex",
      })
    ).toEqual([]);
    messages.push({
      id: "a1",
      role: "assistant",
      agentId: "codex",
      sessionId: "s-codex",
      content: "styles.css 当前主题是浅灰色。",
    });

    // Turn 2: Switch to AGY (first time) -> receives ONLY Turn 1 (u1 + a1)
    messages.push({ id: "u2", role: "user", content: "帮我改成暖白色" });
    const delta2 = selectDeltaMessages({
      messages,
      currentUserMessageId: "u2",
      targetAgentId: "antigravity",
      targetSessionId: "s-agy",
    });
    expect(delta2.map((m) => m.id)).toEqual(["u1", "a1"]);
    messages.push({
      id: "a2",
      role: "assistant",
      agentId: "antigravity",
      sessionId: "s-agy",
      content: "已将背景色改为 #FAF8F5。",
    });

    // Turn 3: Stay on AGY -> ZERO delta (no duplication!)
    messages.push({ id: "u3", role: "user", content: "字体再大 1px" });
    expect(
      selectDeltaMessages({
        messages,
        currentUserMessageId: "u3",
        targetAgentId: "antigravity",
        targetSessionId: "s-agy",
      })
    ).toEqual([]);
    messages.push({
      id: "a3",
      role: "assistant",
      agentId: "antigravity",
      sessionId: "s-agy",
      content: "已将正文字号调至 15px。",
    });

    // Turn 4: Switch back to Codex -> receives ONLY AGY's unseen turns (u2, a2, u3, a3), NEVER u1/a1!
    messages.push({ id: "u4", role: "user", content: "帮我复查一下刚改的样式" });
    const delta4 = selectDeltaMessages({
      messages,
      currentUserMessageId: "u4",
      targetAgentId: "codex",
      targetSessionId: "s-codex",
    });
    expect(delta4.map((m) => m.id)).toEqual(["u2", "a2", "u3", "a3"]);
    messages.push({
      id: "a4",
      role: "assistant",
      agentId: "codex",
      sessionId: "s-codex",
      content: "检查完成，样式无冲突。",
    });

    // Turn 5: Stay on Codex -> ZERO delta again!
    messages.push({ id: "u5", role: "user", content: "顺便跑下构建" });
    expect(
      selectDeltaMessages({
        messages,
        currentUserMessageId: "u5",
        targetAgentId: "codex",
        targetSessionId: "s-codex",
      })
    ).toEqual([]);
  });

  test("buildCrossAgentDeltaPrompt formats speakers, changed files, and user objective cleanly", () => {
    const engine = new ContextEngine(null as never);
    const prompt = engine.buildCrossAgentDeltaPrompt({
      objective: "帮我复查一下刚改的样式",
      targetAgentName: "Codex",
      deltaMessages: [
        { role: "user", content: "帮我改成暖白色" },
        {
          role: "assistant",
          agentId: "antigravity",
          agentName: "Antigravity",
          content: "已将背景色改为 #FAF8F5。",
        },
      ],
      workspaceStatus: fakeWorkspaceStatus,
    });

    expect(prompt).toContain("仅供 Codex 衔接背景");
    expect(prompt).toContain("[用户]: 帮我改成暖白色");
    expect(prompt).toContain("[Antigravity]: 已将背景色改为 #FAF8F5。");
    expect(prompt).toContain("M src/styles.css");
    expect(prompt).toContain("## 用户当前消息\n帮我复查一下刚改的样式");
  });
});
