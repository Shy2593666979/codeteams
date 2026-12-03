import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { ToolkitError } from "../errors";
import { record } from "./http";
import { resolveWorkBuddyRuntime } from "./workbuddy-path";
import { WORKBUDDY_AUTH_HELPER } from "./workbuddy-auth-helper";

const MAX_INPUT = 65_536;
export const validWorkBuddyToken = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 32768 && /^[A-Za-z0-9._~+\/-]+=*$/.test(value);
const helperErrors: Record<string, string> = {
  INVALID_FORMAT: "WorkBuddy 登录凭据格式无效，请重新登录或更新适配器。",
  UNSUPPORTED_ENVELOPE: "暂不支持此 WorkBuddy 加密格式，请更新适配器。",
  RUNTIME_UNAVAILABLE: "WorkBuddy 运行时不支持凭据处理接口，请检查客户端版本。",
  KEY_MISMATCH: "WorkBuddy 登录凭据与所选客户端不匹配，请选择对应版本的客户端。",
  DECRYPT_FAILED: "WorkBuddy 登录凭据校验失败，请重新登录客户端。",
};

/** Fixed worker code only. The token is returned to main-process memory, never
 * logged or persisted. This worker does not start the GUI or open a CDP port. */
export async function decryptWorkBuddyToken(executable: string, value: unknown, signal: AbortSignal): Promise<string> {
  const input = JSON.stringify({ version: 1, operation: "decrypt", value });
  if (Buffer.byteLength(input) > MAX_INPUT) throw new ToolkitError(helperErrors.INVALID_FORMAT!);
  if (signal.aborted) throw new ToolkitError("WorkBuddy 凭据处理已取消。");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(NODE_|ELECTRON_|WORKBUDDY_)/i.test(key)));
  env.ELECTRON_RUN_AS_NODE = "1";
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ["-e", WORKBUDDY_AUTH_HELPER], { env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output: Buffer[] = [];
    let outputSize = 0;
    let errorSize = 0;
    let settled = false;
    const finish = (error?: ToolkitError, token?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (child.exitCode === null) child.kill();
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      for (const chunk of output) chunk.fill(0);
      output = [];
      if (error) reject(error); else resolve(token!);
    };
    const onAbort = () => finish(new ToolkitError("WorkBuddy 凭据处理已取消。"));
    const timer = setTimeout(() => finish(new ToolkitError("WorkBuddy 凭据处理超时，已停止辅助进程，请稍后重试。")), 10_000);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    child.once("error", () => finish(new ToolkitError("无法启动 WorkBuddy 凭据辅助进程，请检查客户端路径。")));
    child.stdin.on("error", () => finish(new ToolkitError("WorkBuddy 凭据辅助进程通信失败。")));
    child.stdout.on("data", (chunk: Buffer) => {
      outputSize += chunk.length;
      if (outputSize > MAX_INPUT) finish(new ToolkitError("WorkBuddy 凭据辅助进程返回异常，已停止处理。"));
      else output.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errorSize += chunk.length;
      if (errorSize > 8192) finish(new ToolkitError("WorkBuddy 凭据辅助进程返回异常，已停止处理。"));
    });
    child.once("close", code => {
      if (settled) return;
      let reply: Record<string, unknown>;
      try { reply = record(JSON.parse(Buffer.concat(output).toString("utf8"))); }
      catch { finish(new ToolkitError("WorkBuddy 凭据辅助进程响应无效，请检查客户端版本。")); return; }
      if (code === 0 && reply.version === 1 && reply.ok === true && validWorkBuddyToken(reply.accessToken)) finish(undefined, reply.accessToken);
      else finish(new ToolkitError(typeof reply.reason === "string" && helperErrors[reply.reason] || "WorkBuddy 凭据处理失败，请检查客户端版本与登录状态。"));
    });
    child.stdin.end(input);
  });
}

export interface WorkBuddyAuth { token: string; uid: string; domain?: string; enterpriseId?: string }

export function workBuddyCredentialCandidates(): string[] {
  const relative = join("CodeBuddyExtension", "Data", "Public", "auth", "workbuddy-desktop.info");
  const home = homedir();
  if (process.platform === "win32") return [...new Set([process.env.LOCALAPPDATA || join(home, "AppData", "Local"), process.env.APPDATA || join(home, "AppData", "Roaming")])].map(base => join(base, relative));
  if (process.platform === "darwin") return [join(home, "Library", "Application Support", relative)];
  return [join(process.env.XDG_DATA_HOME || join(home, ".local", "share"), "CodeBuddyExtension", "Data", "Public", "auth", "Tencent-Cloud.coding-copilot.info"), join(process.env.XDG_CONFIG_HOME || join(home, ".config"), relative)];
}

export async function readWorkBuddyAuth(appPath: string, signal: AbortSignal, deps: { candidates?: string[]; decrypt?: typeof decryptWorkBuddyToken; resolve?: typeof resolveWorkBuddyRuntime } = {}): Promise<WorkBuddyAuth> {
  let bytes: string | undefined;
  for (const path of deps.candidates ?? workBuddyCredentialCandidates()) {
    if (!isAbsolute(path)) continue;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if ((await stat(path)).size > MAX_INPUT) throw new ToolkitError(helperErrors.INVALID_FORMAT!);
        bytes = await readFile(path, "utf8"); break;
      } catch (error) {
        if (error instanceof ToolkitError) throw error;
        if (["EACCES", "EPERM", "EBUSY"].includes(String(record(error).code)) && attempt < 2) { await pause(500, undefined, { signal }); continue; }
        break;
      }
    }
    if (bytes !== undefined) break;
  }
  if (bytes === undefined) throw new ToolkitError("未找到 WorkBuddy 本机登录会话，请先在客户端登录一次。");
  let session: Record<string, unknown>;
  try { session = record(JSON.parse(bytes.replace(/^\uFEFF/, ""))); }
  catch { throw new ToolkitError(helperErrors.INVALID_FORMAT!); }
  const auth = record(session.auth);
  const account = record(session.account);
  const headerValue = (value: unknown) => typeof value === "string" && /^[\x21-\x7e]{1,2048}$/.test(value);
  if (!headerValue(account.uid) || (auth.domain && !headerValue(auth.domain)) || (account.enterpriseId && !headerValue(account.enterpriseId))) throw new ToolkitError(helperErrors.INVALID_FORMAT!);
  if (auth.endpoint && auth.endpoint !== "https://copilot.tencent.com" && auth.endpoint !== "https://copilot.tencent.com/") throw new ToolkitError("当前适配器仅支持 WorkBuddy 国内版官方签到服务。");
  if (auth.domain === "www.workbuddy.ai") throw new ToolkitError("当前适配器仅支持 WorkBuddy 国内版登录会话。");
  let token: string;
  if (validWorkBuddyToken(auth.accessToken)) token = auth.accessToken;
  else {
    const encrypted = record(auth.accessToken);
    if (encrypted.$wbEncrypted !== 1 || typeof encrypted.envelope !== "string") throw new ToolkitError(helperErrors.INVALID_FORMAT!);
    const executable = await (deps.resolve ?? resolveWorkBuddyRuntime)(appPath);
    token = await (deps.decrypt ?? decryptWorkBuddyToken)(executable, auth.accessToken, signal);
    if (!validWorkBuddyToken(token)) throw new ToolkitError(helperErrors.INVALID_FORMAT!);
  }
  return { token, uid: account.uid as string, ...(auth.domain ? { domain: auth.domain as string } : {}), ...(account.enterpriseId ? { enterpriseId: account.enterpriseId as string } : {}) };
}
