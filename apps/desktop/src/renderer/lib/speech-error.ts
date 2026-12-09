export function formatSpeechError(error: { message: string; code?: number }, chinese: boolean): string {
  const detail = error.message.trim() || (chinese ? "未返回具体原因" : "No error details returned");
  const code = typeof error.code === "number" && error.code !== 0
    ? " (0x" + (error.code >>> 0).toString(16).toUpperCase().padStart(8, "0") + ")" : "";
  return (chinese ? "语音识别失败：" : "Speech recognition failed: ") + detail + code;
}
