import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type { AgentAuthProgress } from "@codeteams/shared";
import { AgentAuthSession } from "../../packages/engine/src/agent-auth-session";

test("real PTY renders choices, accepts a callback, rejects stale inputs and completes", async () => {
  const events: AgentAuthProgress[] = [];
  let success = false;
  const session = new AgentAuthSession({
    agentId: "qwen-code", argv: [process.execPath, resolve("tests/fixtures/mock-auth-cli.ts")], cwd: process.cwd(), env: process.env,
    secrets: [], onProgress: (p) => events.push(p), onSuccess: () => { success = true; }, onTimeout: () => {},
  });
  const waitFor = async (predicate: () => boolean) => {
    const deadline = Date.now() + 10000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for authorization prompt");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  try {
    await waitFor(() => session.progress.prompt?.kind === "choice");
    const old = session.progress.prompt!.id;
    session.respond(session.id, old, "1");
    expect(() => session.respond(session.id, old, "1")).toThrow();
    await waitFor(() => session.progress.prompt?.kind === "input");
    expect(session.progress.url).toBe("https://example.com/oauth/device");
    expect(session.progress.userCode).toBe("ABCD-EFGH");
    session.respond(session.id, session.progress.prompt!.id, "private-callback-value");
    expect(await session.exited).toBe(0);
    expect(success).toBe(true);
    expect(JSON.stringify(events)).not.toContain("private-callback-value");
  } finally { await session.cancel(); }
}, 20000);

test("cancel releases an interactive login process", async () => {
  const session = new AgentAuthSession({
    agentId: "qwen-code", argv: [process.execPath, resolve("tests/fixtures/mock-auth-cli.ts")], cwd: process.cwd(), env: process.env,
    secrets: [], onProgress: () => {}, onSuccess: () => {}, onTimeout: () => {},
  });
  await session.firstProgress;
  await session.cancel();
  await session.exited;
  expect(() => session.respond(session.id, "expired", "anything")).toThrow();
}, 15000);
