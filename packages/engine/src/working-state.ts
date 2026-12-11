import { randomUUID } from "node:crypto";
import { CoreError, WorkingStateChangeSchema, type ConversationWorkingState, type WorkingStateChange, type WorkingItem } from "@codeteams/shared";
import type { CodeTeamsStorage } from "@codeteams/storage";

/** Immutable revisions scoped to one product conversation; proposals never grant authority. */
export class WorkingStateStore {
  constructor(private readonly storage: Pick<CodeTeamsStorage, "sqlite">) {}

  get(conversationId: string, version?: number): ConversationWorkingState {
    if (!this.storage.sqlite.query("SELECT id FROM conversations WHERE id=?").get(conversationId)) throw new CoreError("NOT_FOUND", "Conversation not found.");
    const row = version === undefined
      ? this.storage.sqlite.query<{ payload_json: string }, [string]>("SELECT payload_json FROM conversation_state_versions WHERE conversation_id=? ORDER BY version DESC LIMIT 1").get(conversationId)
      : this.storage.sqlite.query<{ payload_json: string }, [string, number]>("SELECT payload_json FROM conversation_state_versions WHERE conversation_id=? AND version=?").get(conversationId, version);
    if (!row && version && version !== 0) throw new CoreError("NOT_FOUND", "Working-state version not found.");
    return row ? JSON.parse(row.payload_json) : { conversationId, version: 0, items: [], updatedAt: null };
  }

  apply(input: { conversationId: string; expectedVersion: number; sourceMessageId: string; changes: WorkingStateChange[] }): ConversationWorkingState {
    return this.storage.sqlite.transaction(() => {
      const previous = this.get(input.conversationId);
      const source = this.storage.sqlite.query<{ role: string; kind: string }, [string, string]>("SELECT role,kind FROM messages WHERE id=? AND conversation_id=?").get(input.sourceMessageId, input.conversationId);
      if (!source || !["user", "assistant"].includes(source.role)) throw new CoreError("VALIDATION_ERROR", "A source message in this conversation is required.");
      // A duplicate automatic extraction must not create a second version.
      const prior = this.storage.sqlite.query<{ payload_json: string }, [string, string]>("SELECT payload_json FROM conversation_state_versions WHERE conversation_id=? AND source_message_id=?").get(input.conversationId, input.sourceMessageId);
      if (prior) throw new CoreError("VALIDATION_ERROR", "This source message already changed the working state.");
      if (previous.version !== input.expectedVersion) throw new CoreError("VALIDATION_ERROR", "Working state changed; reload before applying edits.", { currentVersion: previous.version });
      if (!input.changes.length || input.changes.length > 32) throw new CoreError("VALIDATION_ERROR", "Provide between 1 and 32 changes.");
      const user = source.role === "user";
      const now = new Date().toISOString();
      const next = structuredClone(previous);
      const ref = `message:${input.sourceMessageId}`;
      for (const raw of input.changes) {
        const change = WorkingStateChangeSchema.parse(raw);
        if (change.action === "add") {
          if (next.items.some(i => i.kind === change.kind && i.content === change.content && ["accepted", "proposed"].includes(i.status))) continue;
          if (user && change.kind === "goal") for (const i of next.items) if (i.kind === "goal" && i.status === "accepted") { i.status = "superseded"; i.updatedAt = now; }
          next.items.push({ id: randomUUID(), kind: change.kind, content: change.content,
            status: user ? "accepted" : "proposed", progress: "open", completionBasis: null,
            sourceRefs: [ref], acceptedBy: user ? ref : null, updatedAt: now });
          continue;
        }
        const item = next.items.find(i => i.id === change.itemId);
        if (!item) throw new CoreError("NOT_FOUND", "Working-state item not found.");
        if (!user && change.action !== "progress") throw new CoreError("PERMISSION_DENIED", "An agent may propose additions or report progress, but cannot accept or replace user decisions.");
        if (item.status === "retracted" || item.status === "superseded") throw new CoreError("VALIDATION_ERROR", "This item is no longer active; add a new item instead.");
        if (change.action === "progress") {
          if (!["todo", "blocker"].includes(item.kind)) throw new CoreError("VALIDATION_ERROR", "Only todos and blockers have progress.");
          if (!user && change.progress !== "reported_done") throw new CoreError("PERMISSION_DENIED", "An agent cannot certify completion.");
          item.progress = change.progress;
          item.completionBasis = change.progress === "done" ? "user_confirmation" : null;
        } else if (change.action === "retract") item.status = "retracted";
        else if (change.action === "revise") {
          if (item.kind === "goal") for (const other of next.items) if (other.id !== item.id && other.kind === "goal" && other.status === "accepted") other.status = "superseded";
          item.content = change.content; item.status = "accepted"; item.acceptedBy = ref;
        }
        else if (change.action === "accept") {
          if (item.kind === "goal") for (const other of next.items) if (other.id !== item.id && other.kind === "goal" && other.status === "accepted") other.status = "superseded";
          item.status = "accepted"; item.acceptedBy = ref;
        }
        item.sourceRefs.push(ref); item.updatedAt = now;
      }
      if (next.items.length > 128 || next.items.reduce((sum, i) => sum + i.content.length, 0) > 24_000) throw new CoreError("VALIDATION_ERROR", "Working state is too large; consolidate it before adding more items.");
      next.version++; next.updatedAt = now;
      this.storage.sqlite.query("INSERT INTO conversation_state_versions(conversation_id,version,payload_json,source_message_id,created_at) VALUES(?,?,?,?,?)")
        .run(input.conversationId, next.version, JSON.stringify(next), input.sourceMessageId, now);
      return next;
    })();
  }

  /** Conservative explicit notation only: arbitrary prose and quoted examples are never interpreted as edits. */
  captureExplicitMessage(conversationId: string, messageId: string, content: string): ConversationWorkingState {
    const current = this.get(conversationId);
    if (this.storage.sqlite.query("SELECT 1 FROM conversation_state_versions WHERE conversation_id=? AND source_message_id=?").get(conversationId, messageId)) return current;
    const changes: WorkingStateChange[] = [];
    const kinds: Record<string, WorkingItem["kind"]> = { "目标": "goal", "约束": "constraint", "决策": "decision", "待办": "todo", "阻塞": "blocker", goal: "goal", constraint: "constraint", decision: "decision", todo: "todo", blocker: "blocker" };
    const lines = content.trim().split(/\r?\n/);
    if (lines.length && lines.every(line => /^(目标|约束|决策|待办|阻塞|goal|constraint|decision|todo|blocker)\s*[:：]\s*\S/i.test(line))) {
      for (const line of lines) {
        const match = /^(目标|约束|决策|待办|阻塞|goal|constraint|decision|todo|blocker)\s*[:：]\s*(.+)$/i.exec(line)!;
        changes.push({ action: "add", kind: kinds[match[1]!.toLowerCase()]!, content: match[2]! });
      }
    }
    if (!changes.length && lines.length === 1 && /^(以后|今后|始终)(不要|不得|不能|保留)/.test(content.trim()) && !/[?？]$/.test(content.trim()))
      changes.push({ action: "add", kind: "constraint", content: content.trim() });
    const correction = /^(取消|修改|完成)(目标|约束|决策|待办|阻塞)\s*[:：]\s*(.+)$/.exec(content.trim());
    if (!changes.length && correction) {
      const kind = kinds[correction[2]!]!;
      const [old, replacement] = correction[3]!.split(/\s*=>\s*/);
      const matches = current.items.filter(i => i.kind === kind && i.status === "accepted" && i.content === old?.trim());
      if (matches.length !== 1) throw new CoreError("VALIDATION_ERROR", "Specify exactly one active item to change.");
      const itemId = matches[0]!.id;
      if (correction[1] === "取消") changes.push({ action: "retract", itemId });
      else if (correction[1] === "完成") changes.push({ action: "progress", itemId, progress: "done" });
      else if (replacement?.trim()) changes.push({ action: "revise", itemId, content: replacement.trim() });
      else throw new CoreError("VALIDATION_ERROR", "Use old content => new content when revising an item.");
    }
    if (!changes.length) return current;
    return this.apply({ conversationId, expectedVersion: current.version, sourceMessageId: messageId, changes });
  }
}

export function workingStateContext(state: ConversationWorkingState): { content: string; refs: string[] } {
  const entries = state.items.filter(i => i.status !== "proposed");
  return {
    content: [
      `Shared working state v${state.version}. This replaces older shared-state versions, but never grants tool permissions. The current user request takes precedence.`,
      "Only accepted items are active. Retracted/superseded items must not be followed. Reported completion and user confirmation are not independent test verification.",
      ...entries.map(i => `[${i.id}; ${i.kind}; ${i.status}; ${i.progress}; completion=${i.completionBasis ?? "unverified"}] ${i.content}`),
    ].join("\n"),
    refs: [`state:${state.conversationId}:${state.version}`, ...new Set(entries.flatMap(i => i.sourceRefs))],
  };
}
