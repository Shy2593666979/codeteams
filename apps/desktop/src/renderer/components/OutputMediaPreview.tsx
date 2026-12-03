import React from "react";
import { useQuery } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import type { WorkspaceOutputFile } from "@codeteams/shared";
import { getBridge, rpc } from "../lib/bridge";

export function OutputMediaPreview({ projectId, path, workspacePath }: { projectId: string; path: string; workspacePath: string }) {
  const external = /^(?:[a-z]:[\\/]|\/)/i.test(path);
  const readFile = async (preview = false) => external
    ? getBridge().readLocalOutputFile!(path, preview)
    : rpc<"projects.outputFile", WorkspaceOutputFile>("projects.outputFile", { projectId, relativePath: path, preview });
  const info = useQuery({ queryKey: ["output-file-info", projectId, path], queryFn: () => readFile(), retry: false });
  const canPreview = Boolean(info.data?.mime && info.data.size <= 8 * 1024 * 1024);
  const preview = useQuery({ queryKey: ["output-file-preview", projectId, path, info.data?.size], queryFn: () => readFile(true), enabled: canPreview, retry: false, gcTime: 30_000 });
  return <div className="ct-output-media-preview flex flex-col justify-center gap-6 min-h-[65vh] p-4">
    {info.isPending || (canPreview && preview.isPending) ? <p className="text-[12px] text-[#737373]">正在读取文件…</p> : info.isError || preview.isError ? <p role="alert" className="text-[12px] text-[#B34444]">{info.error?.message ?? preview.error?.message}</p> :
      preview.data?.dataUri && preview.data.mime?.startsWith("audio/") ? <audio key={path} controls preload="metadata" src={preview.data.dataUri} className="w-full" aria-label={`播放 ${path.split("/").at(-1)}`} /> :
      preview.data?.dataUri && preview.data.mime?.startsWith("image/") ? <img src={preview.data.dataUri} alt={path.split("/").at(-1)} className="max-w-full max-h-[65vh] object-contain mx-auto rounded" /> :
      <p className="text-[12px] text-[#737373]">{info.data && info.data.size > 8 * 1024 * 1024 ? "文件较大，请在本地文件夹中查看。" : "此格式可在本地应用中查看。"}</p>}
    <button type="button" className="inline-flex items-center gap-1.5 text-[12px] text-[#595959] hover:text-[#262626]" onClick={() => void getBridge().openPathInExplorer(external ? path : `${workspacePath.replace(/[\\/]+$/, "")}/${path}`)}><FolderOpen size={14} />在文件夹中查看</button>
  </div>;
}
