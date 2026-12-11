import { describe, expect, test } from "bun:test";
import { ContextEngine } from "../../packages/engine/src/context-engine";
import { selectContextMessages } from "../../packages/engine/src/execution-context";
import type { Message, WorkspaceStatus } from "../../packages/shared/src/models";
const fakeWorkspaceStatus: WorkspaceStatus = { projectId: "p", canonicalPath: "/tmp/repo", isGitRepo: true, gitRoot: "/tmp/repo", branch: "main", head: "a", changedFiles: [{status:"M",path:"src/styles.css"}], diffSummary:"", lockedByRunId:null };
const message = (id: string, seq: number, role: "user" | "assistant", sessionId: string | null = null, kind: Message["kind"] = "text"): Message => ({ id, seq, role, sessionId, agentId: role === "assistant" ? "agent" : null, kind, conversationId: "c", content: id, createdAt: "" });
describe("Single-agent incremental cross-agent context sync", () => {
  test("production selector uses confirmed session delivery, not agent brand", () => {
    const messages = [message("u1",1,"user"),message("a1",2,"assistant","A"),message("u2",3,"user"),message("b1",4,"assistant","B","final_summary"),message("u3",5,"user")];
    const coveredA = new Set(["message:u1"]);
    expect(selectContextMessages(messages,"u3","A",coveredA).map(m=>m.id)).toEqual(["u2","b1"]);
    const coveredB = new Set(["message:u1","message:a1","message:u2"]);
    expect(selectContextMessages(messages,"u3","B",coveredB)).toEqual([]);
    expect(selectContextMessages(messages,"u3","new-A",new Set()).map(m=>m.id)).toEqual(["u1","a1","u2","b1"]);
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
