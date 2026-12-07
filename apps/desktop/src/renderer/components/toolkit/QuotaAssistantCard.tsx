import React, { useEffect, useState } from "react";
import { Clock3, RefreshCw, Settings2, X } from "lucide-react";
import { AgentLogo } from "../AgentLogo";
import { getBridge } from "../../lib/bridge";
import { tr as trStatic, useTr } from "../../lib/i18n";
import type { QuotaConfig, QuotaSnapshot } from "../../../main/toolkit/quota-assistant/types";
import "./quota-assistant.css";

export function QuotaAssistantCard({ query, enabledFilter, en, onVisibilityChange }: { query: string; enabledFilter: string; en: boolean; onVisibilityChange(visible: boolean): void }) {
  const tr = useTr();
  const [state, setState] = useState<QuotaSnapshot | null>(null);
  const [draft, setDraft] = useState<QuotaConfig | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true, received = false;
    const off = getBridge().quotaAssistant.onChanged(s => { received = true; if (live) setState(s); });
    void getBridge().quotaAssistant.get().then(s => { if (live && !received) setState(s); }).catch(() => { if (live) setError(trStatic("额度助手连接失败", "Failed to connect to quota assistant")); });
    return () => { live = false; off(); };
  }, []);
  const save = async (config: QuotaConfig, close = false) => {
    setSaving(true); setError("");
    try { setState(await getBridge().quotaAssistant.save(config)); if (close) setDraft(null); }
    catch (e) { setError(String(e)); }
    finally { setSaving(false); }
  };
  const visible = (!query.trim() || "codex codebeat 额度助手 五小时 恢复 提前开启 quota".includes(query.trim().toLowerCase())) && !(state && (enabledFilter === "enabled" && !state.config.enabled || enabledFilter === "paused" && state.config.enabled));
  useEffect(() => onVisibilityChange(visible), [visible, onVisibilityChange]);
  if (!visible) return null;
  const s = state;
  const observation = s?.observation;
  const remaining = observation ? Math.max(0, Math.min(100, 100 - observation.used)) : 0;
  const quotaTone = !observation ? "unknown" : remaining <= 10 ? "low" : remaining <= 30 ? "warning" : "healthy";
  return <article className="ct-toolkit-card ct-quota-card" data-testid="quota-assistant-card">
    <div className="ct-toolkit-card-heading">
      <div className="ct-toolkit-avatar"><AgentLogo agentId="codex" name="Codex" size={32} /></div>
      <div className="min-w-0 flex-1"><h2>{en ? "Codex quota assistant" : "Codex 额度助手"}</h2><p>{en ? "Start a window · Recovery reminders" : "提前开启窗口 · 额度恢复提醒"}</p></div>
      <button className="ct-toolkit-switch" type="button" role="switch" aria-label={en ? "Enable quota assistant" : "开启额度助手"} aria-checked={s?.config.enabled ?? false} disabled={!s || s.busy || saving} onClick={() => s && void save({ ...s.config, enabled: !s.config.enabled })}><span /></button>
    </div>
    <div className="ct-toolkit-card-body">
      <div className="ct-quota-remaining"><span>{en ? "Five-hour quota remaining" : "五小时额度剩余"}</span><strong>{observation ? `${Math.round(remaining)}%` : "—"}</strong></div>
      <div className="ct-quota-meter" data-tone={quotaTone} aria-hidden="true"><span style={{ width: `${remaining}%` }} /></div>
      <dl className="ct-quota-facts"><div><dt>{en ? "Estimated reset" : "预计恢复"}</dt><dd>{observation ? new Date(observation.resetsAt).toLocaleString(en ? "en-US" : "zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}</dd></div><div><dt>{en ? "Scheduled start" : "提前开启"}</dt><dd>{s?.config.enabled ? `${s.config.weekdaysOnly ? (en ? "Weekdays" : "工作日") : (en ? "Daily" : "每天")} ${s.config.time}` : (en ? "Off" : "未开启")}</dd></div></dl>
      {error && <p className="ct-toolkit-run-hint" role="alert">{error}</p>}
    </div>
    <div className="ct-toolkit-card-actions"><button type="button" className="ct-btn-secondary ct-toolkit-button" disabled={!s || saving} onClick={() => s && setDraft({ ...s.config })}><Settings2 size={14} />{en ? "Config" : "配置"}</button><button type="button" className="ct-btn-secondary ct-toolkit-button" disabled={!s || s.busy || saving} onClick={() => { setError(""); void getBridge().quotaAssistant.refresh().then(setState).catch(e => setError(String(e))); }}><RefreshCw size={14} className={s?.busy ? "animate-spin" : ""} />{en ? "Refresh" : "刷新额度"}</button></div>
    {draft && <form className="ct-quota-config" onSubmit={e => { e.preventDefault(); void save(draft, true); }}>
      <header><strong>{en ? "Quota settings" : "额度助手配置"}</strong><button type="button" aria-label={tr("关闭额度配置", "Close quota settings")} disabled={saving} onClick={() => setDraft(null)}><X size={15} /></button></header>
      <label><span><Clock3 size={14} />{en ? "Start time" : "提前开启时间"}</span><input required type="time" value={draft.time} onChange={e => setDraft({ ...draft, time: e.target.value })} /></label>
      <label><span>{en ? "Weekdays only" : "仅工作日"}</span><input type="checkbox" checked={draft.weekdaysOnly} onChange={e => setDraft({ ...draft, weekdaysOnly: e.target.checked })} /></label>
      <label><span>{en ? "Recovery reminders" : "额度恢复消息"}</span><input type="checkbox" checked={draft.remind} onChange={e => setDraft({ ...draft, remind: e.target.checked })} /></label>
      <label><span>{en ? "Desktop notifications" : "桌面通知"}</span><input type="checkbox" checked={draft.desktop} disabled={!draft.remind} onChange={e => setDraft({ ...draft, desktop: e.target.checked })} /></label>
      <label className="ct-quota-path"><span>Codex CLI</span><input aria-label={tr("Codex CLI 路径", "Codex CLI path")} placeholder={en ? "Auto-detect" : "自动检测，必要时选择 codex.exe"} value={draft.executable} onChange={e => setDraft({ ...draft, executable: e.target.value })} /><button type="button" onClick={() => void getBridge().quotaAssistant.selectExecutable().then(path => { if (path) setDraft(current => current && { ...current, executable: path }); }).catch(e => setError(String(e)))}>{en ? "Browse" : "选择"}</button></label>
      <p>{en ? "Requires CodeTeams to stay running. Sends a small read-only request at the scheduled time when the window is confirmed idle. Consumes a small amount of quota; does not speed up resets. No late catch-up after 15 minutes." : "需保持 CodeTeams 运行。到点且确认窗口空闲后发送轻量只读请求，会消耗少量额度，不会加速恢复。错过时间超过 15 分钟不补跑。"}</p>
      {error && <p role="alert">{error}</p>}
      <button className="ct-btn-primary ct-toolkit-button" disabled={saving || s?.busy} type="submit">{saving ? (en ? "Saving…" : "保存中…") : (en ? "Save" : "保存配置")}</button>
    </form>}
  </article>;
}
