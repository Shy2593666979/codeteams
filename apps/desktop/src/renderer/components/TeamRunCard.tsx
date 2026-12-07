import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Hand,
  Loader2,
  MessageSquare,
  Play,
  ShieldCheck,
  Square,
  Users,
} from "lucide-react";
import type {
  ControlActionKind,
  TeamRunSnapshot,
  TeamTaskState,
} from "@codeteams/shared";
import { AgentLogo } from "./AgentLogo";
import { useTr } from "../lib/i18n";

interface TeamRunCardProps {
  run: TeamRunSnapshot;
  onControl: (
    runId: string,
    command: ControlActionKind,
    extra?: { note?: string; taskId?: string; targetAgentRef?: string }
  ) => Promise<void>;
}

function getRunStateMeta(
  tr: (zh: string, en: string) => string
): Record<TeamRunSnapshot["state"], { label: string; badgeClass: string }> {
  return {
    planning: { label: tr("规划中", "Planning"), badgeClass: "bg-[#EEF2FF] text-[#4338CA]" },
    running: { label: tr("协作执行中", "Collaborating"), badgeClass: "bg-[#EFF6FF] text-[#1D4ED8]" },
    waiting_for_input: {
      label: tr("等待确认", "Waiting for approval"),
      badgeClass: "bg-[#FFFBEB] text-[#B45309]",
    },
    pausing: { label: tr("暂停中", "Pausing"), badgeClass: "bg-[#FFFBEB] text-[#B45309]" },
    paused: { label: tr("已暂停", "Paused"), badgeClass: "bg-[#F4F4F5] text-[#52525B]" },
    cancelling: { label: tr("取消中", "Cancelling"), badgeClass: "bg-[#FEF2F2] text-[#B91C1C]" },
    verifying: { label: tr("目标验收中", "Verifying"), badgeClass: "bg-[#ECFDF5] text-[#047857]" },
    succeeded: { label: tr("已验收交付", "Delivered"), badgeClass: "bg-[#ECFDF5] text-[#15803D]" },
    partial: { label: tr("部分完成", "Partially completed"), badgeClass: "bg-[#FFFBEB] text-[#B45309]" },
    failed: { label: tr("执行失败", "Failed"), badgeClass: "bg-[#FEF2F2] text-[#DC2626]" },
    cancelled: { label: tr("已取消", "Cancelled"), badgeClass: "bg-[#F4F4F5] text-[#71717A]" },
  };
}

function getStrategyLabels(
  tr: (zh: string, en: string) => string
): Record<string, string> {
  return {
    direct: tr("直接执行", "Direct execution"),
    fanout: tr("多方独立分析", "Parallel analysis"),
    chain: tr("显式分工协作", "Explicit delegation"),
    review: tr("独立只读审查", "Read-only review"),
    team: tr("目标驱动团队", "Goal-driven team"),
  };
}

function getTaskStateMeta(
  tr: (zh: string, en: string) => string
): Record<TeamTaskState, { label: string; cls: string }> {
  return {
    pending: { label: tr("待依赖", "Pending"), cls: "bg-[#F4F4F5] text-[#71717A]" },
    ready: { label: tr("就绪", "Ready"), cls: "bg-[#F1F5F9] text-[#475569]" },
    running: { label: tr("执行中", "Running"), cls: "bg-[#EFF6FF] text-[#1D4ED8]" },
    submitted: { label: tr("已提交", "Submitted"), cls: "bg-[#EEF2FF] text-[#4338CA]" },
    verifying: { label: tr("验收中", "Verifying"), cls: "bg-[#ECFEFF] text-[#0E7490]" },
    succeeded: { label: tr("已通过", "Passed"), cls: "bg-[#ECFDF5] text-[#15803D]" },
    needs_revision: { label: tr("需返工", "Needs rework"), cls: "bg-[#FFFBEB] text-[#B45309]" },
    blocked: { label: tr("已阻塞", "Blocked"), cls: "bg-[#FFF7ED] text-[#C2410C]" },
    retry_wait: { label: tr("待重试", "Retry pending"), cls: "bg-[#FFFBEB] text-[#B45309]" },
    failed: { label: tr("失败", "Failed"), cls: "bg-[#FEF2F2] text-[#DC2626]" },
    cancelling: { label: tr("取消中", "Cancelling"), cls: "bg-[#FEF2F2] text-[#B91C1C]" },
    cancelled: { label: tr("已取消", "Cancelled"), cls: "bg-[#F4F4F5] text-[#94A3B8]" },
    superseded: { label: tr("已过期", "Superseded"), cls: "bg-[#F4F4F5] text-[#71717A]" },
  };
}

export const TeamRunCard: React.FC<TeamRunCardProps> = ({ run, onControl }) => {
  const tr = useTr();
  const runStateMeta = getRunStateMeta(tr);
  const strategyLabels = getStrategyLabels(tr);
  const taskStateMeta = getTaskStateMeta(tr);
  const [expandedTab, setExpandedTab] = useState<
    "none" | "artifacts" | "verifications" | "bus"
  >("none");
  const [busyCmd, setBusyCmd] = useState<string | null>(null);

  const isActive = [
    "planning",
    "running",
    "waiting_for_input",
    "pausing",
    "verifying",
  ].includes(run.state);
  const [collapsed, setCollapsed] = useState(!isActive);
  const stateMeta = runStateMeta[run.state] ?? runStateMeta.running;
  const memberById = new Map(run.teamSnapshot.members.map((m) => [m.id, m]));
  const taskTitleById = new Map(run.tasks.map((t) => [t.id, t.title]));
  const strategyLabel = strategyLabels[run.intent.strategy] ?? tr("团队协作", "Team collaboration");
  const showStrategyPill = strategyLabel !== run.teamSnapshot.name;

  const trigger = async (cmd: ControlActionKind) => {
    setBusyCmd(cmd);
    try {
      await onControl(run.id, cmd);
    } finally {
      setBusyCmd(null);
    }
  };

  const toggleTab = (tab: "artifacts" | "verifications" | "bus") => {
    setExpandedTab((prev) => (prev === tab ? "none" : tab));
  };

  return (
    <div className="my-2.5 rounded-[14px] border border-[#E2E2E6] bg-white shadow-[0_1px_4px_rgba(24,24,27,0.04)] overflow-hidden">
      {/* Header (click to expand/collapse) */}
      <div
        onClick={() => setCollapsed((v) => !v)}
        className={`px-4 py-2.5 bg-[#FAFBFD] flex flex-wrap items-center justify-between gap-2.5 cursor-pointer select-none hover:bg-[#F4F5F8]/80 transition-colors ${
          collapsed ? "" : "border-b border-slate-900/[0.06]"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-[#94A3B8] shrink-0">
            {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </span>
          <span className="w-6 h-6 rounded-[7px] bg-[#141518] text-white inline-flex items-center justify-center shrink-0">
            <Users size={13} />
          </span>
          <div className="min-w-0 flex items-center gap-2 flex-wrap">
            <span className="text-[13px] font-semibold text-[#141518] truncate">
              {run.teamSnapshot.name}
            </span>
            {showStrategyPill && (
              <span className="px-1.5 py-0.5 rounded bg-slate-900/[0.05] text-[11px] font-medium text-[#52525B]">
                {strategyLabel}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${stateMeta.badgeClass}`}
            >
              {isActive && <Loader2 size={10.5} className="animate-spin" />}
              {run.state === "succeeded" && <CheckCircle2 size={10.5} />}
              {(run.state === "failed" || run.state === "partial") && (
                <AlertCircle size={10.5} />
              )}
              {stateMeta.label}
            </span>
            <span className="text-[11.5px] text-[#71717A]">
              {run.milestones.succeeded}/{run.milestones.total} {tr("已完成", "completed")}
              {run.milestones.blocked > 0 ? tr(` · ${run.milestones.blocked} 项阻塞`, ` · ${run.milestones.blocked} blocked`) : ""}
            </span>
          </div>
        </div>

        {/* Controls */}
        <div
          className="flex items-center gap-1.5 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {isActive && (
            <>
              {run.authorizedScope.allowWrite && (
                <button
                  type="button"
                  disabled={busyCmd !== null}
                  onClick={() => void trigger("takeover")}
                  title={tr("接管工作区并暂停自动写入", "Take over workspace and pause automatic writes")}
                  className="h-7 px-2.5 rounded-[7px] border border-slate-900/[0.09] bg-white text-[11.5px] font-medium text-[#52525B] hover:text-[#141518] hover:bg-[#F4F5F8] inline-flex items-center gap-1 transition disabled:opacity-40"
                >
                  <Hand size={11.5} />
                  <span>{tr("接管", "Take over")}</span>
                </button>
              )}
              <button
                type="button"
                disabled={busyCmd !== null}
                onClick={() => void trigger("cancel")}
                className="h-7 px-2.5 rounded-[7px] border border-[#FECACA] bg-[#FEF2F2] text-[11.5px] font-medium text-[#DC2626] hover:bg-[#FEE2E2] inline-flex items-center gap-1 transition disabled:opacity-40"
              >
                <Square size={10} fill="currentColor" />
                <span>{tr("停止", "Stop")}</span>
              </button>
            </>
          )}
          {run.state === "paused" && (
            <button
              type="button"
              disabled={busyCmd !== null}
              onClick={() => void trigger("resume")}
              className="h-7 px-2.5 rounded-[7px] bg-[#141518] text-white text-[11.5px] font-medium hover:bg-[#27272A] inline-flex items-center gap-1 transition disabled:opacity-40"
            >
              <Play size={11} />
              <span>{tr("继续执行", "Resume")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Body */}
      {!collapsed && (
        <>
          {/* Task Board */}
      {run.tasks.length > 0 && (
        <div className="divide-y divide-slate-900/[0.05]">
          {run.tasks.map((task) => {
            const member = task.assignment.memberId
              ? memberById.get(task.assignment.memberId)
              : undefined;
            const meta = taskStateMeta[task.state] ?? taskStateMeta.pending;
            return (
              <div
                key={task.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3 text-[12.5px]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {task.executorKind === "system" ? (
                    <span className="w-6 h-6 rounded-[6px] bg-[#F1F5F9] text-[#475569] inline-flex items-center justify-center shrink-0">
                      <ShieldCheck size={13} />
                    </span>
                  ) : (
                    <span className="w-6 h-6 rounded-[6px] bg-[#F4F5F8] inline-flex items-center justify-center shrink-0">
                      <AgentLogo
                        agentId={member?.agentRef ?? "codex"}
                        name={member?.name ?? task.role}
                        size={15}
                      />
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold text-[#141518] truncate">
                        {task.title}
                      </span>
                      <span className="text-[11px] text-[#71717A]">
                        · {member?.name ?? (task.executorKind === "system" ? tr("系统", "System") : task.role)}
                      </span>
                      {task.permission === "readonly" && (
                        <span className="px-1.5 py-0 rounded bg-[#EFF6FF] text-[#1D4ED8] text-[10px] font-medium">
                          {tr("只读", "Read-only")}
                        </span>
                      )}
                    </div>
                    {task.blockedReason && (
                      <div className="text-[11.5px] text-[#C2410C] truncate mt-0.5">
                        {task.blockedReason}
                      </div>
                    )}
                    {!task.blockedReason && task.dependencies.length > 0 && (
                      <div className="text-[11px] text-[#94A3B8] truncate">
                        {tr("依赖：", "Depends on: ")}
                        {task.dependencies
                          .map((depId) => taskTitleById.get(depId) ?? depId)
                          .join(tr("、", ", "))}
                      </div>
                    )}
                  </div>
                </div>

                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 inline-flex items-center gap-1 ${meta.cls}`}
                >
                  {task.state === "running" && (
                    <Loader2 size={10} className="animate-spin" />
                  )}
                  {task.state === "pending" && <Clock size={10} />}
                  {meta.label}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Footer Drill-down Tabs: Artifacts / Verifications & Issues / TeamBus */}
      <div className="px-4 py-2 border-t border-slate-900/[0.06] bg-[#FAFBFD] flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => toggleTab("artifacts")}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-[6px] font-medium transition ${
              expandedTab === "artifacts"
                ? "bg-[#141518] text-white"
                : "text-[#52525B] hover:bg-slate-900/[0.06]"
            }`}
          >
            {expandedTab === "artifacts" ? (
              <ChevronDown size={11.5} />
            ) : (
              <ChevronRight size={11.5} />
            )}
            <FileText size={11.5} />
            <span>{tr(`成果 (${run.artifacts.length})`, `Artifacts (${run.artifacts.length})`)}</span>
          </button>

          <button
            type="button"
            onClick={() => toggleTab("verifications")}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-[6px] font-medium transition ${
              expandedTab === "verifications"
                ? "bg-[#141518] text-white"
                : "text-[#52525B] hover:bg-slate-900/[0.06]"
            }`}
          >
            {expandedTab === "verifications" ? (
              <ChevronDown size={11.5} />
            ) : (
              <ChevronRight size={11.5} />
            )}
            <ShieldCheck size={11.5} />
            <span>
              {tr(`验收 (${run.verifications.length})`, `Verifications (${run.verifications.length})`)}
              {run.issues.length > 0 ? tr(` · 缺陷 ${run.issues.length}`, ` · ${run.issues.length} issues`) : ""}
            </span>
          </button>

          <button
            type="button"
            onClick={() => toggleTab("bus")}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-[6px] font-medium transition ${
              expandedTab === "bus"
                ? "bg-[#141518] text-white"
                : "text-[#52525B] hover:bg-slate-900/[0.06]"
            }`}
          >
            {expandedTab === "bus" ? (
              <ChevronDown size={11.5} />
            ) : (
              <ChevronRight size={11.5} />
            )}
            <MessageSquare size={11.5} />
            <span>
              {tr(`协作消息 (${run.messages.length})`, `Messages (${run.messages.length})`)}
              {run.decisions.length > 0 ? tr(` · 决策 ${run.decisions.length}`, ` · ${run.decisions.length} decisions`) : ""}
            </span>
          </button>
        </div>

        <span className="text-[#94A3B8]">
          {tr(`轮次 ${run.usage.totalTurns}/${run.teamSnapshot.policy.maxTurns}`, `Turns ${run.usage.totalTurns}/${run.teamSnapshot.policy.maxTurns}`)}
        </span>
      </div>

      {/* Expanded Details */}
      {expandedTab === "artifacts" && (
        <div className="px-4 py-3 border-t border-slate-900/[0.06] bg-white space-y-2 text-[12px]">
          {run.artifacts.length === 0 ? (
            <div className="text-[#94A3B8]">{tr("暂无已发布的版本化成果。", "No versioned artifacts published yet.")}</div>
          ) : (
            run.artifacts.map((art) => (
              <div
                key={`${art.ref.id}@${art.ref.version}`}
                className="rounded-[8px] border border-slate-900/[0.07] px-3 py-2 flex items-start justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-[#141518]">
                    {art.ref.id}@v{art.ref.version}{" "}
                    <span className="font-sans font-normal text-[#71717A]">
                      ({art.kind})
                    </span>
                  </div>
                  <div className="text-[#52525B] mt-0.5">{art.summary}</div>
                </div>
                <span className="font-mono text-[10.5px] text-[#94A3B8] shrink-0">
                  {art.ref.digest.slice(0, 8)}
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {expandedTab === "verifications" && (
        <div className="px-4 py-3 border-t border-slate-900/[0.06] bg-white space-y-2 text-[12px]">
          {run.verifications.length === 0 && run.issues.length === 0 ? (
            <div className="text-[#94A3B8]">{tr("暂无验收或缺陷记录。", "No verifications or issues recorded yet.")}</div>
          ) : (
            <>
              {run.verifications.map((v) => (
                <div
                  key={v.id}
                  className="rounded-[8px] border border-slate-900/[0.07] px-3 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#141518]">
                      {v.executor === "system_runner" ? tr("系统验证 Runner", "System Verification Runner") : tr("独立审查", "Independent Review")}
                      <span className="font-mono font-normal text-[#71717A] ml-1.5">
                        ({v.snapshotRef})
                      </span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold ${
                        v.verdict === "pass"
                          ? "bg-[#ECFDF5] text-[#15803D]"
                          : v.verdict === "fail"
                            ? "bg-[#FEF2F2] text-[#DC2626]"
                            : "bg-[#F4F4F5] text-[#71717A]"
                      }`}
                    >
                      {v.verdict.toUpperCase()}
                    </span>
                  </div>
                  <div className="text-[#52525B] whitespace-pre-wrap line-clamp-3">
                    {v.summary}
                  </div>
                </div>
              ))}
              {run.issues.map((iss) => (
                <div
                  key={iss.id}
                  className="rounded-[8px] border border-[#FED7AA] bg-[#FFF7ED] px-3 py-2 text-[#9A3412]"
                >
                  <div className="font-semibold">
                    [{iss.id} · {iss.severity} · {iss.state}] {iss.criterion}
                  </div>
                  <div className="mt-0.5">{iss.actual}</div>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {expandedTab === "bus" && (
        <div className="px-4 py-3 border-t border-slate-900/[0.06] bg-white space-y-2 text-[12px]">
          {run.decisions.map((d) => (
            <div
              key={d.id}
              className="rounded-[8px] border border-[#C7D2FE] bg-[#EEF2FF] px-3 py-2 text-[#312E81]"
            >
              <div className="font-semibold">
                [{tr("决策", "Decision")} v{d.version} · {d.authority}] {d.title}
              </div>
              <div className="mt-0.5">{d.rationale}</div>
            </div>
          ))}
          {run.messages.length === 0 && run.decisions.length === 0 ? (
            <div className="text-[#94A3B8]">{tr("暂无成员协作消息或团队决策。", "No team messages or decisions yet.")}</div>
          ) : (
            run.messages.map((m) => (
              <div
                key={m.id}
                className="rounded-[8px] border border-slate-900/[0.07] px-3 py-2"
              >
                <div className="text-[11px] text-[#71717A]">
                  {m.fromMemberId} →{" "}
                  {m.to.channel === "team"
                    ? tr("全队", "All")
                    : m.to.memberId ?? m.to.role ?? tr("成员", "Member")}{" "}
                  · {m.kind} ({m.deliveryState})
                </div>
                <div className="text-[#141518] mt-0.5">{m.body}</div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Delivery Summary or Error Notice */}
      {(run.deliverySummary || run.errorMessage) && (
        <div
          className={`px-4 py-2.5 border-t text-[12px] ${
            run.state === "failed"
              ? "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
              : run.state === "partial"
                ? "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
                : "border-slate-900/[0.06] bg-white text-[#3F3F46]"
          }`}
        >
          {run.errorMessage ?? run.deliverySummary}
        </div>
      )}
        </>
      )}
    </div>
  );
};
