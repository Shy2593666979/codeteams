import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import xterm from "@xterm/headless";
import type { IPty } from "node-pty";
import type { AgentAuthProgress } from "@codeteams/shared";
import { killProcessTree, redactSecrets } from "@codeteams/acp";
import { AUTH_ADAPTERS, authResponseKeys, parseAuthScreen, type ParsedAuthScreen } from "./agent-auth-adapters";

// node-pty must remain on disk: its native module and Windows worker cannot be bundled.
function loadPty(): typeof import("node-pty") {
  const packaged = join(dirname(process.execPath), "auth-runtime", "node-pty", "lib", "index.js");
  const require = createRequire(import.meta.url);
  const entry = existsSync(packaged) ? packaged : require.resolve("node-pty");
  if (process.platform === "win32") {
    // node-pty 1.1.0 forks process.execPath solely to enumerate console children.
    // A compiled Bun executable cannot run that helper. We own process-tree
    // termination below, so disable that redundant enumeration (not PTY cleanup).
    const { WindowsPtyAgent } = require(join(dirname(entry), "windowsPtyAgent.js"));
    WindowsPtyAgent.prototype._getConsoleProcessList = () => Promise.resolve([]);
  }
  return require(entry);
}

export class AgentAuthSession {
  readonly id = randomUUID();
  readonly exited: Promise<number>;
  readonly firstProgress: Promise<void>;
  private proc: IPty;
  private terminal = new xterm.Terminal({ cols: 160, rows: 60, scrollback: 0, allowProposedApi: true });
  private stopped = false;
  private renderTimer?: ReturnType<typeof setTimeout>;
  private timeout: ReturnType<typeof setTimeout>;
  private parsed: ParsedAuthScreen | null = null;
  private fingerprint = "";
  private submittedFingerprint: string | null = null;
  private openedAuth = false;
  private sawAuthStep = false;
  private secrets: string[];
  private resolveFirst!: () => void;
  progress: AgentAuthProgress;

  constructor(private options: {
    agentId: string;
    argv: string[];
    cwd: string;
    env: Record<string, string | undefined>;
    secrets: string[];
    onProgress: (progress: AgentAuthProgress) => void;
    onSuccess: () => void;
    onTimeout: () => void;
  }) {
    if (!AUTH_ADAPTERS[options.agentId]) throw new Error("该 Agent 尚未提供应用内授权适配，请使用 API Key 或显式选择终端登录。");
    this.secrets = [...options.secrets];
    this.progress = { sessionId: this.id, prompt: null, url: null, userCode: null, message: "正在启动官方授权流程…" };
    this.firstProgress = new Promise((resolve) => { this.resolveFirst = resolve; });
    this.proc = loadPty().spawn(options.argv[0]!, options.argv.slice(1), {
      cwd: options.cwd,
      env: Object.fromEntries(Object.entries({ ...options.env, TERM: "xterm-256color" }).filter((e): e is [string, string] => typeof e[1] === "string")),
      name: "xterm-256color", cols: 160, rows: 60,
    });
    this.exited = new Promise((resolve) => {
      this.proc.onExit(({ exitCode }) => {
        clearTimeout(this.timeout);
        clearTimeout(this.renderTimer);
        if (this.stopped) { resolve(exitCode); return; }
        // Flush the terminal write queue before examining the last screen.
        this.terminal.write("", () => { this.render(); resolve(exitCode); });
      });
    });
    this.proc.onData((data) => {
      this.terminal.write(data, () => {
        clearTimeout(this.renderTimer);
        this.renderTimer = setTimeout(() => this.render(), 100);
      });
    });
    this.timeout = setTimeout(() => { options.onTimeout(); void this.cancel(); }, 10 * 60_000);
    this.timeout.unref();
  }

  private render() {
    if (this.stopped) return;
    const buffer = this.terminal.buffer.active;
    let screen = "";
    for (let i = 0; i < this.terminal.rows; i++) {
      const line = buffer.getLine(buffer.viewportY + i);
      screen += (line?.isWrapped ? "" : "\n") + (line?.translateToString(true) ?? "");
    }
    const parsed = parseAuthScreen(this.options.agentId, screen);
    const adapter = AUTH_ADAPTERS[this.options.agentId]!;
    if (parsed.url || parsed.userCode || (parsed.prompt && /auth|login|sign.in|provider|登录|授权|认证/i.test(screen))) this.sawAuthStep = true;
    // Re-authenticating an already signed-in persistent TUI needs /auth first.
    if (!this.sawAuthStep && !this.openedAuth && adapter.openAuthCommand && adapter.ready?.test(screen)) {
      this.openedAuth = true;
      this.proc.write(`${adapter.openAuthCommand}\r`);
      return;
    }
    const fingerprint = JSON.stringify(parsed.prompt);
    const changed = fingerprint !== this.fingerprint;
    this.parsed = parsed;
    this.fingerprint = fingerprint;
    if (changed) this.submittedFingerprint = null;
    const prompt = parsed.prompt && this.submittedFingerprint !== fingerprint
      ? { ...parsed.prompt, id: changed ? randomUUID() : this.progress.prompt?.id ?? randomUUID() }
      : null;
    const progress: AgentAuthProgress = {
      sessionId: this.id,
      prompt: prompt ? {
        ...prompt,
        title: this.redact(prompt.title),
        options: prompt.options?.map((option) => ({ ...option, label: this.redact(option.label) })),
      } : null,
      url: parsed.url ?? this.progress.url,
      userCode: parsed.userCode ?? this.progress.userCode,
      message: prompt ? "请完成下面的授权步骤" : parsed.url || this.progress.url ? "请在浏览器中完成授权，完成后自动验证连接" : "正在等待官方授权流程；尚未识别到可操作步骤",
    };
    if (JSON.stringify(progress) !== JSON.stringify(this.progress)) {
      this.progress = progress;
      this.options.onProgress(progress);
    }
    if (prompt || progress.url) this.resolveFirst();
    if (parsed.success && (!adapter.openAuthCommand || this.sawAuthStep)) this.options.onSuccess();
  }

  respond(sessionId: string, promptId: string, value: string) {
    if (this.stopped || sessionId !== this.id || promptId !== this.progress.prompt?.id || !this.parsed) throw new Error("授权步骤已过期，请使用当前显示的步骤");
    const keys = authResponseKeys(this.parsed, value);
    // Redact all submitted text, including callback codes that a CLI might echo.
    if (this.parsed.prompt?.kind === "input") this.secrets.push(value);
    this.submittedFingerprint = this.fingerprint;
    this.progress = { ...this.progress, prompt: null, message: "已提交，正在等待下一步…" };
    this.options.onProgress(this.progress);
    this.proc.write(keys);
  }

  private redact(text: string) {
    let clean = redactSecrets(text, this.secrets);
    for (const secret of this.secrets) if (secret) clean = clean.split(secret).join("[REDACTED]");
    return clean;
  }

  async cancel() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timeout);
    clearTimeout(this.renderTimer);
    this.resolveFirst();
    await killProcessTree(this.proc.pid).catch(() => {});
    try { this.proc.kill(); } catch { /* already exited */ }
    this.terminal.dispose();
  }

  dispose() {
    if (!this.stopped) {
      try { this.proc.kill(); } catch { /* already released */ }
    }
    this.stopped = true;
    clearTimeout(this.timeout);
    clearTimeout(this.renderTimer);
    this.resolveFirst();
    this.terminal.dispose();
  }
}
