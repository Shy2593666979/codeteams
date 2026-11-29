/** Public state only: never includes terminal output or submitted credentials. */
export interface AgentAuthPrompt {
  id: string;
  kind: "choice" | "input" | "confirm";
  title: string;
  secret?: boolean;
  optional?: boolean;
  options?: { id: string; label: string }[];
}

export interface AgentAuthProgress {
  sessionId: string;
  prompt: AgentAuthPrompt | null;
  url: string | null;
  userCode: string | null;
  message: string;
}

// Explicit opt-in. Unknown/custom CLIs must not be labelled as browser-compatible.
export const INTERACTIVE_AUTH_AGENT_IDS: readonly string[] = [
  "antigravity", "codex", "claude-code", "gemini-cli", "cursor-agent",
  "github-copilot-cli", "kiro-cli", "qwen-code", "kimi-code", "qoder-cli",
  "codebuddy-code", "trae-cli", "minimax-code", "iflow-cli", "opencode", "cline", "goose",
];
