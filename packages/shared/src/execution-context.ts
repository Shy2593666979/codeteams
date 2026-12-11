export type ContextDeliveryStatus = "prepared" | "sent" | "completed" | "uncertain";
export type ContextRecoveryMode = "new" | "continued" | "native_restored" | "rebuilt";
export interface ExecutionContextPacket {
  id: string;
  conversationId: string;
  participantId: string;
  executionSessionId: string;
  generation: number;
  recoveryMode: ContextRecoveryMode;
  deliveryKind: "bootstrap" | "delta" | "recovery" | "task";
  currentRequestRef: string;
  sourceRefs: string[];
  omittedRefs: string[];
  workingStateVersion?: number;
  sections: Array<{ kind: "history" | "workspace" | "request" | "working_state"; content: string; sourceRefs: string[] }>;
  attachmentRefs: Array<{ name: string; mimeType: string; kind: string; contentHash: string }>;
  estimatedTokens: number;
  budgetIsEstimate: true;
  contentHash: string;
  createdAt: string;
}
export interface ContextDeliveryView {
  packet: ExecutionContextPacket;
  status: ContextDeliveryStatus;
  agentId: string;
  updatedAt: string;
}
