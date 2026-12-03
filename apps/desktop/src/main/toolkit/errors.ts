/** Only these deliberately authored messages may leave the execution boundary. */
export class ToolkitError extends Error {}

export function safeError(error: unknown): string {
  return error instanceof ToolkitError ? error.message : "执行失败，请检查网络与客户端登录状态后重试。";
}
