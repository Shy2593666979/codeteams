import React, { useState } from "react";
import { useNavigate } from "react-router";
import { useSetAtom } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  GitBranch,
  MessageSquare,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import type { AgentWithStatus, WorkflowRecord } from "@codeteams/shared";
import { rpc } from "../lib/bridge";
import { useTr } from "../lib/i18n";
import { selectedModeAtom, selectedWorkflowIdAtom } from "../store/atoms";
import { AgentLogo } from "../components/AgentLogo";
import {
  buildCodeReviewTeamPreset,
  buildDailyDevTeamPreset,
  getTeamAgentIds,
  getTeamMode,
  isAgentReady,
  summarizeTeamRoles,
  summarizeTeamStrategy,
} from "../lib/team-presets";

export const WorkflowsListPage: React.FC = () => {
  const { t } = useTranslation();
  const tr = useTr();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setSelectedMode = useSetAtom(selectedModeAtom);
  const setSelectedWorkflowId = useSetAtom(selectedWorkflowIdAtom);
  const [creatingPreset, setCreatingPreset] = useState<string | null>(null);

  const { data: workflows = [] } = useQuery<WorkflowRecord[]>({
    queryKey: ["workflows"],
    queryFn: () => rpc("workflows.list", {}),
  });

  const { data: agents = [] } = useQuery<AgentWithStatus[]>({
    queryKey: ["agents"],
    queryFn: () => rpc("agents.list"),
  });

  const agentName = (id: string) => {
    const raw = agents.find((a) => a.id === id)?.name ?? id;
    return raw === "Gemini CLI" ? "Gemini" : raw;
  };

  const handleStartChat = (wfId: string) => {
    setSelectedMode("workflow");
    setSelectedWorkflowId(wfId);
    navigate("/");
  };

  const handleDelete = async (wfId: string) => {
    if (!window.confirm(t("workflow.deleteConfirm"))) return;
    await rpc("workflows.delete", { workflowId: wfId });
    await queryClient.invalidateQueries({ queryKey: ["workflows"] });
  };

  const handleQuickCreatePreset = async (kind: "daily_dev" | "code_review") => {
    const readyAgents = agents.filter(isAgentReady);
    if (readyAgents.length === 0) {
      navigate("/workflows/new");
      return;
    }
    setCreatingPreset(kind);
    try {
      const preset =
        kind === "daily_dev"
          ? buildDailyDevTeamPreset(readyAgents)
          : buildCodeReviewTeamPreset(readyAgents);
      const saved = await rpc<"workflows.save", WorkflowRecord>(
        "workflows.save",
        preset
      );
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      navigate(`/workflows/${saved.id}`);
    } finally {
      setCreatingPreset(null);
    }
  };

  return (
    <div className="ct-page ct-workflows h-full overflow-y-auto bg-[#FAFAFA]">
      <div className="ct-management-content">
        {/* Page Heading */}
        <div className="ct-page-heading pb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[26px] font-bold tracking-[-0.03em] leading-[1.2] text-[#141518]">
              {tr("团队", "Teams")}
            </h1>
            <p className="text-[14px] text-[#71717A] mt-1.5">
              {tr("配置成员与协作方式，在对话中使用团队。", "Configure members and collaboration modes to use teams in chat.")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate("/workflows/new")}
            className="ct-btn-primary inline-flex items-center gap-2 h-[40px] px-5 text-[14px] font-semibold"
          >
            <Plus size={16} strokeWidth={2.2} />
            <span>{tr("创建团队", "Create Team")}</span>
          </button>
        </div>

        {/* Team Cards */}
        {workflows.length === 0 ? (
          <div className="ct-card py-14 px-6 text-center space-y-5">
            <div className="mx-auto w-12 h-12 rounded-[14px] bg-[#F4F4F5] text-[#141518] flex items-center justify-center">
              <Users size={22} />
            </div>
            <div className="space-y-1.5">
              <p className="text-[15px] font-semibold text-[#141518]">
                {tr("还没有配置团队", "No teams configured yet")}
              </p>
              <p className="text-[13.5px] text-[#71717A]">
                {tr(
                  "可以先使用推荐模板一键创建，或从零自定义负责人、成员职责与返工规则。",
                  "Start with a recommended template in one click, or build a custom team with your own lead, member roles, and rework rules."
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={Boolean(creatingPreset)}
                onClick={() => void handleQuickCreatePreset("daily_dev")}
                className="ct-btn-secondary inline-flex items-center gap-2 h-[38px] px-4 text-[13.5px] font-medium"
              >
                <Sparkles size={14} className="text-[#52525B]" />
                <span>
                  {creatingPreset === "daily_dev"
                    ? tr("创建中...", "Creating...")
                    : tr("一键创建：日常开发团队", "Quick Create: Daily Dev Team")}
                </span>
              </button>
              <button
                type="button"
                disabled={Boolean(creatingPreset)}
                onClick={() => void handleQuickCreatePreset("code_review")}
                className="ct-btn-secondary inline-flex items-center gap-2 h-[38px] px-4 text-[13.5px] font-medium"
              >
                <Sparkles size={14} className="text-[#52525B]" />
                <span>
                  {creatingPreset === "code_review"
                    ? tr("创建中...", "Creating...")
                    : tr("一键创建：代码审查团队", "Quick Create: Code Review Team")}
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigate("/workflows/new")}
                className="ct-btn-primary inline-flex items-center gap-2 h-[38px] px-4 text-[13.5px] font-semibold"
              >
                <Plus size={15} />
                <span>{tr("自定义创建", "Custom Team")}</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="space-y-4">
              {workflows.map((wf) => {
                const mode = getTeamMode(wf.definition);
                const roleLine = summarizeTeamRoles(wf.definition, agentName);
                const strategyLine = summarizeTeamStrategy(wf.definition);
                const uniqueAgents = getTeamAgentIds(wf.definition);

                return (
                  <div
                    key={wf.id}
                    className="ct-workflow-row ct-card px-6 py-5 space-y-3.5 hover:shadow-[0_4px_20px_rgba(24,24,27,0.06)] transition"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => navigate(`/workflows/${wf.id}`)}
                            className="text-[18px] font-bold text-[#141518] hover:underline decoration-[#D4D4D8] underline-offset-4 truncate transition text-left"
                          >
                            {wf.name}
                          </button>
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11.5px] font-medium shrink-0 ${
                              mode === "lead_dispatch"
                                ? "bg-[#141518] text-white"
                                : "bg-[#F4F4F5] text-[#52525B]"
                            }`}
                          >
                            {mode === "lead_dispatch" ? (
                              <>
                                <Users size={11} />
                                <span>{tr("负责人调度", "Lead Dispatch")}</span>
                              </>
                            ) : (
                              <>
                                <GitBranch size={11} />
                                <span>{tr("固定流程", "Fixed Flow")}</span>
                              </>
                            )}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-[#F4F4F5] text-[#71717A] text-[11px] font-medium shrink-0 tabular-nums">
                            v{wf.currentVersion}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-[13.5px] text-[#3F3F46] font-medium flex-wrap">
                          <span className="inline-flex items-center -space-x-1 shrink-0">
                            {uniqueAgents.slice(0, 4).map((aid) => (
                              <span
                                key={aid}
                                className="w-[22px] h-[22px] rounded-full bg-white ring-1 ring-slate-900/[0.08] inline-flex items-center justify-center"
                              >
                                <AgentLogo
                                  agentId={aid}
                                  name={agentName(aid)}
                                  size={14}
                                />
                              </span>
                            ))}
                          </span>
                          <span>{roleLine}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                      <p className="text-[13.5px] text-[#71717A] leading-[1.55] min-w-0">
                        {strategyLine}
                      </p>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => navigate(`/workflows/${wf.id}`)}
                          className="ct-btn-secondary inline-flex items-center gap-1.5 h-[36px] px-3.5 text-[13.5px] font-medium"
                        >
                          <Pencil size={13.5} strokeWidth={1.8} />
                          <span>{tr("编辑", "Edit")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStartChat(wf.id)}
                          className="ct-btn-primary inline-flex items-center gap-1.5 h-[36px] px-4 text-[13.5px] font-semibold"
                        >
                          <MessageSquare size={13.5} strokeWidth={2} />
                          <span>{tr("开始对话", "Start Chat")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(wf.id)}
                          className="ct-btn-secondary w-[36px] h-[36px] inline-flex items-center justify-center text-[#71717A] hover:text-[#DC2626] hover:border-[#FECACA] hover:bg-[#FEF2F2]"
                          aria-label={tr("删除团队", "Delete team")}
                          title={tr("删除团队", "Delete team")}
                        >
                          <Trash2 size={14.5} strokeWidth={1.8} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Quick-start presets footer strip */}
            <div className="pt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-900/[0.06] mt-6">
              <p className="text-[13px] text-[#71717A]">
                {tr(
                  "团队配置是长期模板；在对话中选择团队后，负责人会根据你的具体需求安排本次任务。",
                  "Teams are reusable templates; select a team in chat and the lead will plan the run for your specific request."
                )}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(creatingPreset)}
                  onClick={() => void handleQuickCreatePreset("daily_dev")}
                  className="px-3 py-1.5 rounded-[8px] border border-slate-900/[0.08] bg-white text-[12.5px] font-medium text-[#52525B] hover:text-[#141518] hover:border-slate-900/[0.16] transition"
                >
                  {tr("+ 套用「日常开发团队」", "+ Use Daily Dev Team")}
                </button>
                <button
                  type="button"
                  disabled={Boolean(creatingPreset)}
                  onClick={() => void handleQuickCreatePreset("code_review")}
                  className="px-3 py-1.5 rounded-[8px] border border-slate-900/[0.08] bg-white text-[12.5px] font-medium text-[#52525B] hover:text-[#141518] hover:border-slate-900/[0.16] transition"
                >
                  {tr("+ 套用「代码审查团队」", "+ Use Code Review Team")}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
