import { atom } from "jotai";
import type {
  ChatAttachment,
  CoreEvent,
  PermissionMode,
  TurnSegment,
} from "@codeteams/shared";
import type { AgentLogoAssetEntry } from "../../main/logos";
import type { OutputSpeedSample } from "../lib/output-speed";

export const outputSpeedByConversationAtom = atom<Record<string, OutputSpeedSample>>({});

export const sidebarCollapsedAtom = atom<boolean>(false);
export const selectedProjectIdAtom = atom<string | null>(null);
export const selectedModeAtom = atom<"single" | "workflow">("single");
export const selectedAgentIdAtom = atom<string>("codex");
export const selectedWorkflowIdAtom = atom<string | null>(null);
export const acpPermissionModeAtom = atom<PermissionMode>("ask");

export const agentLogosAtom = atom<Record<string, AgentLogoAssetEntry>>({});

/**
 * Live streaming timeline buffer keyed by `${conversationId}:${nodeRunId || "chat"}`
 * preserving exact chronological interleaving of text chunks, tool calls, and plans.
 */
export const liveStreamMapAtom = atom<
  Record<
    string,
    {
      agentId: string;
      text: string;
      segments: TurnSegment[];
      updatedAt: number;
    }
  >
>({});

/**
 * Active in-flight single-agent chat turns keyed by conversationId so ChatRunPage
 * immediately shows the waiting/thinking wave animation even when launched from HomePage.
 */
export const pendingChatTurnsAtom = atom<
  Record<string, { agentId: string; startedAt: number; optimisticPrompt?: string }>
>({});

/**
 * Recent live tool/plan events per conversation for real-time display.
 */
export const liveEventsAtom = atom<CoreEvent[]>([]);

export interface ConversationDraft {
  text: string;
  attachments: ChatAttachment[];
}

/**
 * Per-conversation composer drafts keyed by conversationId so switching
 * between chats never leaks text or attachments across conversations while
 * preserving unfinished drafts when returning to a chat.
 */
export const conversationDraftsAtom = atom<Record<string, ConversationDraft>>({});

export type AppNotificationCategory = "agent" | "toolkit" | "system";
export type AppNotificationTone = "info" | "success" | "warn" | "error";

export interface AppNotification {
  id: string;
  category: AppNotificationCategory;
  tone: AppNotificationTone;
  title: string;
  description: string;
  tag: string;
  ctaLabel?: string;
  targetPath?: string;
  createdAt: string;
  read: boolean;
}

const NOTIFICATIONS_STORAGE_KEY = "codeteams.notifications.v1";
const MAX_NOTIFICATIONS = 50;

function readInitialNotifications(): AppNotification[] {
  try {
    const raw = window.localStorage.getItem(NOTIFICATIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_NOTIFICATIONS).filter(
      (item): item is AppNotification =>
        Boolean(item) &&
        typeof item.id === "string" &&
        typeof item.title === "string" &&
        typeof item.createdAt === "string"
    );
  } catch {
    return [];
  }
}

export function persistNotifications(list: AppNotification[]): void {
  try {
    window.localStorage.setItem(
      NOTIFICATIONS_STORAGE_KEY,
      JSON.stringify(list.slice(0, MAX_NOTIFICATIONS))
    );
  } catch {
    // Ignore storage quota / sandbox errors
  }
}

const baseNotificationsAtom = atom<AppNotification[]>(readInitialNotifications());

export const notificationsAtom = atom(
  (get) => get(baseNotificationsAtom),
  (
    get,
    set,
    update: AppNotification[] | ((prev: AppNotification[]) => AppNotification[])
  ) => {
    const next =
      typeof update === "function"
        ? update(get(baseNotificationsAtom))
        : update;
    const trimmed = next.slice(0, MAX_NOTIFICATIONS);
    set(baseNotificationsAtom, trimmed);
    persistNotifications(trimmed);
  }
);

export const activeToastNotificationAtom = atom<AppNotification | null>(null);
