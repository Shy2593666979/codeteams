import type { ToolkitProvider, ToolkitResult } from "../types";
import { ToolkitError } from "../errors";
import { numeric, record } from "./http";
import { readWorkBuddyAuth, type WorkBuddyAuth } from "./workbuddy-auth";

function field(value: unknown, key: string, depth = 0): unknown {
  const body = record(value);
  if (body[key] !== undefined && body[key] !== null) return body[key];
  if (depth >= 6) return undefined;
  for (const name of ["data", "result", "resp", "response"]) {
    const result = field(body[name], key, depth + 1);
    if (result !== undefined) return result;
  }
  return undefined;
}

export function createWorkBuddyProvider(deps: { auth?: (path: string, signal: AbortSignal) => Promise<WorkBuddyAuth>; request?: typeof fetch } = {}): ToolkitProvider {
  return { id: "workbuddy", async run(task, signal): Promise<ToolkitResult> {
    const auth = await (deps.auth ?? readWorkBuddyAuth)(task.appPath, signal);
    const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${auth.token}`, "X-User-Id": auth.uid, "User-Agent": "WorkBuddy" };
    if (auth.domain) headers["X-Domain"] = auth.domain;
    if (auth.enterpriseId) { headers["X-Enterprise-Id"] = auth.enterpriseId; headers["X-Tenant-Id"] = auth.enterpriseId; }
    const call = async (action: "checkin-activity-status" | "daily-checkin"): Promise<unknown> => {
      let response: Response;
      try {
        response = await (deps.request ?? fetch)(`https://copilot.tencent.com/v2/billing/meter/${action}`, { method: "POST", headers, body: "{}", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
      } catch { throw new ToolkitError(action === "daily-checkin" ? "WorkBuddy 领取请求超时或连接中断，结果尚不确定；下次执行会先查询状态，请勿连续重试。" : "WorkBuddy 状态查询失败，请检查网络后重试。"); }
      if (response.status === 401 || response.status === 403) throw new ToolkitError("WorkBuddy 登录态已失效或访问被拒绝，请在客户端重新登录。");
      let body: unknown;
      try {
        const text = await response.text();
        if (text.length > 1_000_000) throw new Error();
        body = JSON.parse(text);
      } catch { throw new ToolkitError("WorkBuddy 返回了无法识别的数据，请更新适配器或稍后重试。"); }
      const code = field(body, "code");
      if (action === "daily-checkin" && response.status === 400 && code === 10001) return { already: true };
      if (!response.ok) throw new ToolkitError(`WorkBuddy 签到接口返回 HTTP ${response.status}，请稍后重试。`);
      if (action === "daily-checkin" && (body === null || code === 10001)) return { already: true };
      if (code !== undefined && code !== 0) throw new ToolkitError(`WorkBuddy 签到被拒绝（错误码 ${typeof code === "number" ? code : "未知"}），请在客户端查看活动状态。`);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new ToolkitError("WorkBuddy 返回的签到数据格式无效。");
      return body;
    };
    const before = await call("checkin-activity-status");
    if (field(before, "active") === false) return { status: "skipped", summary: "WorkBuddy 签到活动当前未开启，已跳过。" };
    const checked = field(before, "today_checked_in");
    if (checked === true || checked === 1) return { status: "already", summary: "WorkBuddy 今日已签到，无需重复领取。" };
    if (checked !== false && checked !== 0) throw new ToolkitError("无法确认 WorkBuddy 签到状态，已停止领取，请更新适配器。");
    const claim = await call("daily-checkin");
    if (record(claim).already === true) return { status: "already", summary: "WorkBuddy 服务端确认今日已领取，无需重复签到。" };
    const credits = numeric(field(claim, "credit"));
    // /v2 returns an explicit credit receipt; no amount is guessed from status.
    if (credits === undefined) throw new ToolkitError("WorkBuddy 未返回领取凭证，结果尚不确定，请在客户端检查后再试。");
    let confirmed = false;
    try { const after = await call("checkin-activity-status"); confirmed = [true, 1].includes(field(after, "today_checked_in") as boolean | number); } catch { /* The explicit claim receipt remains valid if the refresh is down. */ }
    return { status: "success", summary: `WorkBuddy 签到成功，领取 ${credits} 积分。${confirmed ? "" : "领取接口已确认，状态同步可能稍有延迟。"}`, credits };
  } };
}
