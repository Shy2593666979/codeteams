import React, { useEffect, useId, useMemo, useState } from "react";
import { Check, Code2, Copy, Eye } from "lucide-react";
import { useTr } from "../lib/i18n";

import { readDiagramSize, writeDiagramSize, type DiagramSize } from "../lib/mermaid-layout-cache";

type RenderedDiagram = { svg: string; renderId: string; size?: DiagramSize };
const renderedDiagrams = new Map<string, RenderedDiagram>();
let renderSequence = 0;

let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      const m = mod.default;
      m.initialize({
        startOnLoad: false,
        suppressErrorRendering: true,
        securityLevel: "strict",
        theme: "base",
        flowchart: {
          curve: "basis",
          padding: 14,
          nodeSpacing: 36,
          rankSpacing: 46,
          htmlLabels: true,
        },
        themeVariables: {
          fontFamily: 'Inter, "Noto Sans SC", "Microsoft YaHei UI", sans-serif',
          fontSize: "13.5px",
          primaryColor: "#f8fafc",
          primaryTextColor: "#141518",
          primaryBorderColor: "#d4d4d8",
          lineColor: "#71717a",
          secondaryColor: "#f4f4f5",
          tertiaryColor: "#ffffff",
          edgeLabelBackground: "#ffffff",
          clusterBkg: "#fafafa",
          clusterBorder: "#e4e4e7",
        },
      });
      return m;
    });
  }
  return mermaidPromise;
}

export const MermaidDiagramBlock: React.FC<{
  code: string;
  streaming?: boolean;
}> = ({ code, streaming = false }) => {
  const tr = useTr();
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const trimmed = code.trim();
  const cached = useMemo(() => renderedDiagrams.get(trimmed), [trimmed]);
  const savedSize = useMemo(() => cached?.size ?? readDiagramSize(trimmed), [trimmed, cached]);
  const [result, setResult] = useState<{ code: string; diagram: RenderedDiagram } | null>(null);
  const [failedCode, setFailedCode] = useState<string | null>(null);
  const diagram = result?.code === trimmed ? result.diagram : cached;
  const svg = diagram?.svg.replaceAll(diagram.renderId, `ct-mermaid-view-${reactId}`);
  const size = diagram?.size ?? savedSize;
  const [viewMode, setViewMode] = useState<"diagram" | "source">("diagram");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // Wait until streaming finishes so the block never flickers back and forth
    // between partial source and rendered SVG on every token chunk.
    if (streaming) {
      return;
    }
    if (!trimmed) return;
    const existing = renderedDiagrams.get(trimmed);
    if (existing) {
      setResult({ code: trimmed, diagram: existing });
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        await document.fonts.ready;
        if (cancelled) return;
        const renderId = `ct-mermaid-${reactId}-${++renderSequence}`;
        const { svg: rendered } = await mermaid.render(renderId, trimmed);
        const element = new DOMParser().parseFromString(rendered, "image/svg+xml").documentElement;
        const viewBox = element.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
        const size = viewBox?.length === 4 && viewBox[2]! > 0 && viewBox[3]! > 0
          ? { width: viewBox[2]!, height: viewBox[3]! } : undefined;
        const diagram = { svg: rendered, renderId, size };
        renderedDiagrams.set(trimmed, diagram);
        if (renderedDiagrams.size > 64) renderedDiagrams.delete(renderedDiagrams.keys().next().value!);
        if (size) writeDiagramSize(trimmed, size);
        if (!cancelled) setResult({ code: trimmed, diagram });
      } catch {
        if (!cancelled) setFailedCode(trimmed);

      }
    })();

    return () => {
      cancelled = true;
    };
  }, [trimmed, streaming, reactId]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const showSource = streaming || viewMode === "source" || failedCode === trimmed;
  const loading = !showSource && !svg;

  return (
    <div className="ct-mermaid my-3.5 rounded-[13px] overflow-hidden bg-[#F7F7F8] border border-[#E4E4E7] shadow-[0_2px_10px_rgba(39,39,42,0.04)]">
      <div className="h-[36px] px-4 bg-[#EFEFF1] border-b border-[#E4E4E7]/80 flex items-center justify-between text-[12px] font-semibold text-[#27272A]">
        <div className="flex items-center gap-2">
          <span>mermaid</span>
          {streaming && (
            <span className="text-[11px] font-normal text-[#71717A]">
              {tr("生成中...", "Generating...")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 -mr-1.5">
          {!streaming && svg && (
            <button
              type="button"
              onClick={() =>
                setViewMode((v) => (v === "diagram" ? "source" : "diagram"))
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] font-medium text-[#52525B] hover:text-[#141518] hover:bg-white/60 transition"
            >
              {viewMode === "diagram" ? (
                <>
                  <Code2 size={13} />
                  <span>{tr("源码", "Source")}</span>
                </>
              ) : (
                <>
                  <Eye size={13} />
                  <span>{tr("图表", "Diagram")}</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            aria-label={tr("复制代码", "Copy code")}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[6px] font-medium text-[#27272A] hover:text-[#18181B] hover:bg-white/60 transition"
          >
            {copied ? (
              <>
                <Check size={13} className="text-[#059669]" />
                <span className="text-[#059669]">{tr("已复制", "Copied")}</span>
              </>
            ) : (
              <>
                <Copy size={13} />
                <span>{tr("复制", "Copy")}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {showSource ? (
        <pre className="p-4 overflow-x-auto text-[14px] leading-[1.7] font-mono text-[#27272A]">
          <code>{code}</code>
        </pre>
      ) : (
        <div className="p-5 bg-white overflow-x-auto flex justify-center" aria-busy={loading}>
          <div
            className="ct-mermaid-viewport relative shrink-0 [&_svg]:block [&_svg]:max-w-full [&_svg]:w-full [&_svg]:h-auto"
            style={{ width: "100%", maxWidth: size?.width, aspectRatio: size ? `${size.width} / ${size.height}` : undefined, minHeight: !size && loading ? 160 : undefined }}
          >
            {svg ? <div dangerouslySetInnerHTML={{ __html: svg }} /> : (
              <div role="status" className="absolute inset-0 flex items-center justify-center text-[13px] text-[#71717A]">
                {tr("正在加载图表…", "Loading diagram…")}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
