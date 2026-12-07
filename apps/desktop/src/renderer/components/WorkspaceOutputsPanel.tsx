import React, { useMemo, useState } from "react";
import { Search, FolderOpen } from "lucide-react";
import { FileTypeIconBox } from "./FileTypeIcon";
import { getBridge } from "../lib/bridge";
import { useTr } from "../lib/i18n";
import type { TurnOutputAsset } from "../lib/turn-output";

export function WorkspaceOutputsPanel({ assets, onOpen }: { assets: TurnOutputAsset[]; onOpen: (path: string) => void }) {
  const tr = useTr();
  const [query, setQuery] = useState("");
  const files = useMemo(() => {
    const unique = new Map<string, TurnOutputAsset>();
    for (const asset of assets) {
      const key = `${asset.scope}:${asset.path}`;
      unique.delete(key);
      unique.set(key, asset);
    }
    return [...unique.values()].reverse();
  }, [assets]);
  const filtered = files.filter(file => file.path.toLowerCase().includes(query.toLowerCase().trim()));
  return <section className="flex-1 min-h-0 flex flex-col" aria-label={tr("会话产物", "Session outputs")}>
    <div className="px-3 py-3 space-y-3 border-b border-black/[0.06]">
      <div className="flex items-center justify-between text-[13px] font-medium"><span>{tr("会话产物", "Session Outputs")}</span><span className="text-[#737373] tabular-nums">{files.length}</span></div>
      <label className="flex items-center gap-2 rounded-md border border-black/10 px-2 h-8 text-[#737373]"><Search size={14} /><input aria-label={tr("搜索产物", "Search outputs")} placeholder={tr("搜索文件…", "Search files…")} value={query} onChange={e => setQuery(e.target.value)} className="min-w-0 w-full bg-transparent text-[13px] outline-none" /></label>
    </div>
    <div className="flex-1 overflow-y-auto p-2">
      {filtered.map(file => <button key={`${file.scope}:${file.path}`} type="button" title={file.path} className="w-full flex items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-[#f3f3f3] focus-visible:bg-[#f3f3f3]" onClick={() => onOpen(file.path)}>
        <FileTypeIconBox name={file.name} boxClassName="w-6 h-6" iconSize={17} />
        <span className="truncate text-[13px] text-[#262626]">{file.name}</span>
        {file.scope === "external" && <FolderOpen size={13} className="ml-auto shrink-0 text-[#737373]" />}
      </button>)}
      {filtered.length === 0 && <p className="px-3 py-8 text-center text-[13px] leading-6 text-[#737373]">{query ? tr("没有匹配的产物", "No matching outputs") : tr("暂无产物。会话中生成或分享的音频、图片、文档和压缩包会显示在这里。", "No outputs yet. Audio, images, documents, and archives generated or shared in this session will appear here.")}</p>}
    </div>
  </section>;
}
