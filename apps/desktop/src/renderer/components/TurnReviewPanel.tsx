import React from "react";
import { FileText, ArrowLeft } from "lucide-react";
import type { TurnReview } from "../lib/turn-output";
import { InlineDiffList } from "./InlineDiffView";

export function TurnReviewPanel({ review, onOpenFile, onClose }: { review: TurnReview; onOpenFile: (path: string) => void; onClose: () => void }) {
  return <div className="ct-turn-review-panel flex-1 min-h-0 overflow-auto px-3 py-3">
    <div className="flex items-center justify-between gap-2 pb-3 text-[12px] text-[#595959]"><span>本轮修改 · {review.files.length} 个文件</span><button type="button" onClick={onClose} className="inline-flex items-center gap-1 hover:text-[#262626]"><ArrowLeft size={13} />工作区差异</button></div>
    <div className="space-y-4">{review.files.map(file => <section key={file.path}>
      <button type="button" className="mb-2 flex items-center gap-2 text-[12px] text-[#404040]" onClick={() => onOpenFile(file.path)} title={`打开 ${file.path}`}><FileText size={13} /><span className="break-all text-left">{file.path}</span></button>
      {file.diffs.length ? <InlineDiffList diffs={file.diffs} maxHeightClass="max-h-[500px]" /> : <p className="rounded-lg border border-[#E3E3E3] bg-[#F7F7F7] p-3 text-[12px] text-[#737373]">工具已记录本轮编辑，但未提供完整 diff。可点击文件名查看当前内容。</p>}
    </section>)}</div>
  </div>;
}
