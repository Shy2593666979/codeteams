export interface CliHistoryMessage { role: "user" | "assistant"; content: string }
export interface CliHistoryAdapter {
  agentId: string; name: string; exportFormats: string[];
  nativeStatus: "requires_probe";
}
export interface CliHistorySession { sessionId: string; cwd: string; title?: string | null; updatedAt?: string | null }
export interface CliHistoryDiscovery {
  agentId: string; runtimeVersion: string | null; canList: boolean; canLoad: boolean;
  sessions: CliHistorySession[]; nextCursor?: string | null;
}
export interface CliHistoryPreview {
  token: string; sourceLabel: string; messageCount: number; messages: CliHistoryMessage[];
  previewOmitted: number; ignoredRecords: number; canRestoreNative: boolean;
}
