import { createHash, randomUUID } from "node:crypto";
import { redactSecrets } from "@codeteams/acp";
import { BUILTIN_AGENT_PRESETS, type CliHistoryMessage, type CliHistoryPreview } from "@codeteams/shared";
import type { CodeTeamsStorage } from "@codeteams/storage";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_MESSAGES = 5000;

function textContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.filter(p => p && (p.type === undefined || ["text", "input_text", "output_text"].includes(p.type)) && typeof p.text === "string")
    .map(p => p.text).join("\n");
}

/** Explicit exports only: no filesystem discovery, tool replay or hidden reasoning. */
export function parseCliHistory(agentId: string, content: string, format: "json" | "jsonl" | "text") {
  if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("History export exceeds 10 MB.");
  const messages: CliHistoryMessage[] = [];
  let ignoredRecords = 0;
  if (format === "text") {
    if (!content.trim()) throw new Error("History export is empty.");
    return { messages: [{ role: "user" as const, content: `[Imported transcript; quoted background only]\n${content}` }], ignoredRecords };
  }
  const raw = format === "jsonl" ? content.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim()).map((line, i) => {
    try { return JSON.parse(line); } catch { throw new Error(`Invalid JSON on history line ${i + 1}.`); }
  }) : JSON.parse(content.replace(/^\uFEFF/, ""));
  const records = Array.isArray(raw) ? raw : raw?.messages;
  if (!Array.isArray(records)) throw new Error("Expected a message array or an object with messages[].");
  // Codex rollout logs contain duplicate event_msg and response_item messages; use canonical response items.
  const codexCanonical = agentId === "codex" && records.some(r => r?.type === "response_item" && r.payload?.type === "message");
  for (const record of records) {
    let item = record;
    if (!record || typeof record !== "object") { ignoredRecords++; continue; }
    if (agentId === "codex") {
      if (record.type === "response_item") item = record.payload;
      else if (record.type === "event_msg" && !codexCanonical && ["user_message", "agent_message"].includes(record.payload?.type))
        item = { role: record.payload.type === "user_message" ? "user" : "assistant", content: record.payload.message };
      else if (record.type) { ignoredRecords++; continue; }
    }
    if (["claude-code", "qwen-code"].includes(agentId) && record.message) item = record.message;
    const role = item.role ?? (agentId === "gemini-cli" && item.type === "gemini" ? "assistant" : item.type);
    const content = textContent(item.content ?? item.parts);
    if (!["user", "assistant"].includes(role) || !content.trim()) { ignoredRecords++; continue; }
    messages.push({ role, content });
    if (messages.length > MAX_MESSAGES) throw new Error("History export exceeds 5000 messages; select a smaller session.");
  }
  if (!messages.length) throw new Error("No supported user or assistant text was found. Use a messages[] JSON export or a text transcript.");
  return { messages, ignoredRecords };
}

export function cliHistoryAdapters() {
  return BUILTIN_AGENT_PRESETS.map(agent => ({ agentId: agent.id, name: agent.name,
    exportFormats: ["json", "jsonl", "text"], nativeStatus: "requires_probe" as const }));
}

interface ImportTicket {
  projectId: string; agentId: string; sourceLabel: string; fingerprint: string; messages: CliHistoryMessage[];
  ignoredRecords: number; expires: number;
  native?: { sessionId: string; cwd: string; configDigest: string; runtimeVersion: string | null };
}

export class CliHistoryImporter {
  private readonly tickets = new Map<string, ImportTicket>();
  private readonly committedTickets = new Map<string, { mode: "background" | "native"; conversationId: string; expires: number }>();
  constructor(private readonly storage: CodeTeamsStorage) {}

  prepare(input: Omit<ImportTicket, "expires">, knownSecrets: string[] = []): CliHistoryPreview {
    for (const [token, ticket] of this.tickets) if (ticket.expires < Date.now()) this.tickets.delete(token);
    for (const [token, ticket] of this.committedTickets) if (ticket.expires < Date.now()) this.committedTickets.delete(token);
    if (this.tickets.size >= 8) throw new Error("Too many pending history previews; finish or close an earlier import.");
    if (!input.messages.length || input.messages.length > MAX_MESSAGES || Buffer.byteLength(JSON.stringify(input.messages)) > MAX_BYTES)
      throw new Error("History replay is empty or exceeds the import limit.");
    const token = randomUUID();
    const ticket: ImportTicket = { projectId: input.projectId, agentId: input.agentId, fingerprint: input.fingerprint,
      ignoredRecords: input.ignoredRecords, native: input.native, sourceLabel: redactSecrets(input.sourceLabel, knownSecrets).slice(0, 300),
      messages: input.messages.map(m => ({ ...m, content: redactSecrets(m.content, knownSecrets) })), expires: Date.now() + 10 * 60_000 };
    this.tickets.set(token, ticket);
    return { token, sourceLabel: ticket.sourceLabel, messageCount: ticket.messages.length,
      messages: ticket.messages.slice(0, 20).map(m => ({ ...m, content: m.content.slice(0, 2000) })),
      previewOmitted: Math.max(0, ticket.messages.length - 20), ignoredRecords: ticket.ignoredRecords, canRestoreNative: !!ticket.native };
  }

  discard(token: string): void { this.tickets.delete(token); this.committedTickets.delete(token); }

  commit(token: string, mode: "background" | "native"): string {
    const committed = this.committedTickets.get(token);
    if (committed?.mode === mode && committed.expires >= Date.now()) return committed.conversationId;
    const ticket = this.tickets.get(token);
    if (!ticket || ticket.expires < Date.now()) throw new Error("History preview expired; preview the source again.");
    if (mode === "native" && !ticket.native) throw new Error("This source does not have a validated native session.");
    const conversationId = this.storage.sqlite.transaction(() => {
      const existing = this.storage.sqlite.query<{conversation_id: string}, [string, string, string, string]>(
        "SELECT conversation_id FROM cli_history_imports WHERE project_id=? AND agent_id=? AND fingerprint=? AND mode=?"
      ).get(ticket.projectId, ticket.agentId, ticket.fingerprint, mode);
      if (existing) return existing.conversation_id;
      if (mode === "native" && this.storage.sqlite.query("SELECT 1 FROM agent_sessions WHERE agent_id=? AND provider_session_id=?").get(ticket.agentId, ticket.native!.sessionId))
        throw new Error("This native session is already attached to a CodeTeams conversation.");
      const id = randomUUID(), now = new Date().toISOString(), importId = randomUUID();
      this.storage.sqlite.query("INSERT INTO conversations(id,project_id,title,mode,agent_id,created_at,updated_at) VALUES (?,?,?,'single',?,?,?)")
        .run(id, ticket.projectId, ticket.sourceLabel.slice(0, 100), ticket.agentId, now, now);
      const localSessionId = mode === "native" ? randomUUID() : null;
      if (localSessionId) this.storage.sqlite.query(`INSERT INTO agent_sessions(id,conversation_id,agent_id,provider_session_id,cwd,runtime_version,can_load_session,state,generation,config_digest,recovery_mode,execution_kind,created_at,updated_at)
        VALUES (?,?,?,?,?,?,1,'closed',1,?,'native_restored','single',?,?)`)
        .run(localSessionId, id, ticket.agentId, ticket.native!.sessionId, ticket.native!.cwd, ticket.native!.runtimeVersion, ticket.native!.configDigest, now, now);
      for (const [index, message] of ticket.messages.entries()) {
        this.storage.sqlite.query("INSERT INTO messages(id,conversation_id,session_id,agent_id,role,seq,kind,content,metadata_json,created_at) VALUES (?,?,?,?,?,?,'text',?,?,?)")
          .run(randomUUID(), id, localSessionId, message.role === "assistant" ? ticket.agentId : null, message.role, index + 1, message.content,
            JSON.stringify({ cliImport: { importId, mode, sourceLabel: ticket.sourceLabel, fingerprint: ticket.fingerprint, sourceIndex: index },
              ...(localSessionId ? { nativeHistorySessionId: localSessionId } : {}) }), now);
      }
      this.storage.sqlite.query("INSERT INTO cli_history_imports(id,conversation_id,project_id,agent_id,fingerprint,mode,source_label,created_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(importId, id, ticket.projectId, ticket.agentId, ticket.fingerprint, mode, ticket.sourceLabel, now);
      return id;
    })();
    this.tickets.delete(token);
    this.committedTickets.set(token, { mode, conversationId, expires: ticket.expires });
    return conversationId;
  }
}

export function historyFingerprint(source: string): string { return createHash("sha256").update(source).digest("hex"); }
