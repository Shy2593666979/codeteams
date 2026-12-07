import React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronRight,
  FileArchive,
  FileText,
  Film,
  Image as ImageIcon,
  Music2,
} from "lucide-react";
import type { TurnSegment, WorkspaceOutputFile } from "@codeteams/shared";
import { getBridge, rpc } from "../lib/bridge";
import { tr as trStatic, useTr } from "../lib/i18n";
import {
  collectTurnChanges,
  collectTurnOutputAssets,
  isOutputAsset,
  isPreviewableImageAsset,
  type TurnFileChange,
  type TurnOutputAsset,
} from "../lib/turn-output";

function formatSize(size: number) {
  if (size < 1024) return `${size} B`;
  return size < 1024 * 1024
    ? `${(size / 1024).toFixed(1)} KB`
    : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function resolveFullAssetPath(
  asset: TurnOutputAsset,
  workspacePath?: string
): string {
  if (asset.scope === "external") return asset.path;
  if (!workspacePath) return asset.path;
  return `${workspacePath.replace(/[\\/]+$/, "")}/${asset.path}`;
}

function OutputFileCard({
  asset,
  projectId,
  workspacePath,
  onOpenFile,
  onPreviewImage,
}: {
  asset: TurnOutputAsset;
  projectId?: string;
  workspacePath?: string;
  onOpenFile: (path: string) => void;
  onPreviewImage?: (image: {
    src: string;
    name: string;
    localPath?: string;
  }) => void;
}) {
  const tr = useTr();
  const file = useQuery<{ size: number; mime: string | null }>({
    queryKey: ["output-file-info", asset.scope, projectId ?? "", asset.path],
    queryFn: async () => {
      if (asset.scope === "workspace") {
        const res = await rpc<"projects.outputFile", WorkspaceOutputFile>(
          "projects.outputFile",
          { projectId: projectId!, relativePath: asset.path }
        );
        return { size: res.size, mime: res.mime };
      }
      const bridge = getBridge();
      if (!bridge.readLocalOutputFile) {
        throw new Error(trStatic("当前客户端主进程尚未加载本地输出预览，请重启应用。", "Local output preview is not loaded in the desktop main process. Please restart the app."));
      }
      const res = await bridge.readLocalOutputFile(asset.path, false);
      return { size: res.size, mime: res.mime };
    },
    enabled: asset.scope === "external" ? true : Boolean(projectId),
    retry: false,
  });

  const audio = /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(asset.path);
  const image = /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(asset.path);
  const Icon = audio
    ? Music2
    : image
      ? ImageIcon
      : /\.(mp4|mov|webm)$/i.test(asset.path)
        ? Film
        : /\.(zip|7z|tar|gz)$/i.test(asset.path)
          ? FileArchive
          : FileText;

  const handleOpen = async () => {
    onOpenFile(asset.path);
  };

  return (
    <button
      type="button"
      className="ct-output-file-card"
      onClick={() => void handleOpen()}
      title={asset.path}
    >
      <span className={`ct-output-file-icon ${audio ? "is-audio" : ""}`}>
        <Icon size={19} strokeWidth={1.8} />
      </span>
      <span className="min-w-0">
        <span className="ct-output-file-name">{asset.name}</span>
        <span className="ct-output-file-size">
          {file.data
            ? formatSize(file.data.size)
            : file.isError
              ? tr("文件不可用 · 点击查看", "File unavailable · Click to view")
              : tr("读取文件信息…", "Loading file info…")}
        </span>
      </span>
    </button>
  );
}

export function TurnEditedFiles({
  segments,
  fallbackText,
  workspacePath,
  projectId,
  onOpenFile,
  onReview,
  onPreviewImage,
}: {
  segments: TurnSegment[];
  fallbackText?: string;
  workspacePath?: string;
  projectId?: string;
  onOpenFile: (path: string) => void;
  onReview?: (files: TurnFileChange[]) => void;
  onPreviewImage?: (image: {
    src: string;
    name: string;
    localPath?: string;
  }) => void;
}) {
  const tr = useTr();
  const assets = collectTurnOutputAssets(segments, workspacePath, fallbackText);
  const code = collectTurnChanges(segments, workspacePath).filter(
    (file) => !isOutputAsset(file.path)
  );
  if (!assets.length && !code.length) return null;

  const hasStats = code.some((file) => file.diffs.length);
  const incomplete = code.some((file) => !file.diffs.length || file.approximate);
  const added = code.reduce((sum, file) => sum + file.added, 0);
  const removed = code.reduce((sum, file) => sum + file.removed, 0);

  return (
    <div className="ct-turn-edited-files space-y-3 mt-3">
      {assets.length > 0 && (
        <div className="ct-output-file-grid">
          {assets.map((asset) => (
            <OutputFileCard
              key={`${asset.scope}:${asset.path}`}
              asset={asset}
              projectId={projectId}
              workspacePath={workspacePath}
              onOpenFile={onOpenFile}
              onPreviewImage={onPreviewImage}
            />
          ))}
        </div>
      )}
      {code.length > 0 && (
        <div className="ct-turn-change-summary">
          <button
            type="button"
            className="ct-turn-change-main"
            onClick={() =>
              onReview ? onReview(code) : onOpenFile(code[0]!.path)
            }
            aria-label={tr(`查看本轮 ${code.length} 个文件的修改`, `View changes to ${code.length} ${code.length === 1 ? "file" : "files"} in this turn`)}
          >
            <span>{tr(`${code.length} 个文件已修改`, `${code.length} ${code.length === 1 ? "file" : "files"} modified`)}</span>
            {hasStats && (
              <span
                className="ct-turn-line-stats"
                title={
                  incomplete
                    ? tr("仅统计已记录的 diff，部分文件未提供完整差异。多个不连续的编辑片段按累计行数统计。", "Counts only recorded diffs; some files did not provide a full diff. Multiple non-contiguous edits are summed cumulatively.")
                    : tr("来自本轮工具记录的 diff；连续快照合并为净改动，不连续编辑片段按累计行数统计。", "From diffs recorded by tools in this turn; consecutive snapshots are merged into net changes, while non-contiguous edits are summed.")
                }
              >
                {incomplete && <span>≈ </span>}
                <span className="is-added">+{added}</span>
                <span className="is-removed">−{removed}</span>
              </span>
            )}
            <ChevronRight size={13} />
          </button>
          <button
            type="button"
            className="ct-turn-review-button"
            onClick={() =>
              onReview ? onReview(code) : onOpenFile(code[0]!.path)
            }
          >
            <FileText size={13} />
            Review
          </button>
        </div>
      )}
    </div>
  );
}
