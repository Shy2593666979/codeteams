import type { ToolkitProvider, ToolkitTask, ToolkitResult } from "../types";
import { ToolkitError } from "../errors";
import { readTraeAuth, type TraeAuth } from "./trae-auth";
import { numeric, postJson, record, type JsonRecord } from "./http";

function statusData(reply: JsonRecord): JsonRecord {
  if (reply.code !== undefined && reply.code !== 0) {
    if (reply.code === 1001 || reply.code === 401) throw new ToolkitError("TRAE 登录态已失效，请在客户端重新登录。");
    throw new ToolkitError(`TRAE 接口拒绝请求（错误码 ${typeof reply.code === "number" ? reply.code : "未知"}），请稍后重试。`);
  }
  return reply.data && typeof reply.data === "object" ? record(reply.data) : reply;
}

export function createTraeProvider(deps: { auth?: (path: string) => Promise<TraeAuth>; request?: typeof fetch } = {}): ToolkitProvider {
  return { id: "trae", async run(task: ToolkitTask, signal: AbortSignal): Promise<ToolkitResult> {
    const auth = await (deps.auth ?? readTraeAuth)(task.dataPath);
    const headers: Record<string, string> = { Authorization: `Cloud-IDE-JWT ${auth.token}`, "x-device-id": auth.deviceId };
    if (auth.region) headers["X-User-Region"] = auth.region;
    const call = (method: "status" | "claim") => postJson(`https://api.trae.cn/trae/api/v2/ug/checkin_credits/${method}`, headers, { req_source: 2 }, signal, deps.request);
    const before = statusData(await call("status"));
    if (before.checked_in === true) return { status: "already", summary: "TRAE 今日已签到，无需重复领取。" };
    if (before.enable === false) throw new ToolkitError("当前 TRAE 账号暂不支持签到，请在客户端查看活动资格。");
    if (before.checked_in !== false) throw new ToolkitError("无法确认 TRAE 签到状态，已停止领取，请更新适配器。");
    const claim = await call("claim");
    statusData(claim);
    // A successful transport/claim response alone is not proof of arrival.
    const after = statusData(await call("status"));
    if (after.checked_in !== true) throw new ToolkitError("TRAE 领取请求已提交，但尚未确认到账；请稍后查询，勿连续重试。");
    const credits = numeric(record(claim.data).credits ?? claim.credits) ?? numeric(before.credits);
    return { status: "success", summary: credits === undefined ? "TRAE 签到成功，已确认签到状态。" : `TRAE 签到成功，基础奖励 ${credits} 积分；额外奖励以客户端为准。`, ...(credits === undefined ? {} : { credits }) };
  } };
}
