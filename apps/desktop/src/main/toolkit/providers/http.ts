import { ToolkitError } from "../errors";

export type JsonRecord = Record<string, unknown>;
export function record(value: unknown): JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}
export function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export async function postJson(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal, request: typeof fetch = fetch): Promise<JsonRecord> {
  let response: Response;
  try {
    response = await request(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  } catch { throw new ToolkitError("接口连接失败或超时，请检查网络后重试。"); }
  if (response.status === 401 || response.status === 403) throw new ToolkitError("登录态已失效或接口拒绝访问，请在客户端重新登录。");
  if (!response.ok) throw new ToolkitError(`签到接口返回 HTTP ${response.status}，请稍后重试。`);
  try {
    const text = await response.text();
    if (text.length > 1_000_000) throw new Error();
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as JsonRecord;
  } catch { throw new ToolkitError("签到接口返回了无法识别的数据，可能需要更新适配器。"); }
}
