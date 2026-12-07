import { WorkspaceIcon } from "./WorkspaceIcon";
import React from "react";
import { ArrowUpRight } from "lucide-react";
import type { InspectorDrawerTab } from "./WorkspaceInspectorDrawer";
import { useTr } from "../lib/i18n";

export function WorkspaceNewTab({ onSelect, hasTeamFlow }: { onSelect: (tab: InspectorDrawerTab) => void; hasTeamFlow?: boolean }) {
  const tr = useTr();
  const entries = [
    { tab: "files", label: tr("查看文件夹", "Browse Files"), description: tr("浏览项目目录与文件", "Browse project folders and files") },
    { tab: "terminal", label: tr("打开终端", "Open Terminal"), description: tr("在项目目录运行命令", "Run commands in the project directory") },
    { tab: "diff", label: tr("查看差异", "View Diff"), description: tr("检查工作区中的代码修改", "Inspect code changes in the workspace") },
    { tab: "outputs", label: tr("查看产物", "View Outputs"), description: tr("预览生成的图片、音频与文档", "Preview generated images, audio, and documents") },
  ] as const;
  const visibleEntries = hasTeamFlow ? [...entries, { tab: "team", label: tr("查看协作流程", "View Team Flow"), description: tr("跟踪各成员的任务和进度", "Track each member's tasks and progress") } as const] : entries;
  return <section className="ct-workspace-new-page" aria-label={tr("新标签页", "New tab")}>
    <div className="ct-workspace-new-inner">
      <div className="ct-workspace-new-mark"><WorkspaceIcon kind="new" size={30} /></div>
      <h2>{tr("打开工作区", "Open Workspace")}</h2>
      <p>{tr("选择一项，继续当前项目的工作。", "Choose an option to continue working on this project.")}</p>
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
