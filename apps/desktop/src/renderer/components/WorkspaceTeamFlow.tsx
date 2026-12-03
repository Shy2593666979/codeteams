import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpRight, Check, ChevronDown, CircleAlert, LoaderCircle, Pause, Play, Square, Workflow } from "lucide-react";
import type { ControlActionKind, TeamRunSnapshot, TeamTask } from "@codeteams/shared";
import { AgentLogo } from "./AgentLogo";
import { OfficeClipboard, OfficeCoffee, OfficeBinderClip, OfficeStar } from "./TeamOfficeDecor";
import "./workspace-team-flow.css";

const runLabels: Record<TeamRunSnapshot["state"], string> = {
  planning: "正在安排分工", running: "协作进行中", waiting_for_input: "等待你的回复",
  pausing: "正在暂停", paused: "已暂停", cancelling: "正在停止", verifying: "正在验收",
  succeeded: "已完成", partial: "部分完成", failed: "执行失败", cancelled: "已停止",
};

const taskLabels: Record<TeamTask["state"], string> = {
  pending: "等待上游", ready: "待执行", running: "正在执行", submitted: "已提交",
  verifying: "正在验收", succeeded: "已完成", needs_revision: "需补充", blocked: "已阻塞",
  retry_wait: "等待重试", failed: "执行失败", cancelling: "正在停止", cancelled: "已停止", superseded: "已替换",
};

export function isWorkspaceTeamRun(run: TeamRunSnapshot) {
  return Boolean(run.workflowId || run.intent.needsPlanning || (run.intent.kind !== "ask" && run.tasks.length > 1));
}

export function isLiveTeamFlow(run: TeamRunSnapshot) {
  return ["planning", "running", "waiting_for_input", "verifying", "pausing", "cancelling"].includes(run.state);
}

function tone(task: TeamTask) {
  if (["running", "submitted", "verifying"].includes(task.state)) return "active";
  if (task.state === "needs_revision" || task.id.startsWith("rework-") && task.state === "ready") return "revise";
  if (["blocked", "failed", "retry_wait"].includes(task.state)) return "issue";
  if (task.state === "succeeded") return "done";
  return "quiet";
}

function nextTaskState(task: TeamTask, hasRework: boolean) {
  return hasRework ? "需补充" : taskLabels[task.state];
}

type DisplayTask = TeamTask & { preview?: boolean };

function positions(tasks: TeamTask[], viewport: number, showReviewBranch: boolean) {
  const displayTasks: DisplayTask[] = [...tasks];
  const reviewer = tasks.find(t => (t.role === "reviewer" || t.role === "verifier") && ["pending", "ready", "running", "submitted", "verifying"].includes(t.state));
  const owner = reviewer && tasks.find(t => reviewer.dependencies.includes(t.id) && t.executorKind === "agent");
  if (showReviewBranch && reviewer && owner && !tasks.some(t => t.id.startsWith("rework-") && t.dependencies.includes(reviewer.id))) {
    displayTasks.push({ ...owner, id: `preview-rework-${reviewer.id}`, title: owner.permission === "readonly" ? "补充分析" : "补充修改", dependencies: [reviewer.id], state: "pending", preview: true });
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
  // Reference A is 1122 × 1402: these proportions use a 459 px panel.
  const scale = Math.max(.64, Math.min(1.35, viewport / 459));
  const gapX = 8 * scale;
  const widthPerNode = Math.min(230, Math.max(126, (viewport - 32 * scale - gapX) / 2));
  const rowWidth = (count: number) => count * widthPerNode + Math.max(0, count - 1) * gapX;
  const width = Math.max(viewport, rowWidth(reach > 1 ? reach : 0) + 32 * scale);
  let nextY = 12 * scale;
  const nodes = new Map(levels.flatMap((level, row) => {
    const y = nextY;
    const height = (level.length > 1 ? 80 : row === 0 ? 86 : 92) * scale;
    nextY += height + (row === 0 ? 47 : 61) * scale;
    return level.map((task, i) => {
      const nodeWidth = level.length === 1 ? Math.min((row === 0 ? 289 : 305) * scale, width - 32 * scale) : widthPerNode;
      return [task.id, { task, row, height, width: nodeWidth, x: level.length === 1 ? (width - nodeWidth) / 2 - (row === 0 ? 2 : 1) * scale : (width - rowWidth(level.length)) / 2 + i * (widthPerNode + gapX), y }] as const;
    });
  }));
  return { nodes, width, height: Math.max(...[...nodes.values()].map(node => node.y + node.height), 0) + 6 * scale, invalid: remaining.size > 0 };
}

type Props = {
  runs: TeamRunSnapshot[];
  runId?: string;
  onRunChange?: (id: string) => void;
  onControl?: (runId: string, command: ControlActionKind) => Promise<void>;
  hasReply?: (runId: string, taskId: string) => boolean;
  onViewReply?: (runId: string, taskId: string) => void;
};

export function WorkspaceTeamFlow({ runs, runId, onRunChange, onControl, hasReply, onViewReply }: Props) {
  const run = runs.find(r => r.id === runId) ?? runs[0];
  const [selected, setSelected] = useState<{ runId: string; taskId: string }>();
  const [withControl, setWithControl] = useState(false);
  const [viewport, setViewport] = useState(380);
  const viewportRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLButtonElement>());
  const arrowId = useId();
  const showReviewBranch = Boolean(run && !run.workflowId && run.intent.needsPlanning);
  const graph = useMemo(() => positions(run?.tasks ?? [], viewport, showReviewBranch), [run?.tasks, viewport, showReviewBranch]);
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
    const update = () => setViewport(el.clientWidth);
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
  const control = async (command: ControlActionKind) => {
    setWithControl(true);
    try { await onControl?.(run.id, command); } finally { setWithControl(false); }
  };
  const activeReviewer = active && (active.role === "reviewer" || active.role === "verifier");
  const footerText = run.state === "succeeded" ? "今天的协作完成啦" : activeReviewer ? "正在认真复核中…" : active ? "正在认真处理任务…" : runLabels[run.state];
  return <section className="ct-team-flow ct-team-office" aria-label="协作流程" data-testid="workspace-team-flow">
    <header className="ct-team-flow-head">
      <span className="ct-office-lamp"><OfficeClipboard /></span>
      <div className="ct-office-heading">
        <h2>今天的协作</h2>
        <p title={run.objective}>{run.workflowId ? run.teamSnapshot.name : run.objective.includes("优化") ? "项目优化" : "任务协作"}</p>
      </div>
      <div className="ct-office-head-right">
        {runs.length > 1 && <label className="ct-team-flow-history">
          <select aria-label="选择协作记录" value={run.id} onChange={event => onRunChange?.(event.target.value)}>
            {runs.map((item, index) => <option key={item.id} value={item.id}>{index === 0 ? "最近一次" : `记录 ${runs.length - index}`} · {runLabels[item.state]}</option>)}
          </select>
          <ChevronDown size={13} />
        </label>}
      {run.tasks.length > 0 && <div className="ct-office-progress">
        <progress value={done} max={run.tasks.length} aria-label="任务完成进度" />
        <span>{done} / {run.tasks.length} 已完成</span>
      </div>}
      </div>
    </header>
    <div className="ct-team-flow-toolbar">
      <span>{runLabels[run.state]}</span>
      <div>
        {active && <button type="button" aria-label="定位当前任务" title="定位当前任务" onClick={() => moveTo(active.id)}><ArrowDownToLine size={14} /><span>定位当前任务</span></button>}
        {onControl && run.state === "running" && <button type="button" aria-label="暂停协作" title="暂停协作" disabled={withControl} onClick={() => void control("pause")}><Pause size={15} /></button>}
        {onControl && run.state === "paused" && <button type="button" aria-label="继续协作" title="继续协作" disabled={withControl} onClick={() => void control("resume")}><Play size={15} /></button>}
        {onControl && live && run.state !== "cancelling" && <button type="button" aria-label="停止协作" title="停止协作" disabled={withControl} onClick={() => void control("cancel")}><Square size={14} /></button>}
      </div>
    </div>
    {run.tasks.length > 0 ? <div ref={viewportRef} className="ct-team-flow-view">
      {graph.invalid && <p className="ct-team-flow-graph-error">部分任务的依赖关系无效。</p>}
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
            const edgeText = rework ? "需补充" : blocked ? "上游未完成" : review ? "通过" : "";
            const kind = rework ? "revise" : blocked ? "issue" : tone(target.task) === "active" || task?.id === target.task.id ? "active" : "quiet";
            const adjacent = target.row - source.row === 1;
            const routeX = graph.width - 9;
            const d = adjacent ? Math.abs(sx - tx) < 2 ? `M ${sx} ${sy} V ${ty}`
              : `M ${sx} ${sy} C ${sx} ${mid}, ${sx} ${mid}, ${sx + Math.sign(tx - sx) * 24} ${mid} H ${tx - Math.sign(tx - sx) * 16} Q ${tx} ${mid}, ${tx} ${mid + 16} V ${ty}`
              : `M ${sx} ${sy} V ${sy+14} H ${routeX} V ${ty-14} H ${tx} V ${ty}`;
            return <g key={`${dep}→${target.task.id}`}><path className="ct-team-flow-edge" data-tone={kind} d={d} markerEnd={`url(#${arrowId}-${kind})`} />
              {adjacent && blocked && edgeText && <g>
                <rect x={(sx + tx) / 2 - 23} y={mid - 10} width={46} height={20} rx={10} className="ct-office-edge-pill" />
                <text className="ct-team-flow-edge-label" textAnchor="middle" x={(sx + tx) / 2} y={mid + 4}>{edgeText}</text>
              </g>}
            </g>;
          }))}
        </svg>
        {[...graph.nodes.values()].map(({ task: item, x, y, width, height }) => {
          const member = members.get(item.assignment.memberId ?? "");
          const state = reworks.has(item.id) ? "revise" : tone(item);
          const owner = member?.name ?? (item.executorKind === "system" ? "系统" : "待分配");
          const title = member && item.title.startsWith(`${member.name}：`) ? item.title.slice(member.name.length + 1) : item.title;
          const isRework = item.preview || item.id.startsWith("rework-");
          const followsReview = item.dependencies.some(id => {
            const previous = graph.nodes.get(id)?.task;
            return previous?.role === "reviewer" || previous?.role === "verifier";
          });
          const branch = isRework ? "rework" : followsReview ? "pass" : undefined;
          const displayState = item.preview ? "需补充" : state === "active" ? "进行中" : state === "done" ? "完成" : branch === "pass" && item.state === "pending" ? "通过后" : nextTaskState(item, reworks.has(item.id));
          return <button type="button" key={item.id} className="ct-team-flow-node" data-tone={state} data-branch={branch} data-preview={item.preview || undefined} data-compact={width < 250 || undefined} aria-pressed={item.preview ? undefined : task?.id === item.id} aria-disabled={item.preview || undefined}
            aria-label={`${owner} ${item.preview ? "按需安排" : nextTaskState(item, reworks.has(item.id))} ${title}`}
            title={item.preview ? "复核发现缺漏时，系统才会创建这项补充任务。" : undefined}
            ref={el => { if (el) nodeRefs.current.set(item.id, el); else nodeRefs.current.delete(item.id); }}
            style={{ left: x, top: y, width, height }}
            onClick={() => { if (!item.preview) setSelected(task?.id === item.id ? undefined : { runId: run.id, taskId: item.id }); }}>
            <span className="ct-office-avatar" data-agent={member?.agentRef} data-tone={state}>
              {member ? <AgentLogo agentId={member.agentRef} name={member.name} size={32} /> : <Workflow size={26} />}
            </span>
            <span className="ct-office-node-copy">
            <span className="ct-team-flow-node-meta"><span className="ct-team-flow-owner">
              <span>{owner}</span></span>
              <span className="ct-team-flow-node-state">
                {state === "done" || branch === "pass" ? <Check size={13} /> : state === "active" ? <LoaderCircle size={13} /> : state === "issue" || state === "revise" || item.preview ? <CircleAlert size={13} /> : <i />}
                {item.preview ? "需补充" : branch === "pass" && item.state === "pending" ? "通过" : displayState}
              </span>
            </span>
            <strong title={title}>{title}</strong>
            </span>
            {state === "active" && <><span className="ct-office-clip"><OfficeBinderClip /></span><span className="ct-office-sparkles"><OfficeStar /></span></>}
          </button>;
        })}
      </div>}
    </div> : <div className="ct-team-flow-empty" aria-live="polite">
      {run.state === "planning" ? <LoaderCircle size={23} /> : <CircleAlert size={23} />}
      <strong>{runLabels[run.state]}</strong>
      <p>{run.errorMessage ?? "分工和先后顺序确定后，任务会出现在这里。"}</p>
    </div>}
    {task ? <div className="ct-team-flow-detail" key={task.id}>
      <div><strong>{task.title}</strong><span>{task.permission === "readonly" ? "只读" : "可修改"}</span></div>
      <p>{task.blockedReason ?? task.objective}</p>
      {([{ label: "依赖", tasks: upstream }, { label: "后续", tasks: downstream }]).map(({ label, tasks }) => tasks.length > 0 &&
        <div key={label} className="ct-team-flow-links"><span>{label}</span>{tasks.map(t =>
          <button type="button" key={t.id} onClick={() => moveTo(t.id)}>{t.title}<ArrowUpRight size={12} /></button>
        )}</div>
      )}
      {selectedReviewer && upstream.length > 0 && <p>{reworks.has(task.id) ? "本次复核要求补充，请查看后续任务。" : "通过后继续下游任务；发现缺漏时，按任务配置决定是否补充。"}</p>}
      {hasReply?.(run.id, task.id) && <div className="ct-team-flow-links">
        <button type="button" onClick={() => onViewReply?.(run.id, task.id)}>在聊天中查看回复 <ArrowUpRight size={13} /></button>
      </div>}
    </div> : run.errorMessage && run.tasks.length > 0 && <p className="ct-team-flow-graph-error">{run.errorMessage}</p>}
    <footer className="ct-office-footer" aria-live="polite"><OfficeCoffee /><span>{footerText}</span></footer>
  </section>;
}
