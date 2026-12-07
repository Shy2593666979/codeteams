import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, CalendarDays, CheckCircle2, ChevronDown, Clock3, FileText, Filter, Info, LoaderCircle, PauseCircle, Play, Plus, Search, Settings2, X, XCircle } from "lucide-react";
import { AgentLogo } from "../AgentLogo";
import { QuotaAssistantCard } from "./QuotaAssistantCard";
import { Modal } from "../Modal";
import { useTr } from "../../lib/i18n";
import type { ToolkitRun, ToolkitSnapshot, ToolkitTask } from "../../../main/toolkit/types";

interface Props {
  snapshot: ToolkitSnapshot;
  loaded: boolean;
  en: boolean;
  selectedId: string | null;
  notice: string | null;
  onDismissNotice(): void;
  onCreate(): void;
  onConfigure(id: string): void;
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
  if (run.status === "success" || run.status === "already") return sameDay(new Date(run.startedAt), now) ? (en ? "Today's rewards claimed" : "今日积分已领取") : (en ? "Last run succeeded" : "上次执行成功");
  return ({ failed: en ? "Execution failed" : "执行失败", skipped: en ? "Skipped" : "本次已跳过", interrupted: en ? "Interrupted" : "执行已中断" })[run.status];
}

function duration(run: ToolkitRun, en: boolean): string {
  if (run.status === "running") return en ? "Running" : "进行中";
  if (!run.finishedAt) return "—";
  const seconds = (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? `${seconds.toFixed(1)} s` : "—";
}

function RunIcon({ run }: { run?: ToolkitRun }) {
  if (run?.status === "running") return <LoaderCircle size={17} className="animate-spin" />;
  if (run?.status === "success" || run?.status === "already") return <CheckCircle2 size={17} />;
  if (run?.status === "failed" || run?.status === "interrupted") return <XCircle size={17} />;
  if (run?.status === "skipped") return <PauseCircle size={17} />;
  return <Clock3 size={17} />;
}

export function ToolkitDashboard({ snapshot, loaded, en, selectedId, notice, onDismissNotice, onCreate, onConfigure, onRun, onToggle }: Props) {
  const tr = useTr();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [quotaVisible, setQuotaVisible] = useState(true);
  const [enabledFilter, setEnabledFilter] = useState("all");
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 30_000); return () => window.clearInterval(timer); }, []);
  const filtered = useMemo(() => snapshot.tasks.filter(task => {
    if (category !== "all" && category !== "checkin") return false;
    if (enabledFilter === "enabled" && !task.enabled || enabledFilter === "paused" && task.enabled) return false;
    return `${task.name} ${task.description}`.toLowerCase().includes(query.trim().toLowerCase());
  }), [snapshot.tasks, category, query, enabledFilter]);
  const runs = snapshot.runs.slice(0, showAllRuns ? 100 : 5);
  const detail = snapshot.runs.find(run => run.id === detailId);
  const taskForRun = (run: ToolkitRun) => snapshot.tasks.find(task => task.id === run.taskId);
  const categories = useMemo(() => {
    const allCategories = [
      { id: "checkin", label: en ? "Daily rewards" : "每日领积分", count: snapshot.tasks.length },
    ].filter(item => item.count > 0);
    if (allCategories.length <= 1) return [];
    return [{ id: "all", label: en ? "All" : "全部", count: snapshot.tasks.length }, ...allCategories];
  }, [snapshot.tasks.length, en]);

  return <div className="ct-toolkit-content"><div className="ct-toolkit-inner">
    <header className="ct-toolkit-heading">
      <div>
        <h1>{en ? "Toolkit" : "工具箱"}</h1>
        <p>{en ? "Manage local utilities and automate everyday tasks." : "管理本地工具与自动化任务，提升日常开发效率。"}</p>
      </div>
      <button type="button" className="ct-btn-primary ct-toolkit-button" onClick={onCreate}><Plus size={16} />{en ? "Add tool" : "添加工具"}</button>
    </header>

    {notice && <div role="status" className="ct-toolkit-notice"><Info size={16} /><span>{notice}</span><button type="button" aria-label={en ? "Dismiss notice" : "关闭提示"} onClick={onDismissNotice}><X size={15} /></button></div>}

    <div className="ct-toolkit-search-row">
      <label className="ct-toolkit-search"><Search size={15} aria-hidden="true" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder={en ? "Search tools or tasks…" : "搜索工具或任务…"} aria-label={en ? "Search tools" : "搜索工具或任务"} /></label>
      <label className="ct-toolkit-filter"><Filter size={14} aria-hidden="true" /><select aria-label={en ? "Filter task status" : "筛选任务状态"} value={enabledFilter} onChange={e => setEnabledFilter(e.target.value)}><option value="all">{en ? "All status" : "全部状态"}</option><option value="enabled">{en ? "Enabled" : "已开启"}</option><option value="paused">{en ? "Paused" : "已暂停"}</option></select><ChevronDown size={13.5} className="ct-toolkit-filter-caret" aria-hidden="true" /></label>
    </div>

    {categories.length > 0 && <div className="ct-toolkit-categories" role="group" aria-label={en ? "Tool categories" : "工具分类"}>
      {categories.map(item => <button key={item.id} type="button" aria-pressed={category === item.id} onClick={() => setCategory(item.id)}>{item.label}<span>{item.count}</span></button>)}
    </div>}

    {!loaded ? <p role="status" className="ct-toolkit-empty">{en ? "Loading tools…" : "正在加载工具…"}</p> : <section className="ct-toolkit-grid" aria-label={en ? "Tools" : "工具列表"}>
      {filtered.map(task => {
        const last = snapshot.runs.find(run => run.taskId === task.id);
        const running = snapshot.runningTaskIds.includes(task.id);
        const tone = last?.status === "success" || last?.status === "already" ? "success" : last?.status === "failed" || last?.status === "interrupted" ? "error" : "neutral";
        const plan = task.triggerMode === "daily" ? `${en ? "Daily" : "每天"} ${task.scheduleTime}` : task.triggerMode === "on_startup" ? (en ? "On app launch" : "启动时执行") : (en ? "Manual only" : "仅手动触发");
        const subtitle = task.description.trim() || (en ? "Daily rewards · Local automation" : "每日积分 · 本地自动任务");
        const nextText = running ? (en ? "Running" : "执行中") : nextExecution(task, snapshot.runs, now, en);
        return <article key={task.id} className="ct-toolkit-card" data-selected={selectedId === task.id || undefined} data-enabled={task.enabled ? "true" : "false"}>
          <div className="ct-toolkit-card-heading">
            <div className="ct-toolkit-avatar"><AgentLogo agentId={logoId(task)} name={task.name} size={32} /></div>
            <div className="min-w-0 flex-1"><h2 title={task.name}>{task.name}</h2><p title={subtitle}>{subtitle}</p></div>
            <button type="button" className="ct-toolkit-switch" role="switch" aria-checked={task.enabled} aria-label={`${task.enabled ? (en ? "Disable" : "关闭") : (en ? "Enable" : "开启")} ${task.name}`} disabled={running} onClick={() => onToggle(task.id)}><span /></button>
          </div>
          <div className="ct-toolkit-card-body">
            <div className="ct-toolkit-run-state" data-tone={tone}>
              <RunIcon run={last} /><strong>{runLabel(last, now, en)}</strong>
              {last && <span>{clock(new Date(last.finishedAt || last.startedAt))}{en ? " last run" : " 执行"}</span>}
            </div>
            <p className="ct-toolkit-run-hint" title={last?.summary}>{last ? last.summary : task.enabled && task.triggerMode !== "manual" ? (en ? "Waiting for the scheduled execution." : "等待计划时间自动执行") : (en ? "Run manually or enable a schedule." : "可手动执行，或开启自动任务")}</p>
            <div className="ct-toolkit-plan">
              <div><span><CalendarDays size={13.5} />{en ? "Schedule" : "执行计划"}</span><strong>{plan}</strong></div>
              <div><span><Clock3 size={13.5} />{en ? "Next run" : "下次执行"}</span><strong className="ct-toolkit-next-val" data-active={task.enabled && task.triggerMode !== "manual" ? "true" : undefined}>{nextText}</strong></div>
            </div>
          </div>
          <div className="ct-toolkit-card-actions"><button type="button" className="ct-btn-secondary ct-toolkit-button" onClick={() => onConfigure(task.id)}><Settings2 size={14} />{en ? "Config" : "配置"}</button><button type="button" className="ct-toolkit-run-btn ct-toolkit-button" disabled={running} onClick={() => onRun(task)}>{running ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={11.5} fill="currentColor" />}{running ? (en ? "Running" : "执行中") : (en ? "Run now" : "立即执行")}</button></div>
        </article>;
      })}
      <QuotaAssistantCard query={query} enabledFilter={enabledFilter} en={en} onVisibilityChange={setQuotaVisible} />
    </section>}
    {loaded && filtered.length === 0 && !quotaVisible && <p className="ct-toolkit-empty">{en ? "No matching tools." : "暂无匹配的工具。"}</p>}

    <p className="ct-toolkit-schedule-note"><Info size={13} aria-hidden="true" /><span>{en ? "Schedules use local time and run while CodeTeams is open. Missed schedules resume on launch." : "按本机时间调度，需保持 CodeTeams 运行；错过计划时启动后补跑。"}</span></p>

    <section className="ct-toolkit-history" aria-labelledby="toolkit-history-title">
      <div className="ct-toolkit-history-heading"><h2 id="toolkit-history-title">{en ? "Recent executions" : "近期执行记录"}</h2>{snapshot.runs.length > 5 && <button type="button" onClick={() => setShowAllRuns(!showAllRuns)}>{showAllRuns ? (en ? "Show less" : "收起") : (en ? "View all" : "查看全部")}<ArrowRight size={14} /></button>}</div>
      {runs.length === 0 ? (
        <p className="ct-toolkit-history-empty">
          <Clock3 size={14} aria-hidden="true" />
          {loaded
            ? (en ? "No executions yet" : "暂无执行记录")
            : (en ? "Loading executions…" : "正在加载执行记录…")}
        </p>
      ) : <div className="ct-toolkit-table-wrap"><table>
        <thead><tr>
          <th>{en ? "Time" : "执行时间"}</th>
          <th>{en ? "Tool" : "工具"}</th>
          <th>{en ? "Task" : "任务"}</th>
          <th className="w-[132px]">{en ? "Result" : "结果"}</th>
          <th className="w-[88px]">{en ? "Duration" : "耗时"}</th>
          <th className="w-[56px] text-center">{en ? "Details" : "详情"}</th>
        </tr></thead>
        <tbody>{runs.map(run => {
          const task = taskForRun(run);
          const name = task ? (task.providerId === "workbuddy" ? "WorkBuddy" : "TRAE") : (en ? "Removed tool" : "已移除的工具");
          const label = ({ running: en ? "Running" : "执行中", success: en ? "Succeeded" : "执行成功", already: en ? "Already claimed" : "今日已领取", skipped: en ? "Skipped" : "已跳过", failed: en ? "Failed" : "执行失败", interrupted: en ? "Interrupted" : "已中断" })[run.status];
          return <tr key={run.id}><td className="whitespace-nowrap tabular-nums">{timeLabel(run.startedAt, now, en)}</td><td><span className="ct-toolkit-table-tool">{task && <AgentLogo agentId={logoId(task)} name={name} size={20} />}{name}</span></td><td className="max-w-[220px] truncate" title={task?.name}>{task?.name || (en ? "Daily reward" : "每日领积分")}</td><td><span className="ct-toolkit-result" data-result={run.status}><RunIcon run={run} />{label}</span></td><td className="whitespace-nowrap tabular-nums">{duration(run, en)}</td><td className="text-center"><button type="button" className="ct-toolkit-detail-button" aria-label={tr(`查看执行详情：${name} ${timeLabel(run.startedAt, now, en)}`, `Execution details: ${name} ${timeLabel(run.startedAt, now, en)}`)} onClick={() => setDetailId(run.id)}><FileText size={15} /></button></td></tr>;
        })}</tbody>
      </table></div>}
    </section>

    {detail && <Modal open={true} onOpenChange={open => { if (!open) setDetailId(null); }} title={en ? "Execution details" : "执行详情"}>
      <div className="p-6 space-y-4"><div className="flex items-center justify-between"><h3 className="text-[17px] font-bold">{en ? "Execution details" : "执行详情"}</h3><button type="button" aria-label={en ? "Close details" : "关闭执行详情"} onClick={() => setDetailId(null)} className="ct-toolkit-detail-button"><X size={17} /></button></div>
        <p className="text-[14px] font-semibold">{taskForRun(detail)?.name || (en ? "Removed tool" : "已移除的工具")}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[13px]"><dt>{en ? "Started" : "开始时间"}</dt><dd>{new Date(detail.startedAt).toLocaleString(en ? "en-US" : "zh-CN")}</dd><dt>{en ? "Finished" : "结束时间"}</dt><dd>{detail.finishedAt ? new Date(detail.finishedAt).toLocaleString(en ? "en-US" : "zh-CN") : "—"}</dd><dt>{en ? "Duration" : "耗时"}</dt><dd>{duration(detail, en)}</dd><dt>{en ? "Trigger" : "触发方式"}</dt><dd>{detail.source === "manual" ? (en ? "Manual" : "手动执行") : detail.source === "startup" ? (en ? "Startup" : "启动时执行") : (en ? "Schedule" : "定时执行")}</dd></dl>
        <p className="rounded-[10px] bg-[#f5f6f8] p-4 text-[14px] leading-relaxed break-words">{detail.summary}</p>
      </div>
    </Modal>}
  </div></div>;
}
