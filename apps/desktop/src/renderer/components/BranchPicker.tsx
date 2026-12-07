import React, { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, GitBranch, Loader2, Search } from "lucide-react";
import type { WorkspaceBranchList, WorkspaceStatus } from "@codeteams/shared";
import { rpc } from "../lib/bridge";
import { useTr } from "../lib/i18n";

export function BranchPicker({ projectId, currentBranch, busy }: {
  projectId: string;
  currentBranch: string | null;
  busy: boolean;
}) {
  const tr = useTr();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialogId = useId();
  const queryClient = useQueryClient();
  const branches = useQuery({
    queryKey: ["workspace-branches", projectId],
    queryFn: () => rpc<"projects.branches", WorkspaceBranchList>("projects.branches", { projectId }),
    enabled: open,
    staleTime: 0,
  });
  const switching = useMutation({
    mutationFn: (branch: string) => rpc<"projects.switchBranch", WorkspaceStatus>("projects.switchBranch", { projectId, branch }),
    onSuccess: async (status) => {
      queryClient.setQueryData(["workspace", projectId], status);
      await Promise.all(["workspace", "workspace-branches", "project", "projects", "workspace-tree", "workspace-file", "workspace-diff", "workspace-search"].map(key =>
        queryClient.invalidateQueries({ queryKey: key === "projects" ? [key] : [key, projectId] })
      ));
      setOpen(false);
      trigger.current?.focus();
    },
  });
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const current = branches.data?.currentBranch ?? currentBranch;
  const filtered = branches.data?.branches.filter(branch => branch.toLowerCase().includes(search.toLowerCase())) ?? [];
  return <div className="ct-branch-picker relative" ref={root}>
    <button ref={trigger} type="button" aria-label={tr("切换分支", "Switch branch")} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined}
      className="inline-flex max-w-52 items-center gap-1.5 rounded-md px-2 py-1 hover:bg-[#F4F4F5] hover:text-[#18181B] transition"
      title={tr(`当前分支：${currentBranch ?? "分离 HEAD"}`, `Current branch: ${currentBranch ?? "Detached HEAD"}`)}
      onClick={() => { if (!open) { setSearch(""); switching.reset(); } setOpen(!open); }}>
      <GitBranch size={15} /><span className="truncate font-mono">{currentBranch ?? "HEAD"}</span><ChevronDown size={13} />
    </button>
    {open && <div id={dialogId} role="dialog" aria-label={tr("切换 Git 分支", "Switch Git branch")}
      className="absolute right-0 bottom-full mb-2 z-50 w-72 max-w-[80vw] rounded-xl border border-[#E4E4E7] bg-white shadow-lg text-[13px] text-[#27272A] overflow-hidden select-text">
      <div className="px-3 pt-3 pb-2 font-medium">{tr("切换本地分支", "Switch Local Branch")}</div>
      <label className="mx-2 mb-2 flex items-center gap-2 rounded-md border border-[#E4E4E7] px-2 py-1.5">
        <Search size={13} className="text-[#A1A1AA]" />
        <input autoFocus aria-label={tr("搜索分支", "Search branches")} value={search} onChange={event => setSearch(event.target.value)} placeholder={tr("搜索分支…", "Search branches…")} className="min-w-0 w-full bg-transparent outline-none" />
      </label>
      <div className="max-h-56 overflow-y-auto px-1 pb-1">
        {branches.isPending ? <p role="status" className="p-2 text-[#71717A]">{tr("正在读取分支…", "Loading branches…")}</p> : branches.isError ?
          <div role="alert" className="p-2 text-red-600">{tr("读取分支失败。", "Failed to load branches.")}<button type="button" className="underline" onClick={() => void branches.refetch()}>{tr("重试", "Retry")}</button></div> :
          filtered.length ? filtered.map(branch => <button key={branch} type="button" disabled={branch === current || busy || switching.isPending}
            aria-label={tr(`切换到分支 ${branch}`, `Switch to branch ${branch}`)} aria-current={branch === current ? "true" : undefined}
            onClick={() => switching.mutate(branch)} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-[#F4F4F5] disabled:hover:bg-transparent disabled:cursor-default">
            <GitBranch size={13} className="shrink-0 text-[#71717A]" /><span className="min-w-0 flex-1 truncate font-mono" title={branch}>{branch}</span>
            {switching.isPending && switching.variables === branch ? <Loader2 size={13} className="animate-spin" /> : branch === current ? <Check size={13} /> : null}
          </button>) : <p className="p-2 text-[#71717A]">{tr("没有匹配的本地分支", "No matching local branches")}</p>}
      </div>
      {busy && <p className="border-t border-[#E4E4E7] px-3 py-2 text-[#71717A]">{tr("任务执行中，完成或停止后可切换。", "A task is running. Finish or stop it before switching branches.")}</p>}
      {switching.isError && <p role="alert" className="border-t border-[#E4E4E7] px-3 py-2 text-red-600 break-words">{switching.error.message}</p>}
    </div>}
  </div>;
}
