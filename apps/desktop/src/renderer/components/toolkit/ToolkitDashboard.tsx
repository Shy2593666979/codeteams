import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, ChevronDown, Clock3, FileText, Info, LoaderCircle, Play, Plus, Search, Settings2, X } from "lucide-react";
import { AgentLogo } from "../AgentLogo";
import { QuotaAssistantCard } from "./QuotaAssistantCard";
import { Modal } from "../Modal";
import { useTr } from "../../lib/i18n";
import type { ToolkitRun, ToolkitSnapshot, ToolkitTask } from "../../../main/toolkit/types";
import type { QuotaSnapshot } from "../../../main/toolkit/quota-assistant/types";

interface Props {
  snapshot: ToolkitSnapshot;
  loaded: boolean;
  en: boolean;
  selectedId: string | null;
  quotaState: QuotaSnapshot | null;
  quotaError: string;
  quotaSelected: boolean;
  notice: string | null;
  onDismissNotice(): void;
  onCreate(): void;
  onConfigure(id: string): void;
  onConfigureQuota(): void;
  onQuotaStateChange(next: QuotaSnapshot): void;
  onQuotaError(message: string): void;
  onRun(task: ToolkitTask): void;
  onToggle(id: string): void;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const clock = (date: Date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
const logoId = (task: ToolkitTask) => task.providerId === "workbuddy" ? "codebuddy-code" : "trae-cli";

function timeLabel(value: string, now: Date, en: boolean): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1);
  const day = sameDay(date, now) ? (en ? "Today" : "今天") : sameDay(date, tomorrow) ? (en ? "Tomorrow" : "明天") : date.toLocaleDateString(en ? "en-US" : "zh-CN", { month: "numeric", day: "numeric" });
  return `${day} ${clock(date)}`;
}

function nextExecution(task: ToolkitTask, runs: ToolkitRun[], now: Date, en: boolean): string {
  if (!task.enabled) return en ? "Paused" : "已暂停";
  if (task.triggerMode === "manual") return en ? "Manual only" : "仅手动触发";
  if (task.triggerMode === "on_startup") return en ? "Next app launch" : "下次启动时";
  const next = new Date(now);
  const [hours, minutes] = task.scheduleTime.split(":").map(Number);
  next.setHours(hours!, minutes!, 0, 0);
  const today = runs.filter(run => run.taskId === task.id && sameDay(new Date(run.startedAt), now));
  const completed = today.some(run => ["success", "already", "skipped", "interrupted"].includes(run.status));
  if (completed || today.filter(run => run.source !== "manual").length >= 3) next.setDate(next.getDate() + 1);
  else if (today[0]) next.setTime(Math.max(next.getTime(), Date.parse(today[0].startedAt) + 15 * 60_000));
  return next.getTime() <= now.getTime() ? (en ? "Awaiting scheduler" : "等待调度") : timeLabel(next.toISOString(), now, en);
}

function runLabel(run: ToolkitRun | undefined, now: Date, en: boolean): string {
  if (!run) return en ? "Not run yet" : "尚未执行";
  if (run.status === "running") return en ? "Running" : "正在执行";
  if (run.status === "success" || run.status === "already") return sameDay(new Date(run.startedAt), now) ? (en ? "Claimed today" : "今日已领取") : (en ? "Succeeded" : "上次成功");
  return ({ failed: en ? "Failed" : "执行失败", skipped: en ? "Skipped" : "本次已跳过", interrupted: en ? "Interrupted" : "已中断" })[run.status];
}

function duration(run: ToolkitRun, en: boolean): string {
  if (run.status === "running") return en ? "Running" : "进行中";
  if (!run.finishedAt) return "—";
  const seconds = (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? `${seconds.toFixed(1)}s` : "—";
}

export function ToolkitDashboard({
  snapshot,
  loaded,
  en,
  selectedId,
  quotaState,
  quotaError,
  quotaSelected,
  notice,
  onDismissNotice,
  onCreate,
  onConfigure,
  onConfigureQuota,
  onQuotaStateChange,
  onQuotaError,
  onRun,
  onToggle,
}: Props) {
  const tr = useTr();
  const [query, setQuery] = useState("");
  const [quotaVisible, setQuotaVisible] = useState(true);
  const [enabledFilter, setEnabledFilter] = useState("all");
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const filtered = useMemo(
    () =>
      snapshot.tasks.filter((task) => {
        if (
          (enabledFilter === "enabled" && !task.enabled) ||
          (enabledFilter === "paused" && task.enabled)
        ) {
          return false;
        }
        return `${task.name} ${task.description}`
          .toLowerCase()
          .includes(query.trim().toLowerCase());
      }),
    [snapshot.tasks, query, enabledFilter]
  );

  const runs = snapshot.runs.slice(0, showAllRuns ? 100 : 5);
  const detail = snapshot.runs.find((run) => run.id === detailId);
  const taskForRun = (run: ToolkitRun) =>
    snapshot.tasks.find((task) => task.id === run.taskId);

  return (
    <div className="ct-toolkit-content">
      <div className="ct-toolkit-inner">
        <header className="ct-toolkit-header">
          <div className="min-w-0">
            <h1>{en ? "Toolkit" : "工具箱"}</h1>
            <p>{en ? "Local automations & quota reminders" : "本地自动签到与额度提醒"}</p>
          </div>
          <div className="ct-toolkit-toolbar">
            <label className="ct-toolkit-search-mini">
              <Search size={13.5} aria-hidden="true" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={en ? "Search…" : "搜索…"}
                aria-label={en ? "Search tools" : "搜索工具或任务"}
              />
            </label>
            <label className="ct-toolkit-filter-mini">
              <select
                aria-label={en ? "Filter task status" : "筛选任务状态"}
                value={enabledFilter}
                onChange={(e) => setEnabledFilter(e.target.value)}
              >
                <option value="all">{en ? "All" : "全部"}</option>
                <option value="enabled">{en ? "Enabled" : "已开启"}</option>
                <option value="paused">{en ? "Paused" : "已暂停"}</option>
              </select>
              <ChevronDown size={13} className="ct-toolkit-filter-caret" aria-hidden="true" />
            </label>
            <button
              type="button"
              className="ct-btn-primary ct-toolkit-add-btn"
              onClick={onCreate}
            >
              <Plus size={14} strokeWidth={2.2} />
              <span>{en ? "Add tool" : "添加工具"}</span>
            </button>
          </div>
        </header>

        {notice && (
          <div role="status" className="ct-toolkit-notice">
            <Info size={15} />
            <span>{notice}</span>
            <button
              type="button"
              aria-label={en ? "Dismiss notice" : "关闭提示"}
              onClick={onDismissNotice}
            >
              <X size={14} />
            </button>
          </div>
        )}

        {!loaded ? (
          <p role="status" className="ct-toolkit-empty">
            {en ? "Loading tools…" : "正在加载工具…"}
          </p>
        ) : (
          <section className="ct-toolkit-grid" aria-label={en ? "Tools" : "工具列表"}>
            {filtered.map((task) => {
              const last = snapshot.runs.find((run) => run.taskId === task.id);
              const running = snapshot.runningTaskIds.includes(task.id);
              const tone =
                last?.status === "running"
                  ? "running"
                  : last?.status === "success" || last?.status === "already"
                    ? "success"
                    : last?.status === "failed" || last?.status === "interrupted"
                      ? "error"
                      : "neutral";
              const heroMetric =
                task.triggerMode === "daily"
                  ? task.scheduleTime
                  : task.triggerMode === "on_startup"
                    ? en
                      ? "Startup"
                      : "启动时"
                    : en
                      ? "Manual"
                      : "手动";
              const heroCaption =
                task.triggerMode === "daily"
                  ? en
                    ? "Daily schedule"
                    : "每日定时"
                  : task.triggerMode === "on_startup"
                    ? en
                      ? "Runs on app launch"
                      : "应用启动时执行"
                    : en
                      ? "On-demand only"
                      : "按需手动触发";
              const nextText = running
                ? en
                  ? "Running now"
                  : "正在执行"
                : nextExecution(task, snapshot.runs, now, en);
              const isActiveSchedule =
                task.enabled && task.triggerMode !== "manual" && !running;
              const isErrorState =
                last && (last.status === "failed" || last.status === "interrupted");

              return (
                <article
                  key={task.id}
                  className="ct-toolkit-card"
                  data-selected={selectedId === task.id || undefined}
                  data-enabled={task.enabled ? "true" : "false"}
                >
                  <div className="ct-toolkit-card-top">
                    <div className="ct-toolkit-card-id">
                      <span className="ct-toolkit-avatar">
                        <AgentLogo agentId={logoId(task)} name={task.name} size={28} />
                      </span>
                      <div className="min-w-0">
                        <h2 title={task.name}>{task.name}</h2>
                        <span className="ct-toolkit-card-sub">{heroCaption}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ct-toolkit-switch"
                      role="switch"
                      aria-checked={task.enabled}
                      aria-label={`${task.enabled ? (en ? "Disable" : "关闭") : en ? "Enable" : "开启"} ${task.name}`}
                      disabled={running}
                      onClick={() => onToggle(task.id)}
                    >
                      <span />
                    </button>
                  </div>

                  <div className="ct-toolkit-card-focus">
                    <div className="ct-toolkit-metric-row">
                      <strong className="ct-toolkit-hero-value">{heroMetric}</strong>
                      <span className="ct-toolkit-status-chip" data-tone={tone}>
                        <i />
                        {runLabel(last, now, en)}
                      </span>
                    </div>
                    <p
                      className="ct-toolkit-focus-meta"
                      data-tone={isErrorState ? "error" : undefined}
                      title={last?.summary || nextText}
                    >
                      {isErrorState ? (
                        last.summary
                      ) : (
                        <>
                          <span
                            className="ct-toolkit-next-dot"
                            data-active={isActiveSchedule ? "true" : undefined}
                          />
                          <span>
                            {en ? "Next: " : "下次："}
                            {nextText}
                          </span>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="ct-toolkit-card-footer">
                    <button
                      type="button"
                      className="ct-toolkit-ghost-btn"
                      onClick={() => onConfigure(task.id)}
                    >
                      <Settings2 size={13.5} />
                      <span>{en ? "Config" : "配置"}</span>
                    </button>
                    <button
                      type="button"
                      className="ct-toolkit-action-btn"
                      disabled={running}
                      onClick={() => onRun(task)}
                    >
                      {running ? (
                        <LoaderCircle size={12.5} className="animate-spin" />
                      ) : (
                        <Play size={11} fill="currentColor" />
                      )}
                      <span>{running ? (en ? "Running" : "执行中") : en ? "Run now" : "立即执行"}</span>
                    </button>
                  </div>
                </article>
              );
            })}
            <QuotaAssistantCard
              state={quotaState}
              error={quotaError}
              query={query}
              enabledFilter={enabledFilter}
              en={en}
              selected={quotaSelected}
              onConfigure={onConfigureQuota}
              onStateChange={onQuotaStateChange}
              onError={onQuotaError}
              onVisibilityChange={setQuotaVisible}
            />
          </section>
        )}

        {loaded && filtered.length === 0 && !quotaVisible && (
          <p className="ct-toolkit-empty">
            {en ? "No matching tools." : "暂无匹配的工具。"}
          </p>
        )}

        <section className="ct-toolkit-history" aria-labelledby="toolkit-history-title">
          <div className="ct-toolkit-history-heading">
            <div className="ct-toolkit-history-left">
              <h2 id="toolkit-history-title">
                {en ? "Recent executions" : "近期执行记录"}
              </h2>
              <span className="ct-toolkit-schedule-hint">
                {en
                  ? "Local time · Missed runs catch up on launch"
                  : "按本机时间调度 · 错过时启动后补跑"}
              </span>
            </div>
            {snapshot.runs.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllRuns(!showAllRuns)}
              >
                {showAllRuns ? (en ? "Show less" : "收起") : en ? "View all" : "查看全部"}
                <ArrowRight size={13} />
              </button>
            )}
          </div>

          {runs.length === 0 ? (
            <div className="ct-toolkit-history-empty">
              <Clock3 size={14} aria-hidden="true" />
              <span>
                {loaded
                  ? en
                    ? "No executions yet"
                    : "暂无执行记录"
                  : en
                    ? "Loading executions…"
                    : "正在加载执行记录…"}
              </span>
            </div>
          ) : (
            <div className="ct-toolkit-table-wrap">
              <table>
                <colgroup>
                  <col className="ct-toolkit-col-tool" />
                  <col className="ct-toolkit-col-status" />
                  <col className="ct-toolkit-col-summary" />
                  <col className="ct-toolkit-col-time" />
                  <col className="ct-toolkit-col-dur" />
                  <col className="ct-toolkit-col-action" />
                </colgroup>
                <thead className="sr-only">
                  <tr>
                    <th>{en ? "Time" : "执行时间"}</th>
                    <th>{en ? "Tool" : "工具"}</th>
                    <th>{en ? "Task" : "任务"}</th>
                    <th>{en ? "Result" : "结果"}</th>
                    <th>{en ? "Duration" : "耗时"}</th>
                    <th>{en ? "Details" : "详情"}</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => {
                    const task = taskForRun(run);
                    const name = task
                      ? task.providerId === "workbuddy"
                        ? "WorkBuddy"
                        : "TRAE"
                      : en
                        ? "Removed tool"
                        : "已移除的工具";
                    const label = {
                      running: en ? "Running" : "执行中",
                      success: en ? "Succeeded" : "执行成功",
                      already: en ? "Already claimed" : "今日已领取",
                      skipped: en ? "Skipped" : "已跳过",
                      failed: en ? "Failed" : "执行失败",
                      interrupted: en ? "Interrupted" : "已中断",
                    }[run.status];
                    return (
                      <tr key={run.id}>
                        <td className="ct-toolkit-td-tool">
                          <span className="ct-toolkit-table-tool">
                            {task && (
                              <AgentLogo agentId={logoId(task)} name={name} size={18} />
                            )}
                            <span>{task?.name || name}</span>
                          </span>
                        </td>
                        <td className="ct-toolkit-td-status">
                          <span className="ct-toolkit-result" data-result={run.status}>
                            <i />
                            {label}
                          </span>
                        </td>
                        <td className="ct-toolkit-td-summary" title={run.summary}>
                          {run.summary}
                        </td>
                        <td className="ct-toolkit-td-time tabular-nums">
                          {timeLabel(run.startedAt, now, en)}
                        </td>
                        <td className="ct-toolkit-td-dur tabular-nums">
                          {duration(run, en)}
                        </td>
                        <td className="ct-toolkit-td-action">
                          <button
                            type="button"
                            className="ct-toolkit-detail-button"
                            aria-label={tr(
                              `查看执行详情：${name} ${timeLabel(run.startedAt, now, en)}`,
                              `Execution details: ${name} ${timeLabel(run.startedAt, now, en)}`
                            )}
                            onClick={() => setDetailId(run.id)}
                          >
                            <FileText size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {detail && (
          <Modal
            open={true}
            onOpenChange={(open) => {
              if (!open) setDetailId(null);
            }}
            title={en ? "Execution details" : "执行详情"}
          >
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold">
                  {en ? "Execution details" : "执行详情"}
                </h3>
                <button
                  type="button"
                  aria-label={en ? "Close details" : "关闭执行详情"}
                  onClick={() => setDetailId(null)}
                  className="ct-toolkit-detail-button"
                >
                  <X size={16} />
                </button>
              </div>
              <p className="text-[14px] font-medium">
                {taskForRun(detail)?.name || (en ? "Removed tool" : "已移除的工具")}
              </p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[13px]">
                <dt>{en ? "Started" : "开始时间"}</dt>
                <dd>{new Date(detail.startedAt).toLocaleString(en ? "en-US" : "zh-CN")}</dd>
                <dt>{en ? "Finished" : "结束时间"}</dt>
                <dd>
                  {detail.finishedAt
                    ? new Date(detail.finishedAt).toLocaleString(en ? "en-US" : "zh-CN")
                    : "—"}
                </dd>
                <dt>{en ? "Duration" : "耗时"}</dt>
                <dd>{duration(detail, en)}</dd>
                <dt>{en ? "Trigger" : "触发方式"}</dt>
                <dd>
                  {detail.source === "manual"
                    ? en
                      ? "Manual"
                      : "手动执行"
                    : detail.source === "startup"
                      ? en
                        ? "Startup"
                        : "启动时执行"
                      : en
                        ? "Schedule"
                        : "定时执行"}
                </dd>
              </dl>
              <p className="rounded-[10px] bg-[#f5f5f6] p-3.5 text-[13.5px] leading-relaxed break-words">
                {detail.summary}
              </p>
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
}
