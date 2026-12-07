import React from "react";
import { AlertTriangle, Check, Shield, Users, X } from "lucide-react";
import type { ExecutionPreview } from "@codeteams/shared";
import { AgentLogo } from "./AgentLogo";
import { useTr } from "../lib/i18n";

interface TeamPreviewCardProps {
  preview: ExecutionPreview;
  submitting?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const TeamPreviewCard: React.FC<TeamPreviewCardProps> = ({
  preview,
  submitting,
  onConfirm,
  onCancel,
}) => {
  const tr = useTr();
  return (
    <div className="mb-3 rounded-[14px] border border-slate-900/[0.12] bg-white shadow-[0_6px_22px_rgba(15,23,42,0.08)] overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-900/[0.06] bg-[#FAFBFD] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-[7px] bg-[#141518] text-white inline-flex items-center justify-center shrink-0">
            <Users size={13} />
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-bold text-[#141518] truncate">
              {tr(`执行预览：${preview.teamName}`, `Execution Preview: ${preview.teamName}`)}
            </div>
            <div className="text-[11.5px] text-[#71717A] truncate">
              {preview.summary}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onCancel}
          aria-label={tr("关闭执行预览", "Close execution preview")}
          className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center text-[#94A3B8] hover:text-[#141518] hover:bg-slate-900/[0.05] transition"
        >
          <X size={13.5} />
        </button>
      </div>

      <div className="px-4 py-3 space-y-2.5">
        {preview.warnings.length > 0 && (
          <div className="rounded-[9px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] flex items-start gap-2">
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              {preview.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          {preview.tasks.map((task, idx) => (
            <div
              key={task.id}
              className="flex items-center justify-between gap-2 rounded-[9px] border border-slate-900/[0.07] bg-[#FAFBFD] px-3 py-2 text-[12.5px]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[11px] font-mono text-[#94A3B8] w-4 shrink-0">
                  {idx + 1}.
                </span>
                {task.agentRef && (
                  <AgentLogo
                    agentId={task.agentRef}
                    name={task.agentRef}
                    size={15}
                  />
                )}
                <span className="font-medium text-[#141518] truncate">
                  {task.title}
                </span>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium shrink-0 ${
                  task.permission === "readonly"
                    ? "bg-[#EFF6FF] text-[#1D4ED8]"
                    : "bg-[#ECFDF5] text-[#047857]"
                }`}
              >
                <Shield size={10} />
                {task.permission === "readonly"
                  ? tr("只读", "Read-only")
                  : tr("允许修改", "Can edit")}
              </span>
            </div>
          ))}
        </div>

        <div className="pt-1 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="ct-btn-secondary h-8 px-3 text-[12.5px] font-medium"
          >
            {tr("取消", "Cancel")}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={onConfirm}
            className="ct-btn-primary h-8 px-3.5 text-[12.5px] font-semibold inline-flex items-center gap-1.5"
          >
            <Check size={13} />
            <span>
              {submitting
                ? tr("启动中...", "Starting...")
                : tr("确认并启动协作", "Confirm & Start")}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
