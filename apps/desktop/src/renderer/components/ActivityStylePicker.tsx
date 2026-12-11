import React, { useState } from "react";
import { Check } from "lucide-react";
import type { TurnToolSegment } from "@codeteams/shared";
import { InlineActivityDisclosure, InlineThoughtCard } from "./AcpActivityPanel";
import { ACTIVITY_STYLES, ActivityStylePreviewContext, applyActivityStyle, useActivityStyle, type ActivityStyle } from "../lib/activity-style";
import { rpc } from "../lib/bridge";
import { useTr } from "../lib/i18n";

function tools(count: number, read = false): TurnToolSegment[] {
  return Array.from({ length: count }, (_, index) => ({
    type: "tool", toolCallId: `preview-${index}`, title: read && index === count - 1 ? "README.md" : "Get-Location",
    kind: read && index === count - 1 ? "read" : "execute", status: "completed", locations: [],
    rawInputPreview: read && index === count - 1 ? "README.md" : "Get-Location", rawOutputPreview: null, contentPreview: null,
  }));
}
const firstTools = tools(1);
const secondTools = tools(5, true);

export function ActivityStylePicker() {
  const tr = useTr();
  const selected = useActivityStyle();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const labels = {
    plain: [tr("简洁文字", "Plain text"), tr("留白舒展，字体与正文一致", "Open spacing with the body typeface")],
    label: [tr("浅底标签", "Soft labels"), tr("清晰文字，浅底紧凑收纳", "Readable type on a compact, subtle surface")],
    flow: [tr("细线流程", "Fine timeline"), tr("细线串联，步骤层次更清楚", "A fine line connects the steps")],
    terminal: [tr("终端等宽", "Terminal type"), tr("等宽字体，命令记录更利落", "Monospaced type for crisp command records")],
  };
  const choose = async (style: ActivityStyle) => {
    const previous = selected;
    setSaving(true); setError(""); applyActivityStyle(style);
    try { await rpc("settings.set", { key: "chatActivityStyle", value: style }); }
    catch (e) { applyActivityStyle(previous); setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };

  return <section className="ct-activity-style-picker" aria-label={tr("工具与思考样式", "Tool and thought styles")}>
    <div className="ct-activity-style-heading">
      <h2>{tr("工具与思考样式", "Tool and thought styles")}</h2>
      <p>{tr("同一段记录，四种样式。点击名称应用，也可以展开预览。", "The same records in four styles. Select a name to apply, or expand a preview.")}</p>
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="ct-activity-style-grid">{ACTIVITY_STYLES.map(style => <article className="ct-activity-style-option" key={style} data-selected={selected === style || undefined}>
      <button type="button" className="ct-activity-style-select" aria-label={labels[style][0]} aria-pressed={selected === style} disabled={saving} onClick={() => void choose(style)}>
        <span><strong>{labels[style][0]}</strong><small>{labels[style][1]}</small></span>
        <span className="ct-activity-style-check" aria-hidden="true">{selected === style && <Check size={14} />}</span>
      </button>
      <ActivityStylePreviewContext.Provider value={style}>
        <div className="ct-activity-style-demo">
          <p>{tr("我先查看当前目录，再核对会话记录。", "I’ll check this directory, then review its sessions.")}</p>
          <InlineActivityDisclosure segments={firstTools} />
          <InlineThoughtCard segment={{ type: "thought", text: tr("核对工作区路径和会话来源，分别统计。", "Check the workspace and session sources separately.") }} />
          <p>{tr("继续检查本地会话记录。", "Continue checking local session records.")}</p>
          <InlineActivityDisclosure segments={secondTools} />
        </div>
      </ActivityStylePreviewContext.Provider>
    </article>)}</div>
  </section>;
}
