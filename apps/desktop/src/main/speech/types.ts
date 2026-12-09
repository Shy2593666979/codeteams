export type SpeechEvent = { sessionId: string } & (
  | { type: "listening" | "stopped" }
  | { type: "result"; text: string }
  | { type: "error"; message: string; code?: number }
);

export interface SpeechApi {
  available(): Promise<boolean>;
  openVoiceTyping(): Promise<void>;
  start(sessionId: string, language: "zh-CN" | "en-US"): Promise<void>;
  stop(sessionId: string): Promise<void>;
  cancel(sessionId: string): Promise<void>;
  onEvent(listener: (event: SpeechEvent) => void): () => void;
}
