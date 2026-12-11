import { z } from "zod";

export const WorkingItemKindSchema = z.enum(["goal", "constraint", "decision", "todo", "blocker"]);
export const WorkingStateChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), kind: WorkingItemKindSchema, content: z.string().trim().min(1).max(4000) }),
  z.object({ action: z.literal("revise"), itemId: z.string().min(1), content: z.string().trim().min(1).max(4000) }),
  z.object({ action: z.literal("accept"), itemId: z.string().min(1) }),
  z.object({ action: z.literal("retract"), itemId: z.string().min(1) }),
  z.object({ action: z.literal("progress"), itemId: z.string().min(1), progress: z.enum(["open", "in_progress", "reported_done", "done"]) }),
]);
export type WorkingStateChange = z.infer<typeof WorkingStateChangeSchema>;
export interface WorkingItem {
  id: string;
  kind: z.infer<typeof WorkingItemKindSchema>;
  content: string;
  status: "proposed" | "accepted" | "superseded" | "retracted";
  progress: "open" | "in_progress" | "reported_done" | "done";
  completionBasis: "user_confirmation" | null;
  sourceRefs: string[];
  acceptedBy: string | null;
  updatedAt: string;
}
export interface ConversationWorkingState {
  conversationId: string;
  version: number;
  items: WorkingItem[];
  updatedAt: string | null;
}
