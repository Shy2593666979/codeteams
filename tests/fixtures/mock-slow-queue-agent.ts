#!/usr/bin/env bun
import * as acp from "@agentclientprotocol/sdk";
import { randomUUID } from "node:crypto";
const stdoutStream = new WritableStream<Uint8Array>({ write(c) { process.stdout.write(c); } });
const stream = acp.ndJsonStream(stdoutStream, Bun.stdin.stream());
const mockAgent = acp.agent({ name: "slow-mock" });
mockAgent.onRequest(acp.methods.agent.initialize, async ({ params }) => ({
  protocolVersion: Math.min(params.protocolVersion, acp.PROTOCOL_VERSION),
  agentCapabilities: { loadSession: false },
  agentInfo: { name: "slow-mock", title: "Slow Mock", version: "1.0.0" },
}));
mockAgent.onRequest(acp.methods.agent.session.new, async () => ({
  sessionId: "sess_" + randomUUID().slice(0, 8),
}));
let turn = 0;
mockAgent.onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
  turn++;
  await new Promise((r) => setTimeout(r, turn === 1 ? 3500 : 400));
  const text = params.prompt.filter((b) => b.type === "text").map((b) => b.text).join(" ");
  await client.notify(acp.methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "第 " + turn + " 轮回复完成：" + text.slice(0, 40) },
    },
  });
  return { stopReason: "end_turn" };
});
const conn = mockAgent.connect(stream);
await conn.closed;
