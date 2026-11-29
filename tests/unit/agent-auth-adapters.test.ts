import { expect, test } from "bun:test";
import { AUTH_ADAPTERS, adaptAuthLaunch, authResponseKeys, parseAuthScreen } from "../../packages/engine/src/agent-auth-adapters";
import { INTERACTIVE_AUTH_AGENT_IDS } from "@codeteams/shared";

test("every advertised interactive agent has an adapter", () => {
  expect(Object.keys(AUTH_ADAPTERS).sort()).toEqual([...INTERACTIVE_AUTH_AGENT_IDS].sort());
});

test("official launch differences are applied without rewriting ACP wrappers", () => {
  expect(adaptAuthLaunch("claude-code", "console-login", { command: "claude.cmd", args: ["login"] }).args).toEqual(["auth", "login", "--console"]);
  expect(adaptAuthLaunch("codex", undefined, { command: "codex", args: ["login"] }).args).toEqual(["login", "--device-auth"]);
  expect(adaptAuthLaunch("gemini-cli", undefined, { command: "gemini", args: [] }).extraEnv.NO_BROWSER).toBe("true");
  expect(adaptAuthLaunch("claude-code", undefined, { command: "npx", args: ["-y", "@agentclientprotocol/claude-agent-acp", "--cli", "auth", "login"] }).args).toEqual(["-y", "@agentclientprotocol/claude-agent-acp", "--cli", "auth", "login"]);
});

test("bordered and numbered Ink menus preserve keyboard selection", () => {
  const parsed = parseAuthScreen("gemini-cli", "│ Select authentication method │\n│ ❯ 1. Login with Google │\n│   2. Use Gemini API Key │\n│ Enter to select │");
  expect(parsed.prompt?.options?.[1]?.label).toBe("Use Gemini API Key");
  expect(authResponseKeys(parsed, "1")).toBe("\x1b[B\r");
});

test("Qwen/Ink menus become choices and navigate from the current selection", () => {
  const parsed = parseAuthScreen("qwen-code", "Connect a Provider\n● Qwen Account with Subscription\n○ QwenCloud\n○ Custom Provider\nEnter to select");
  expect(parsed.prompt?.options?.map((o) => o.label)).toEqual(["Qwen Account with Subscription", "QwenCloud", "Custom Provider"]);
  expect(authResponseKeys(parsed, "2")).toBe("\x1b[B\x1b[B\r");
  expect(() => authResponseKeys(parsed, "99")).toThrow();
});

test("device code is displayed without creating a CLI input for browser instructions", () => {
  const parsed = parseAuthScreen("codex", "Open https://auth.openai.com/codex/device\nEnter code: ABCD-EFGH in your browser");
  expect(parsed.url).toBe("https://auth.openai.com/codex/device");
  expect(parsed.userCode).toBe("ABCD-EFGH");
  expect(parsed.prompt).toBeNull();
});

test("Antigravity and Gemini manual callbacks accept a code in the application", () => {
  for (const id of ["antigravity", "gemini-cli"]) {
    const parsed = parseAuthScreen(id, "Paste the authorization code:");
    expect(parsed.prompt?.kind).toBe("input");
    expect(authResponseKeys(parsed, "auth-code")).toBe("auth-code\r");
    expect(() => authResponseKeys(parsed, "code\ncommand")).toThrow();
  }
});

test("provider credentials are secret inputs; documentation links are excluded", () => {
  const parsed = parseAuthScreen("goose", "See https://example.com/docs/auth\nEnter your API key:");
  expect(parsed.url).toBeNull();
  expect(parsed.prompt?.secret).toBe(true);
});

test("numbered methods and confirmation prompts use typed answers", () => {
  const parsed = parseAuthScreen("kiro-cli", "Choose login method\n1. Builder ID\n2. IAM Identity Center\nEnter choice:");
  expect(authResponseKeys(parsed, "2")).toBe("2\r");
  expect(authResponseKeys(parseAuthScreen("cline", "Continue? [Y/n]"), "yes")).toBe("y\r");
  expect(parseAuthScreen("unknown-cli", "Paste authorization code:").prompt).toBeNull();
});

test("Goose dialoguer options and default fields can be completed without a terminal", () => {
  const parsed = parseAuthScreen("goose", "What would you like to configure?\n❯ Configure Providers\n  Add Extension\n  Exit\n");
  expect(parsed.prompt?.options).toHaveLength(3);
  expect(authResponseKeys(parsed, "1")).toBe("\x1b[B\r");
  expect(authResponseKeys(parseAuthScreen("goose", "Enter model (default: gpt-4.1):"), "")).toBe("\r");
});
