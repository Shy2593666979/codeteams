import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import type { QuotaObservation } from "./types";

export function findCodex(configured: string): string {
  if (configured) {
    if (!isAbsolute(configured) || !existsSync(configured) || !/\.exe$/i.test(configured)) throw new Error("请选择 Codex 原生可执行文件（.exe）。");
    return configured;
  }
  const npm = join(process.env.APPDATA || "", "npm/node_modules/@openai/codex");
  const candidates = [
    join(npm, "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe"),
    join(npm, "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe"),
    join(npm, "vendor/x86_64-pc-windows-msvc/codex/codex.exe"),
    ...(process.env.PATH || "").split(delimiter).filter(Boolean).map(p => join(p, process.platform === "win32" ? "codex.exe" : "codex")),
  ];
  const found = candidates.find(existsSync);
  if (!found) throw new Error("未找到 Codex CLI，请在配置中选择 codex.exe。");
  return found;
}

export function parseQuota(value: any, account: string, now: number): QuotaObservation {
  const buckets = value?.rateLimitsByLimitId;
  const entries: [string, any][] = buckets && Object.keys(buckets).length ? Object.entries(buckets) : [["codex", value?.rateLimits]];
  // Only the main Codex pool: never mistake a review/model-specific bucket for subscription quota.
  const data = entries.find(([key]) => key === "codex");
  for (const slot of ["primary", "secondary"]) {
    const w = data?.[1]?.[slot];
    if (w?.windowDurationMins !== 300 || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent > 100 || typeof w.resetsAt !== "number" || !Number.isFinite(w.resetsAt) || w.resetsAt <= 0) continue;
    return { account, bucket: "codex", used: w.usedPercent, resetsAt: w.resetsAt * (w.resetsAt < 1e12 ? 1000 : 1), observedAt: now };
  }
  throw new Error("Codex 未返回可确认的五小时额度窗口；已暂停自动触发。");
}

export async function readQuota(path: string, signal: AbortSignal): Promise<QuotaObservation> {
  const child = spawn(path, ["app-server"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], signal });
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let serial = 0;
  const fail = () => { for (const p of pending.values()) p.reject(new Error("Codex 额度服务已退出或无法连接。")); pending.clear(); };
  child.on("error", fail); child.on("exit", fail);
  child.stdin.on("error", fail);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => {
    if (line.length > 8 * 1024 * 1024) { child.kill(); return; }
    try {
      const m = JSON.parse(line);
      if (m.method && m.id != null) child.stdin.write(JSON.stringify({ id: m.id, error: { code: -32601, message: "Unsupported interactive request" } }) + "\n");
      else if (pending.has(m.id)) {
        const p = pending.get(m.id)!; pending.delete(m.id);
        if (m.error) p.reject(new Error("Codex 额度读取被拒绝，请检查官方 CLI 登录状态。")); else p.resolve(m.result);
      }
    } catch { /* Ignore non-protocol diagnostic lines. */ }
  });
  const request = (method: string, params: object) => new Promise<any>((resolve, reject) => {
    const id = ++serial; pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
  try {
    await request("initialize", { clientInfo: { name: "codeteams-quota", version: "1.0.0" } });
    child.stdin.write(JSON.stringify({ method: "initialized", params: {} }) + "\n");
    const account = (await request("account/read", { refreshToken: false }))?.account;
    if (account?.type !== "chatgpt" || typeof account.email !== "string" || !account.email) throw new Error("请先通过 Codex CLI 登录 ChatGPT 订阅账号。");
    const { createHash } = await import("node:crypto");
    const identity = createHash("sha256").update(`${account.email}:${account.planType || ""}`).digest("hex");
    return parseQuota(await request("account/rateLimits/read", {}), identity, Date.now());
  } finally { lines.close(); child.kill(); fail(); }
}

export function triggerWindow(path: string, cwd: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  mkdirSync(cwd, { recursive: true });
  return new Promise((resolve, reject) => {
    const child = spawn(path, ["exec", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "-c", 'approval_policy="never"', "-c", 'model_reasoning_effort="low"', "-c", 'model_provider="codeteams_http"', "-c", 'model_providers.codeteams_http={name="CodeTeams HTTPS",wire_api="responses",requires_openai_auth=true,supports_websockets=false}', "--json", "-"], { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const abort = () => {
      if (process.platform === "win32" && child.pid) execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => { child.kill(); });
      else child.kill();
      reject(new Error("轻量请求已超时或取消；本次不自动重试。"));
    };
    signal.addEventListener("abort", abort, { once: true });
    let completed = false, failed = false;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => { try { const m = JSON.parse(line); if (m.type === "turn.completed") completed = true; if (m.type === "turn.failed" || m.type === "error") failed = true; } catch {} });
    child.stderr.resume(); child.stdin.on("error", () => {});
    child.on("error", () => { signal.removeEventListener("abort", abort); reject(new Error("轻量请求未能启动；本次不自动重试。")); });
    child.on("close", code => { signal.removeEventListener("abort", abort); lines.close(); code === 0 && completed && !failed ? resolve() : reject(new Error("轻量请求结果未确认；本次不自动重试。")); });
    child.stdin.end("Reply with OK only. Do not use tools, read files, or execute commands.");
  });
}
