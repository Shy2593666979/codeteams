import { WorkspaceIcon } from "./WorkspaceIcon";
import React from "react";
import { ArrowUpRight } from "lucide-react";
import type { InspectorDrawerTab } from "./WorkspaceInspectorDrawer";

const entries = [
  { tab: "files", label: "查看文件夹", description: "浏览项目目录与文件" },
  { tab: "terminal", label: "打开终端", description: "在项目目录运行命令" },
  { tab: "diff", label: "查看差异", description: "检查工作区中的代码修改" },
  { tab: "outputs", label: "查看产物", description: "预览生成的图片、音频与文档" },
] as const;

export function WorkspaceNewTab({ onSelect, hasTeamFlow }: { onSelect: (tab: InspectorDrawerTab) => void; hasTeamFlow?: boolean }) {
  const visibleEntries = hasTeamFlow ? [...entries, { tab: "team", label: "查看协作流程", description: "跟踪各成员的任务和进度" } as const] : entries;
  return <section className="ct-workspace-new-page" aria-label="新标签页">
    <div className="ct-workspace-new-inner">
      <div className="ct-workspace-new-mark"><WorkspaceIcon kind="new" size={30} /></div>
      <h2>打开工作区</h2>
      <p>选择一项，继续当前项目的工作。</p>
      <div className="ct-workspace-new-actions">
        {visibleEntries.map(({ tab, label, description }) => <button key={tab} type="button" aria-label={label} onClick={() => onSelect(tab)}>
          <span className="ct-workspace-entry-icon"><WorkspaceIcon kind={tab} size={25} /></span>
          <span className="ct-workspace-entry-copy"><strong>{label}</strong><small>{description}</small></span>
          <ArrowUpRight size={15} strokeWidth={1.6} className="ct-workspace-entry-arrow" aria-hidden="true" />
        </button>)}
      </div>
    </div>
  </section>;
}
