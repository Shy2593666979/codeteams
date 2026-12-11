import React, { useEffect, useState } from "react";
import { RefreshCw, Settings2, X } from "lucide-react";
import { AgentLogo } from "../AgentLogo";
import { getBridge } from "../../lib/bridge";
import { useTr } from "../../lib/i18n";
import type { QuotaConfig, QuotaSnapshot } from "../../../main/toolkit/quota-assistant/types";
import "./quota-assistant.css";

interface QuotaCardProps {
  state: QuotaSnapshot | null;
  error: string;
  query: string;
  enabledFilter: string;
  en: boolean;
  selected: boolean;
  onConfigure(): void;
  onStateChange(next: QuotaSnapshot): void;
  onError(message: string): void;
  onVisibilityChange(visible: boolean): void;
}

export function QuotaAssistantCard({
  state,
  error,
  query,
  enabledFilter,
  en,
  selected,
  onConfigure,
  onStateChange,
  onError,
  onVisibilityChange,
}: QuotaCardProps) {
  const [saving, setSaving] = useState(false);

  const visible =
    (!query.trim() ||
      "codex codebeat 额度助手 五小时 恢复 提前开启 quota".includes(
        query.trim().toLowerCase()
      )) &&
    !(
      state &&
      ((enabledFilter === "enabled" && !state.config.enabled) ||
        (enabledFilter === "paused" && state.config.enabled))
    );

  useEffect(() => onVisibilityChange(visible), [visible, onVisibilityChange]);
  if (!visible) return null;

  const s = state;
  const observation = s?.observation;
  const remaining = observation ? Math.max(0, Math.min(100, 100 - observation.used)) : 0;
  const quotaTone = !observation
    ? "unknown"
    : remaining <= 10
      ? "low"
      : remaining <= 30
        ? "warning"
        : "healthy";
  const enabled = s?.config.enabled ?? false;

  const handleToggle = async () => {
    if (!s) return;
    setSaving(true);
    onError("");
    try {
      onStateChange(
        await getBridge().quotaAssistant.save({
          ...s.config,
          enabled: !s.config.enabled,
        })
      );
    } catch (e) {
      onError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = () => {
    onError("");
    void getBridge()
      .quotaAssistant.refresh()
      .then(onStateChange)
      .catch((e) => onError(String(e)));
  };

  const resetText = observation
    ? new Date(observation.resetsAt).toLocaleString(en ? "en-US" : "zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  const scheduleText =
    enabled && s
      ? `${s.config.weekdaysOnly ? (en ? "Weekdays" : "工作日") : en ? "Daily" : "每天"} ${s.config.time}`
      : en
        ? "Off"
        : "未开启";

  return (
    <article
      className="ct-toolkit-card ct-quota-card"
      data-testid="quota-assistant-card"
      data-selected={selected || undefined}
      data-enabled={enabled ? "true" : "false"}
    >
      <div className="ct-toolkit-card-top">
        <div className="ct-toolkit-card-id">
          <span className="ct-toolkit-avatar">
            <AgentLogo agentId="codex" name="Codex" size={28} />
          </span>
          <div className="min-w-0">
            <h2>{en ? "Codex quota assistant" : "Codex 额度助手"}</h2>
            <span className="ct-toolkit-card-sub">
              {en ? "5-hour window" : "五小时窗口额度"}
            </span>
          </div>
        </div>
        <button
          className="ct-toolkit-switch"
          type="button"
          role="switch"
          aria-label={en ? "Enable quota assistant" : "开启额度助手"}
          aria-checked={enabled}
          disabled={!s || s.busy || saving}
          onClick={() => void handleToggle()}
        >
          <span />
        </button>
      </div>

      <div className="ct-toolkit-card-focus">
        <div className="ct-toolkit-metric-row">
          <strong className="ct-toolkit-hero-value">
            {observation ? `${Math.round(remaining)}%` : "—"}
          </strong>
          {resetText && (
            <span className="ct-quota-reset-pill">
              {en ? `Resets ${resetText}` : `${resetText} 恢复`}
            </span>
          )}
        </div>
        <div className="ct-quota-meter" data-tone={quotaTone} aria-hidden="true">
          <span style={{ width: `${remaining}%` }} />
        </div>
        <p
          className="ct-toolkit-focus-meta"
          data-tone={error ? "error" : undefined}
          role={error ? "alert" : undefined}
          title={error || scheduleText}
        >
          {error ? (
            error
          ) : (
            <>
              <span
                className="ct-toolkit-next-dot"
                data-active={enabled ? "true" : undefined}
              />
              <span>
                {en ? "Auto-start: " : "提前开启："}
                {scheduleText}
              </span>
            </>
          )}
        </p>
      </div>

      <div className="ct-toolkit-card-footer">
        <button
          type="button"
          className="ct-toolkit-ghost-btn"
          disabled={!s || saving}
          onClick={onConfigure}
        >
          <Settings2 size={13.5} />
          <span>{en ? "Config" : "配置"}</span>
        </button>
        <button
          type="button"
          className="ct-toolkit-action-btn"
          disabled={!s || s.busy || saving}
          onClick={handleRefresh}
        >
          <RefreshCw size={12.5} className={s?.busy ? "animate-spin" : ""} />
          <span>{en ? "Refresh" : "刷新额度"}</span>
        </button>
      </div>
    </article>
  );
}

interface QuotaDrawerProps {
  state: QuotaSnapshot;
  en: boolean;
  error: string;
  onClose(): void;
  onSaved(next: QuotaSnapshot): void;
  onError(message: string): void;
}

export function QuotaSettingsDrawer({
  state,
  en,
  error,
  onClose,
  onSaved,
  onError,
}: QuotaDrawerProps) {
  const tr = useTr();
  const [draft, setDraft] = useState<QuotaConfig>(() => ({ ...state.config }));
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    onError("");
    try {
      const next = await getBridge().quotaAssistant.save({
        ...draft,
        enabled: state.config.enabled,
      });
      onSaved(next);
    } catch (err) {
      onError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside className="ct-toolkit-settings">
      <div className="ct-toolkit-settings-header">
        <div className="ct-toolkit-settings-id">
          <span className="ct-toolkit-avatar ct-toolkit-avatar-sm">
            <AgentLogo agentId="codex" name="Codex" size={18} />
          </span>
          <div className="min-w-0">
            <div className="ct-toolkit-settings-title">
              {en ? "Codex quota assistant" : "Codex 额度助手"}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label={tr("关闭额度配置", "Close quota settings")}
          className="ct-toolkit-detail-button"
        >
          <X size={15} />
        </button>
      </div>

      <form
        id="ct-quota-settings-form"
        className="ct-toolkit-settings-body"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="ct-drawer-section">
          <div className="ct-drawer-section-label">
            {en ? "Schedule & reminders" : "调度与提醒"}
          </div>
          <div className="ct-drawer-group">
            <label className="ct-drawer-row">
              <span>{en ? "Start time" : "提前开启时间"}</span>
              <input
                required
                type="time"
                aria-label={en ? "Start time" : "提前开启时间"}
                value={draft.time}
                onChange={(e) =>
                  setDraft((cur) => ({ ...cur, time: e.target.value }))
                }
                className="ct-drawer-time-input"
              />
            </label>

            <label className="ct-drawer-row">
              <div>
                <strong>{en ? "Weekdays only" : "仅工作日"}</strong>
                <small>{en ? "Monday to Friday" : "仅周一至周五触发"}</small>
              </div>
              <input
                type="checkbox"
                aria-label={en ? "Weekdays only" : "仅工作日"}
                checked={draft.weekdaysOnly}
                onChange={(e) =>
                  setDraft((cur) => ({ ...cur, weekdaysOnly: e.target.checked }))
                }
              />
            </label>

            <label className="ct-drawer-row">
              <div>
                <strong>{en ? "Recovery reminders" : "额度恢复消息"}</strong>
                <small>{en ? "Notify when window resets" : "五小时窗口重置后提醒"}</small>
              </div>
              <input
                type="checkbox"
                aria-label={en ? "Recovery reminders" : "额度恢复消息"}
                checked={draft.remind}
                onChange={(e) =>
                  setDraft((cur) => ({ ...cur, remind: e.target.checked }))
                }
              />
            </label>

            <label
              className="ct-drawer-row"
              data-disabled={!draft.remind || undefined}
            >
              <div>
                <strong>{en ? "Desktop notifications" : "桌面通知"}</strong>
                <small>{en ? "System banner alert" : "弹出系统通知横幅"}</small>
              </div>
              <input
                type="checkbox"
                aria-label={en ? "Desktop notifications" : "桌面通知"}
                checked={draft.desktop}
                disabled={!draft.remind}
                onChange={(e) =>
                  setDraft((cur) => ({ ...cur, desktop: e.target.checked }))
                }
              />
            </label>
          </div>
        </div>

        <div className="ct-drawer-section">
          <div className="ct-drawer-section-label">Codex CLI</div>
          <div className="ct-drawer-path-row">
            <input
              aria-label={tr("Codex CLI 路径", "Codex CLI path")}
              placeholder={en ? "Auto-detect" : "自动检测，必要时选择 codex.exe"}
              value={draft.executable}
              onChange={(e) =>
                setDraft((cur) => ({ ...cur, executable: e.target.value }))
              }
              className="ct-drawer-input font-mono"
            />
            <button
              type="button"
              onClick={() =>
                void getBridge()
                  .quotaAssistant.selectExecutable()
                  .then((path) => {
                    if (path) setDraft((cur) => ({ ...cur, executable: path }));
                  })
                  .catch((err) => onError(String(err)))
              }
              className="ct-btn-secondary ct-drawer-browse-btn"
            >
              {en ? "Browse" : "选择"}
            </button>
          </div>
        </div>

        <p className="ct-drawer-note">
          {en
            ? "Requires CodeTeams to stay running. Sends a small read-only request at the scheduled time when the window is confirmed idle. Consumes a small amount of quota; does not speed up resets. No late catch-up after 15 minutes."
            : "需保持 CodeTeams 运行。到点且确认窗口空闲后发送轻量只读请求，会消耗少量额度，不会加速恢复。错过时间超过 15 分钟不补跑。"}
        </p>

        {error && (
          <p className="ct-drawer-error" role="alert">
            {error}
          </p>
        )}
      </form>

      <div className="ct-toolkit-settings-footer">
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="ct-toolkit-ghost-btn"
        >
          {en ? "Cancel" : "取消"}
        </button>
        <button
          form="ct-quota-settings-form"
          type="submit"
          disabled={saving || state.busy}
          className="ct-btn-primary ct-drawer-primary-btn"
        >
          {saving ? (en ? "Saving…" : "保存中…") : en ? "Save" : "保存配置"}
        </button>
      </div>
    </aside>
  );
}
