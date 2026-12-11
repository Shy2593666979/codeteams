import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpRight, Check, ChevronDown, ChevronUp, CircleAlert, LoaderCircle, Pause, Play, Square, Workflow, X } from "lucide-react";
import type { ControlActionKind, TeamRunSnapshot, TeamTask } from "@codeteams/shared";
import { AgentLogo } from "./AgentLogo";
import { useTr } from "../lib/i18n";
import "./workspace-team-flow.css";

function getRunLabels(t: (zh: string, en: string) => string): Record<TeamRunSnapshot["state"], string> {
  return {
    planning: t("正在安排分工", "Planning delegation"),
    running: t("协作进行中", "Collaborating"),
    waiting_for_input: t("等待你的回复", "Waiting for your reply"),
    pausing: t("正在暂停", "Pausing"),
    paused: t("已暂停", "Paused"),
    cancelling: t("正在停止", "Stopping"),
    verifying: t("正在验收", "Verifying"),
    succeeded: t("已完成", "Completed"),
    partial: t("部分完成", "Partially completed"),
    failed: t("执行失败", "Failed"),
    cancelled: t("已停止", "Stopped"),
  };
}

function getTaskLabels(t: (zh: string, en: string) => string): Record<TeamTask["state"], string> {
  return {
    pending: t("等待上游", "Waiting upstream"),
    ready: t("待执行", "Ready"),
    running: t("正在执行", "Running"),
    submitted: t("已提交", "Submitted"),
    verifying: t("正在验收", "Verifying"),
    succeeded: t("已完成", "Completed"),
    needs_revision: t("需补充", "Needs revision"),
    blocked: t("已阻塞", "Blocked"),
    retry_wait: t("等待重试", "Waiting to retry"),
    failed: t("执行失败", "Failed"),
    cancelling: t("正在停止", "Stopping"),
    cancelled: t("已停止", "Stopped"),
    superseded: t("已替换", "Superseded"),
  };
}

export function isWorkspaceTeamRun(run: TeamRunSnapshot) {
  if (!isLiveTeamFlow(run) && run.tasks.length === 0 && run.state === "succeeded") {
    return false;
  }
  return Boolean(run.workflowId || run.intent.needsPlanning || (run.intent.kind !== "ask" && run.tasks.length > 1));
}

export function isLiveTeamFlow(run: TeamRunSnapshot) {
  return ["planning", "running", "waiting_for_input", "verifying", "pausing", "cancelling"].includes(run.state);
}

function tone(task: TeamTask) {
  if (["running", "submitted", "verifying"].includes(task.state)) return "active";
  if (task.state === "needs_revision") return "revise";
  if (["blocked", "failed", "retry_wait"].includes(task.state)) return "issue";
  if (task.state === "succeeded") return "done";
  return "quiet";
}

function nextTaskState(task: TeamTask, hasRework: boolean, t: (zh: string, en: string) => string) {
  return hasRework ? t("需补充", "Needs revision") : getTaskLabels(t)[task.state];
}

type DisplayTask = TeamTask & { preview?: boolean };

function positions(
  tasks: TeamTask[],
  viewport: number,
  viewportHeight: number,
  showReviewBranch: boolean,
  previewReadonlyTitle: string,
  previewWriteTitle: string
) {
  const displayTasks: DisplayTask[] = [...tasks];
  const reviewer = tasks.find(t => (t.role === "reviewer" || t.role === "verifier") && ["pending", "ready", "running", "submitted", "verifying"].includes(t.state));
  const owner = reviewer && tasks.find(t => reviewer.dependencies.includes(t.id) && t.executorKind === "agent");
  if (showReviewBranch && reviewer && owner && !tasks.some(t => t.id.startsWith("rework-") && t.dependencies.includes(reviewer.id))) {
    displayTasks.push({ ...owner, id: `preview-rework-${reviewer.id}`, title: owner.permission === "readonly" ? previewReadonlyTitle : previewWriteTitle, dependencies: [reviewer.id], state: "pending", preview: true });
  }
  const remaining = new Map(displayTasks.map(task => [task.id, task]));
  const completed = new Set<string>();
  const known = new Set(remaining.keys());
  const levels: DisplayTask[][] = [];
  while (remaining.size) {
    const level = [...remaining.values()].filter(task =>
      task.dependencies.every(dep => completed.has(dep) || !known.has(dep))
    );
    if (!level.length) break;
    levels.push(level);
    for (const task of level) { completed.add(task.id); remaining.delete(task.id); }
  }
  const reach = Math.max(1, ...levels.map(level => level.length));
  // Keep cards readable and strictly within the panel width without clipping or overlapping.
  const padX = 16;
  const usableW = Math.max(260, viewport - padX * 2);
  const gapX = reach > 1 ? 12 : 0;
  const widthPerNode = Math.min(
    240,
    Math.max(128, Math.floor((usableW - gapX * (reach - 1)) / Math.max(2, reach)))
  );
  const singleWidth = Math.min(340, usableW);
  const rowWidth = (count: number) =>
    count <= 1 ? singleWidth : count * widthPerNode + (count - 1) * gapX;
  const width = Math.max(viewport, rowWidth(reach) + padX * 2);
  const rowHeights = levels.map(level => (level.length > 1 || singleWidth < 250 ? 86 : 82));
  const gapY = Math.max(
    36,
    Math.min(
      68,
      Math.floor(
        (viewportHeight - 56 - rowHeights.reduce((sum, height) => sum + height, 0)) /
          Math.max(1, levels.length - 1)
      )
    )
  );
  let nextY = 14;
  const nodes = new Map(levels.flatMap((level, row) => {
    const y = nextY;
    const height = rowHeights[row]!;
    nextY += height + gapY;
    return level.map((task, i) => {
      const nodeWidth = level.length === 1 ? singleWidth : widthPerNode;
      return [
        task.id,
        {
          task,
          row,
          height,
          width: nodeWidth,
          x:
            level.length === 1
              ? Math.round((width - nodeWidth) / 2)
              : Math.round((width - rowWidth(level.length)) / 2 + i * (widthPerNode + gapX)),
          y,
        },
      ] as const;
    });
  }));
  return { nodes, width, height: Math.max(...[...nodes.values()].map(node => node.y + node.height), 0) + 16, invalid: remaining.size > 0 };
}

type Props = {
  runs: TeamRunSnapshot[];
  runId?: string;
  onRunChange?: (id: string) => void;
  onControl?: (runId: string, command: ControlActionKind) => Promise<void>;
  hasReply?: (runId: string, taskId: string) => boolean;
  onViewReply?: (runId: string, taskId: string) => void;
};

function estimateEdgeLabelWidth(text: string): number {
  let width = 16;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 127 ? 11.5 : 6.6;
  }
  return Math.ceil(width);
}

export function WorkspaceTeamFlow({ runs, runId, onRunChange, onControl, hasReply, onViewReply }: Props) {
  const tr = useTr();
  const runLabels = getRunLabels(tr);
  const previewReadonlyTitle = tr("补充分析", "Follow-up analysis");
  const previewWriteTitle = tr("补充修改", "Follow-up fix");
  const run = runs.find(r => r.id === runId) ?? runs[0];
  const [selected, setSelected] = useState<{ runId: string; taskId: string }>();
  const [withControl, setWithControl] = useState(false);
  const [errorExpanded, setErrorExpanded] = useState(false);
  const [viewport, setViewport] = useState({ width: 380, height: 0 });
  const viewportRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLButtonElement>());
  const arrowId = useId();
  const showReviewBranch = Boolean(run && !run.workflowId && run.intent.needsPlanning);
  const graph = useMemo(
    () => positions(run?.tasks ?? [], viewport.width, viewport.height, showReviewBranch, previewReadonlyTitle, previewWriteTitle),
    [run?.tasks, viewport, showReviewBranch, previewReadonlyTitle, previewWriteTitle]
  );
  const members = useMemo(() => new Map(run?.teamSnapshot.members.map(member => [member.id, member])), [run?.teamSnapshot.members]);
  const reworks = useMemo(() => new Set(run?.tasks.filter(t => t.id.startsWith("rework-")).flatMap(t => t.dependencies)), [run?.tasks]);
  const active = run?.tasks.find(t => tone(t) === "active") ?? run?.tasks.find(t => t.state === "ready");
  const task = run && selected?.runId === run.id ? graph.nodes.get(selected.taskId)?.task : undefined;
  const upstream = task?.dependencies.map(id => graph.nodes.get(id)?.task).filter(t => t !== undefined) ?? [];
  const downstream = task ? run?.tasks.filter(t => t.dependencies.includes(task.id)) ?? [] : [];
  const selectedReviewer = task?.role === "reviewer" || task?.role === "verifier";

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => setViewport(previous => previous.width === el.clientWidth && previous.height === el.clientHeight
      ? previous : { width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    update();
    return () => observer.disconnect();
  }, [Boolean(run?.tasks.length)]);

  useEffect(() => {
    if (active?.id && !task) nodeRefs.current.get(active.id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active?.id, run?.id, task?.id]);

  const moveTo = (taskId: string) => {
    if (!run) return;
    setSelected({ runId: run.id, taskId });
    nodeRefs.current.get(taskId)?.focus({ preventScroll: true });
    nodeRefs.current.get(taskId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  if (!run) return null;
  const done = run.tasks.filter(t => t.state === "succeeded").length;
  const live = isLiveTeamFlow(run);
  const progressPct = run.tasks.length > 0 ? Math.round((done / run.tasks.length) * 100) : 0;
  const control = async (command: ControlActionKind) => {
    setWithControl(true);
    try { await onControl?.(run.id, command); } finally { setWithControl(false); }
  };
  let nonAdjacentIndex = 0;
  return <section className="ct-team-flow ct-team-office" aria-label={tr("协作流程", "Collaboration flow")} data-testid="workspace-team-flow">
    <div className="ct-team-flow-toolbar">
      <div className="ct-team-flow-toolbar-left">
        {runs.length > 1 ? (
          <label className="ct-team-flow-history">
            <select aria-label={tr("选择协作记录", "Select collaboration run")} value={run.id} onChange={event => onRunChange?.(event.target.value)}>
              {runs.map((item, index) => <option key={item.id} value={item.id}>{index === 0 ? tr("最近一次", "Latest") : tr(`记录 ${runs.length - index}`, `Run ${runs.length - index}`)} · {runLabels[item.state]}</option>)}
            </select>
            <ChevronDown size={13} />
          </label>
        ) : (
          <span className="ct-team-flow-status-pill" data-live={live || undefined} data-state={run.state}>
            {live && <span className="ct-team-flow-live-dot" aria-hidden="true" />}
            {runLabels[run.state]}
          </span>
        )}
        {run.tasks.length > 0 && (
          <>
            <progress className="sr-only" aria-label={tr("任务完成进度", "Task completion progress")} value={done} max={run.tasks.length} />
            <span className="ct-team-flow-progress-text" aria-hidden="true">{done}/{run.tasks.length}</span>
          </>
        )}
      </div>
      <div className="ct-team-flow-toolbar-actions">
        {active && <button type="button" aria-label={tr("定位当前任务", "Locate current task")} title={tr("定位当前任务", "Locate current task")} onClick={() => moveTo(active.id)}><ArrowDownToLine size={14} /></button>}
        {onControl && run.state === "running" && <button type="button" aria-label={tr("暂停协作", "Pause collaboration")} title={tr("暂停协作", "Pause collaboration")} disabled={withControl} onClick={() => void control("pause")}><Pause size={14} /></button>}
        {onControl && run.state === "paused" && <button type="button" aria-label={tr("继续协作", "Resume collaboration")} title={tr("继续协作", "Resume collaboration")} disabled={withControl} onClick={() => void control("resume")}><Play size={14} /></button>}
        {onControl && live && run.state !== "cancelling" && <button type="button" className="is-stop" aria-label={tr("停止协作", "Stop collaboration")} title={tr("停止协作", "Stop collaboration")} disabled={withControl} onClick={() => void control("cancel")}><Square size={12.5} /></button>}
      </div>
    </div>
    {run.tasks.length > 0 && (
      <div className="ct-team-flow-progress-bar" aria-hidden="true">
        <div
          className="ct-team-flow-progress-fill"
          data-state={run.state}
          style={{ width: `${progressPct}%` }}
        />
      </div>
    )}
    {run.tasks.length > 0 ? <div ref={viewportRef} className="ct-team-flow-view">
      {graph.invalid && <p className="ct-team-flow-graph-error">{tr("部分任务的依赖关系无效。", "Some tasks have invalid dependencies.")}</p>}
      {!!graph.nodes.size && <div className="ct-team-flow-graph" style={{ width: graph.width, height: graph.height }}>
        <svg aria-hidden="true" width={graph.width} height={graph.height}>
          <defs>{["quiet", "active", "revise", "issue"].map(kind =>
            <marker key={kind} id={`${arrowId}-${kind}`} viewBox="0 0 7 8" markerWidth="7" markerHeight="8" refX="6" refY="4" orient="auto">
              <path className="ct-team-flow-arrow" data-tone={kind} d="M1.5 1 5.5 4 1.5 7" />
            </marker>
          )}</defs>
          {[...graph.nodes.values()].flatMap(target => target.task.dependencies.map(dep => {
            const source = graph.nodes.get(dep);
            if (!source) return null;
            const sx = source.x + source.width / 2;
            const tx = target.x + target.width / 2;
            const sy = source.y + source.height;
            const ty = target.y - 6;
            const mid = (sy + ty) / 2;
            const rework = target.task.preview || target.task.id.startsWith("rework-");
            const blocked = target.task.state === "blocked" && ["failed", "blocked", "cancelled"].includes(source.task.state);
            const review = source.task.role === "reviewer" || source.task.role === "verifier";
            const edgeText = blocked ? tr("上游未完成", "Upstream incomplete") : rework ? tr("需补充", "Needs revision") : review ? tr("通过", "Pass") : "";
            const isActiveEdge = tone(target.task) === "active" || (tone(source.task) === "active" && !target.task.preview);
            const kind = blocked ? "issue" : rework ? "revise" : isActiveEdge || task?.id === target.task.id ? "active" : "quiet";
            const adjacent = target.row - source.row === 1;
            const routeOffset = adjacent ? 0 : (nonAdjacentIndex++ % 4) * 7;
            const routeX = Math.max(12, graph.width - 8 - routeOffset);
            const bend = Math.min(16, Math.abs(tx - sx) / 2, (ty - sy) / 3);
            const direction = Math.sign(tx - sx);
            const d = adjacent ? Math.abs(sx - tx) < 2 ? `M ${sx} ${sy} V ${ty}`
              : `M ${sx} ${sy} V ${mid - bend} Q ${sx} ${mid}, ${sx + direction * bend} ${mid} H ${tx - direction * bend} Q ${tx} ${mid}, ${tx} ${mid + bend} V ${ty}`
              : `M ${sx} ${sy} V ${sy + 14} H ${routeX} V ${ty - 14} H ${tx} V ${ty}`;
            const labelWidth = Math.min(graph.width - 24, estimateEdgeLabelWidth(edgeText));
            const labelX = Math.max(labelWidth / 2 + 8, Math.min(graph.width - labelWidth / 2 - 8, (sx + tx) / 2));
            return <g key={`${dep}→${target.task.id}`}><path className="ct-team-flow-edge" data-tone={kind} data-live={isActiveEdge || undefined} d={d} markerEnd={`url(#${arrowId}-${kind})`} />
              {adjacent && edgeText && <g>
                <rect x={labelX - labelWidth / 2} y={mid - 10} width={labelWidth} height={20} rx={6} className="ct-office-edge-pill" />
                <text className="ct-team-flow-edge-label" data-tone={kind} textAnchor="middle" x={labelX} y={mid + 4}>{edgeText}</text>
              </g>}
            </g>;
          }))}
        </svg>
        {[...graph.nodes.values()].map(({ task: item, x, y, width, height }) => {
          const member = members.get(item.assignment.memberId ?? "");
          const state = reworks.has(item.id) ? "revise" : tone(item);
          const owner = member?.name ?? (item.executorKind === "system" ? tr("系统", "System") : tr("待分配", "Unassigned"));
          const title = member && item.title.startsWith(`${member.name}：`) ? item.title.slice(member.name.length + 1) : item.title;
          const displayState = item.preview ? tr("待触发", "Pending trigger") : state === "active" ? tr("进行中", "In progress") : state === "done" ? tr("完成", "Done") : nextTaskState(item, reworks.has(item.id), tr);
          const attemptSuffix = !item.preview && item.attemptCount > 1 ? ` ×${item.attemptCount}` : "";
          return <button type="button" key={item.id} className="ct-team-flow-node" data-tone={state} data-preview={item.preview || undefined} data-compact={width < 250 || undefined} aria-pressed={item.preview ? undefined : task?.id === item.id} aria-disabled={item.preview || undefined}
            aria-label={`${owner} ${item.preview ? tr("按需安排", "On demand") : nextTaskState(item, reworks.has(item.id), tr)} ${title}`}
            title={item.preview ? tr("复核发现缺漏时，系统才会创建这项补充任务。", "This follow-up task is only created if review finds gaps.") : undefined}
            ref={el => { if (el) nodeRefs.current.set(item.id, el); else nodeRefs.current.delete(item.id); }}
            style={{ left: x, top: y, width, height }}
            onClick={() => { if (!item.preview) setSelected(task?.id === item.id ? undefined : { runId: run.id, taskId: item.id }); }}>
            <span className="ct-office-avatar" data-agent={member?.agentRef} data-tone={state}>
              {member ? <AgentLogo agentId={member.agentRef} name={member.name} size={32} /> : <Workflow size={26} />}
            </span>
            <span className="ct-office-node-copy">
              <span className="ct-team-flow-owner" title={owner}><span>{owner}</span></span>
              <span className="ct-team-flow-node-state">
                {state === "done" ? <Check size={13} /> : state === "active" ? <LoaderCircle size={13} /> : state === "issue" || state === "revise" ? <CircleAlert size={13} /> : null}
                {displayState}{attemptSuffix}
              </span>
              <strong title={title}>{title}</strong>
            </span>
          </button>;
        })}
      </div>}
    </div> : <div className="ct-team-flow-empty" aria-live="polite">
      <span className="ct-team-flow-empty-icon" data-spinning={run.state === "planning" || undefined}>
        {run.state === "planning" ? <LoaderCircle size={20} strokeWidth={2} /> : <CircleAlert size={20} strokeWidth={2} />}
      </span>
      <strong>{runLabels[run.state]}</strong>
      <p>{run.errorMessage ?? tr("分工和先后顺序确定后，任务流程会实时出现在这里。", "Once delegation and order are decided, the task flow will appear here in real time.")}</p>
    </div>}
    {task ? <div className="ct-team-flow-detail" key={task.id}>
      <div className="ct-team-flow-detail-head">
        <strong>{task.title}</strong>
        <div className="ct-team-flow-detail-meta">
          <span className="ct-team-flow-perm-badge" data-perm={task.permission}>
            {task.permission === "readonly" ? tr("只读", "Read-only") : tr("可修改", "Editable")}
          </span>
          <button
            type="button"
            className="ct-team-flow-detail-close"
            aria-label={tr("关闭任务详情", "Close task details")}
            onClick={() => setSelected(undefined)}
          >
            <X size={13} />
          </button>
        </div>
      </div>
      {task.blockedReason ? (
        <div className="ct-team-flow-detail-alert">
          <CircleAlert size={13.5} />
          <span>{task.blockedReason}</span>
        </div>
      ) : (
        <p>{task.objective}</p>
      )}
      {task.permission === "write" && task.writeScope.length > 0 && !task.writeScope.includes("*") && !task.writeScope.includes("**") && (
        <div className="ct-team-flow-scope-row">
          <span>{tr("写入范围", "Write scope")}</span>
          <code>{task.writeScope.join(", ")}</code>
        </div>
      )}
      {([{ label: tr("依赖", "Depends on"), tasks: upstream }, { label: tr("后续", "Next"), tasks: downstream }]).map(({ label, tasks }) => tasks.length > 0 &&
        <div key={label} className="ct-team-flow-links"><span>{label}</span>{tasks.map(t =>
          <button type="button" key={t.id} onClick={() => moveTo(t.id)}>{t.title}<ArrowUpRight size={12} /></button>
        )}</div>
      )}
      {selectedReviewer && upstream.length > 0 && <p>{reworks.has(task.id) ? tr("本次复核要求补充，请查看后续任务。", "This review requested revisions. Check the follow-up tasks.") : tr("通过后继续下游任务；发现缺漏时，按任务配置决定是否补充。", "Proceeds to downstream tasks on approval; if gaps are found, follow-up depends on task settings.")}</p>}
      {hasReply?.(run.id, task.id) && <div className="ct-team-flow-links ct-team-flow-detail-foot">
        <button type="button" className="ct-team-flow-reply-btn" onClick={() => onViewReply?.(run.id, task.id)}>{tr("在聊天中查看回复", "View reply in chat")} <ArrowUpRight size={13} /></button>
      </div>}
    </div> : run.errorMessage && run.tasks.length > 0 && (
      <div className="ct-team-flow-error-banner" data-expanded={errorExpanded || undefined}>
        <CircleAlert size={14} className="shrink-0" />
        <span className="ct-team-flow-error-text">{run.errorMessage}</span>
        <button
          type="button"
          className="ct-team-flow-error-toggle"
          onClick={() => setErrorExpanded(v => !v)}
          aria-expanded={errorExpanded}
          aria-label={errorExpanded ? tr("收起详情", "Collapse details") : tr("展开详情", "Expand details")}
        >
          {errorExpanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>
      </div>
    )}
  </section>;
}
