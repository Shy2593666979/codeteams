import type { AgentAuthPrompt } from "@codeteams/shared";

interface AuthAdapter {
  name: string;
  success: RegExp;
  input: RegExp;
  fields?: RegExp;
  env?: Record<string, string>;
  openAuthCommand?: string;
  ready?: RegExp;
  plainMenu?: boolean;
}
const codeInput = /(?:enter|paste|输入|粘贴).{0,70}(?:authorization code|authentication code|verification code|auth code|验证码|授权码)|(?:enter|paste).{0,30}\bcode\b/i;
const credentialInput = /(?:enter|paste|provide|输入|粘贴).{0,60}(?:api.?key|token|secret|password|密钥|令牌|密码)/i;
const success = /(?:successfully (?:logged|signed) in|(?:login|authentication|authorization) (?:successful|complete|succeeded)|logged in as|登录成功|授权成功|认证成功)/i;
const adapter = (name: string): AuthAdapter => ({
  name, success, input: new RegExp(`${codeInput.source}|${credentialInput.source}`, "i"),
});

/** Keep provider-specific behavior here, never in renderer conditionals. */
export const AUTH_ADAPTERS: Record<string, AuthAdapter> = {
  "antigravity": adapter("Antigravity"),
  "codex": adapter("Codex"),
  "claude-code": adapter("Claude Code"),
  "gemini-cli": { ...adapter("Gemini CLI"), env: { NO_BROWSER: "true" }, openAuthCommand: "/auth", ready: /type your message|ask anything/i, success: /authenticated|signed in|type your message|ask anything|登录成功|认证成功/i },
  "cursor-agent": adapter("Cursor"),
  "github-copilot-cli": adapter("GitHub Copilot"),
  "kiro-cli": { ...adapter("Kiro"), input: /(?:start URL|SSO URL|region|区域)|enter.{0,40}code/i },
  "qwen-code": { ...adapter("Qwen Code"), openAuthCommand: "/auth", ready: /type your message|type a message/i, success: /authentication successful|type your message|type a message|登录成功|认证成功/i, fields: /^(?:API Key|Base URL|Model IDs|API 密钥|模型 ID)\s*[:：]?$/i },
  "kimi-code": adapter("Kimi Code"),
  "qoder-cli": adapter("Qoder"),
  "codebuddy-code": adapter("WorkBuddy"),
  "trae-cli": adapter("TRAE"),
  "minimax-code": adapter("MiniMax Code"),
  "iflow-cli": adapter("iFlow"),
  "opencode": { ...adapter("OpenCode"), fields: /^(?:API key|API token|Authorization code)\s*[:：]?$/i },
  "cline": adapter("Cline"),
  "goose": { ...adapter("Goose"), plainMenu: true, input: new RegExp(`${credentialInput.source}|(?:enter|provide).{0,50}(?:model|endpoint|base.?url|host)`, "i") },
};

/** Normalize official CLI commands only; ACP-provided wrapper arguments stay intact. */
export function adaptAuthLaunch(agentId: string, methodId: string | undefined, plan: { command: string; args: string[]; extraEnv?: Record<string, string> }) {
  const binary = plan.command.replace(/\\/g, "/").split("/").at(-1)!.replace(/\.(?:cmd|exe|bat)$/i, "");
  let args = [...plan.args];
  if (agentId === "claude-code" && binary === "claude" && args[0] === "login") {
    args = ["auth", ...args];
    if (methodId === "console-login" && !args.includes("--console")) args.push("--console");
  }
  if (agentId === "codex" && binary === "codex" && args.length === 1 && args[0] === "login") args.push("--device-auth");
  return { ...plan, args, extraEnv: { ...plan.extraEnv, ...AUTH_ADAPTERS[agentId]?.env } };
}

export interface ParsedAuthScreen {
  prompt: Omit<AgentAuthPrompt, "id"> | null;
  selectedIndex: number;
  numeric: boolean;
  url: string | null;
  userCode: string | null;
  success: boolean;
}

/** Parse the current terminal screen, not an accumulated ANSI transcript. */
export function parseAuthScreen(agentId: string, screen: string): ParsedAuthScreen {
  const config = AUTH_ADAPTERS[agentId];
  const lines = screen.split(/\r?\n/).map((line) => line.trim().replace(/^[│┃]\s*|\s*[│┃]$/g, "")).filter(Boolean);
  const text = lines.join("\n");
  const urls = text.match(/https?:\/\/[^\s<>"'\x1b]+/g) ?? [];
  // A documentation link is never an authorization destination.
  const url = urls.map((u) => u.replace(/[).,;\]│┃]+$/, "")).find((u) =>
    /auth|oauth|login|signin|sign-in|device|activate|connect|verification/i.test(u) &&
    !/\/docs?\/|github\.com\/[^/]+\/[^/]+/i.test(u),
  ) ?? null;
  const code = text.match(/user_code=([\w-]{4,16})/i)?.[1] ??
    text.match(/(?:code|验证码|设备码)\s*[:：]?\s+([A-Z0-9]{3,8}-[A-Z0-9]{3,8})\b/i)?.[1] ?? null;
  const result: ParsedAuthScreen = { prompt: null, selectedIndex: 0, numeric: false, url, userCode: code, success: Boolean(config?.success.test(text)) };
  if (!config) return result;

  // Ink, clack and dialoguer use these markers for single-select menus.
  const marked = lines.map((line) => line.match(/^[│┃]?\s*([❯›>●◉○◯◆◇]|[»])\s+(?:\d+[.)]\s*)?(.+)$/u));
  const options = marked.flatMap((m) => m ? [{ label: m[2]!.trim(), active: /[❯›>●◉◆»]/u.test(m[1]!) }] : []);
  if (options.length >= 2 && options.some((o) => o.active)) {
    result.selectedIndex = Math.max(0, options.findIndex((o) => o.active));
    result.prompt = { kind: "choice", title: `选择 ${config.name} 登录选项`, options: options.map((o, i) => ({ id: String(i), label: o.label })) };
    return result;
  }
  // dialoguer (Goose) marks only the current row; other options are indented.
  if (config.plainMenu) {
    const raw = screen.split(/\r?\n/);
    const selected = raw.findIndex((line) => /^\s*[❯›>]\s+\S/u.test(line));
    if (selected >= 0) {
      const isOption = (line: string) => /^\s{2,}\S/.test(line) && !/↑|↓|press|enter|esc/i.test(line);
      let first = selected;
      let last = selected;
      while (first > 0 && isOption(raw[first - 1]!)) first--;
      while (last + 1 < raw.length && isOption(raw[last + 1]!)) last++;
      if (last > first) {
        result.selectedIndex = selected - first;
        result.prompt = { kind: "choice", title: `选择 ${config.name} 配置项`, options: raw.slice(first, last + 1).map((label, i) => ({ id: String(i), label: label.trim().replace(/^[❯›>]\s+/u, "") })) };
        return result;
      }
    }
  }
  const numbered = lines.map((line) => line.match(/^(?:([❯›>»])\s*)?(\d+)[.)]\s+(.+)$/u)).filter((m) => m !== null);
  if (numbered.length >= 2 && /(?:select|choose|选择|请选择|enter.*(?:number|choice))/i.test(text)) {
    result.numeric = !numbered.some((m) => m[1]);
    result.selectedIndex = Math.max(0, numbered.findIndex((m) => m[1]));
    result.prompt = { kind: "choice", title: `选择 ${config.name} 登录方式`, options: numbered.map((m, i) => ({ id: result.numeric ? m[2]! : String(i), label: m[3]! })) };
    return result;
  }
  // Only inspect the tail for input; earlier instructions often say "enter the code in your browser".
  const tail = lines.slice(-4).join("\n");
  const inputLine = lines.slice(-8).reverse().find((line) => config.input.test(line) || config.fields?.test(line));
  if (inputLine && !/(?:in (?:your |the )?browser|on (?:the |this )?(?:website|page)|at https?:|在浏览器|网页中)/i.test(inputLine)) {
    result.prompt = { kind: "input", title: inputLine.replace(/^[│┃?◇◆›>\s]+/u, "").slice(0, 250), optional: /optional|default|leave blank|可选|默认/i.test(inputLine), secret: credentialInput.test(inputLine) || /api.?key|api.?token|密钥/i.test(inputLine) };
  } else if (/(?:\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\])/i.test(tail)) {
    result.prompt = { kind: "confirm", title: lines.at(-1)!.slice(0, 250), options: [{ id: "yes", label: "确认" }, { id: "no", label: "取消" }] };
  } else if (/press (?:enter|return)|按.*回车/i.test(tail)) {
    result.prompt = { kind: "confirm", title: "继续授权", options: [{ id: "enter", label: "继续" }] };
  }
  return result;
}

/** Only typed responses to a live prompt can reach the CLI; raw terminal input is not exposed. */
export function authResponseKeys(parsed: ParsedAuthScreen, value: string): string {
  const prompt = parsed.prompt;
  if (!prompt) throw new Error("当前没有等待输入的授权步骤");
  if (/[\r\n\x00-\x1f\x7f]/.test(value) || value.length > 4096) throw new Error("授权输入包含无效字符");
  if (prompt.kind === "input") {
    if (!value.trim() && !prompt.optional) throw new Error("请输入授权信息");
    return `${value}\r`;
  }
  if (!prompt.options?.some((option) => option.id === value)) throw new Error("授权选项无效或已过期");
  if (prompt.kind === "confirm") return value === "enter" ? "\r" : value === "yes" ? "y\r" : "n\r";
  if (parsed.numeric) return `${value}\r`;
  const delta = Number(value) - parsed.selectedIndex;
  return (delta < 0 ? "\x1b[A" : "\x1b[B").repeat(Math.abs(delta)) + "\r";
}
