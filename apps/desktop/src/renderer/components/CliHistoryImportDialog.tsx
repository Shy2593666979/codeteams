import React, { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CliHistoryAdapter, CliHistoryDiscovery, CliHistoryPreview, Conversation } from "@codeteams/shared";
import { rpc } from "../lib/bridge";
import { useTr } from "../lib/i18n";
import { Modal } from "./Modal";

export function CliHistoryImportDialog({ projectId, onClose, onImported }: {
  projectId: string; onClose: () => void; onImported: (conversation: Conversation) => void;
}) {
  const tr = useTr();
  const { data: adapters = [] } = useQuery<CliHistoryAdapter[]>({ queryKey: ["cli-history-adapters"], queryFn: () => rpc("cliHistory.adapters") });
  const [agentId, setAgentId] = useState("codex");
  const [source, setSource] = useState<"export" | "native">("export");
  const [discovery, setDiscovery] = useState<CliHistoryDiscovery | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [preview, setPreview] = useState<CliHistoryPreview | null>(null);
  const [mode, setMode] = useState<"background" | "native">("background");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const previewRef = useRef<CliHistoryPreview | null>(null);
  useEffect(() => () => { if (previewRef.current) void rpc("cliHistory.discard", { token: previewRef.current.token }).catch(() => {}); }, []);

  const clearPreview = () => {
    if (previewRef.current) void rpc("cliHistory.discard", { token: previewRef.current.token }).catch(() => {});
    previewRef.current = null; setPreview(null); setMode("background"); setError("");
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const showPreview = (value: CliHistoryPreview) => { previewRef.current = value; setPreview(value); };
  const discover = (next?: string) => void run(async () => {
    clearPreview();
    const result = await rpc<"cliHistory.discover", CliHistoryDiscovery>("cliHistory.discover", { projectId, agentId, cursor: next });
    setCursor(next); setDiscovery(result);
  });

  return <Modal open onOpenChange={open => { if (!open && !busy) onClose(); }} title={tr("导入 CLI 对话", "Import CLI conversation")}>
    <div className="ct-cli-import">
      <h2>{tr("导入 CLI 对话", "Import CLI conversation")}</h2>
      <p>{tr("选择已有会话或导出文件，预览后导入为新对话。", "Select an existing session or export, then preview and import into a new conversation.")}</p>
      <label>{tr("来源 Agent", "Source agent")}
        <select value={agentId} disabled={busy} onChange={e => { clearPreview(); setAgentId(e.target.value); setDiscovery(null); }}>
          {adapters.map(a => <option key={a.agentId} value={a.agentId}>{a.name}</option>)}
        </select>
      </label>
      <label>{tr("导入来源", "Import source")}
        <select value={source} disabled={busy} onChange={e => { clearPreview(); setSource(e.target.value as "export" | "native"); }}>
          <option value="export">{tr("导出文件", "Export file")}</option>
          <option value="native">{tr("本机 CLI 会话", "Local CLI session")}</option>
        </select>
      </label>
      {source === "export" ? <label>{tr("选择 JSON、JSONL 或文本文件（最多 10 MB）", "Choose JSON, JSONL or text (up to 10 MB)")}
        <input type="file" accept=".json,.jsonl,.txt,.md" disabled={busy} onChange={e => {
          const file = e.target.files?.[0]; e.target.value = "";
          if (!file) return;
          clearPreview();
          void run(async () => {
            if (file.size > 10 * 1024 * 1024) throw new Error(tr("文件超过 10 MB。", "File exceeds 10 MB."));
            const extension = file.name.split(".").at(-1)?.toLowerCase();
            showPreview(await rpc("cliHistory.previewExport", { projectId, agentId, sourceLabel: file.name, content: await file.text(), format: extension === "jsonl" ? "jsonl" : extension === "json" ? "json" : "text" }));
          });
        }} />
        <small>{tr('通用 JSON 格式：{"messages":[{"role":"user","content":"…"}]}。文本作为引用背景导入。', 'Generic JSON: {"messages":[{"role":"user","content":"…"}]}. Text is imported as quoted background.')}</small>
      </label> : <div>
        <button type="button" className="ct-btn-secondary" disabled={busy} onClick={() => discover()}>{tr("查找本项目会话", "Find sessions for this project")}</button>
        {discovery && <>
          <p>{discovery.canList && discovery.canLoad
            ? tr("当前适配器提供历史读取能力，请选择会话预览。", "The current adapter supports history replay. Select a session to preview.")
            : tr("当前适配器未提供完整历史读取能力，请使用导出文件。", "This adapter does not provide full history replay. Use an export file.")}</p>
          <div className="ct-cli-import-sessions">{discovery.sessions.map(s => <button type="button" key={s.sessionId} disabled={busy || !discovery.canLoad} onClick={() => {
            clearPreview(); void run(async () => showPreview(await rpc("cliHistory.previewNative", { projectId, agentId, sessionId: s.sessionId, cursor })));
          }}>{s.title || s.sessionId}</button>)}</div>
          {discovery.canList && !discovery.sessions.length && <p>{tr("这一页没有属于本项目的会话。", "No sessions for this project on this page.")}</p>}
          {discovery.nextCursor && <button type="button" className="ct-btn-secondary" disabled={busy} onClick={() => discover(discovery.nextCursor!)}>{tr("下一页", "Next page")}</button>}
        </>}
      </div>}
      {preview && <>
        <p>{preview.sourceLabel} · {tr(`${preview.messageCount} 条文字记录`, `${preview.messageCount} text records`)}</p>
        <div className="ct-cli-import-preview">{preview.messages.map((m, i) => <div key={i}><strong>{m.role === "user" ? tr("用户", "User") : adapters.find(a => a.agentId === agentId)?.name}</strong><pre>{m.content}</pre></div>)}</div>
        <small>{tr("仅预览前 20 条，每条最多 2000 字；确认后导入全部文字记录。工具与推理记录不导入。", "Preview shows up to 20 records and 2000 characters each. Import includes all text records, excluding tools and reasoning.")}</small>
        <label>{tr("导入方式", "Import mode")}
          <select value={mode} disabled={busy} onChange={e => setMode(e.target.value as "background" | "native")}>
            <option value="background">{tr("作为历史背景，新建执行会话", "Import background into a new execution session")}</option>
            {preview.canRestoreNative && <option value="native">{tr("恢复此 CLI 原生会话", "Restore this native CLI session")}</option>}
          </select>
        </label>
        <p>{mode === "native" ? tr("继续使用该 CLI 保存的上下文；下次打开仍会检查恢复能力。", "Continue with context stored by this CLI. Restore capability is checked again on open.") : tr("历史内容不代表当前授权，继续操作需要你发送新的要求。", "History does not grant current authorization. Send a new request to continue.")}</p>
      </>}
      {error && <p role="alert" className="ct-cli-import-error">{error}</p>}
      <footer>
        <button type="button" className="ct-btn-secondary" disabled={busy} onClick={onClose}>{tr("取消", "Cancel")}</button>
        <button type="button" className="ct-btn-primary" disabled={busy || !preview} onClick={() => void run(async () => {
          const conversation = await rpc<"cliHistory.commit", Conversation>("cliHistory.commit", { token: preview!.token, mode });
          onImported(conversation);
        })}>{busy ? tr("处理中…", "Working…") : tr("确认导入", "Import")}</button>
      </footer>
    </div>
  </Modal>;
}
