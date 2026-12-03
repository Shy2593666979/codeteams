import React, { useEffect, useId, useState } from "react";
import { Check, Code2, Copy, Eye } from "lucide-react";

let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      const m = mod.default;
      m.initialize({
        startOnLoad: false,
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
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"diagram" | "source">("diagram");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // Wait until streaming finishes so the block never flickers back and forth
    // between partial source and rendered SVG on every token chunk.
    if (streaming) {
      return;
    }
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        const renderId = `ct-mermaid-${reactId}-${Date.now()}`;
        const { svg: rendered } = await mermaid.render(renderId, trimmed);
        if (!cancelled) {
          setSvg(rendered);
        }
      } catch {
        // Clean up any stray error container mermaid may inject into body,
        // and keep any previously valid SVG (or stay on source if none yet).
        document
          .querySelectorAll('[id^="dmermaid-"], [id^="ct-mermaid-"]')
          .forEach((el) => {
            if (el.parentElement === document.body) el.remove();
          });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, streaming, reactId]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const showDiagram = !streaming && viewMode === "diagram" && Boolean(svg);

  return (
    <div className="my-3.5 rounded-[13px] overflow-hidden bg-[#F7F7F8] border border-[#E4E4E7] shadow-[0_2px_10px_rgba(39,39,42,0.04)]">
      <div className="h-[36px] px-4 bg-[#EFEFF1] border-b border-[#E4E4E7]/80 flex items-center justify-between text-[12px] font-semibold text-[#27272A]">
        <div className="flex items-center gap-2">
          <span>mermaid</span>
          {streaming && (
            <span className="text-[11px] font-normal text-[#71717A]">
              生成中...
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
                  <span>源码</span>
                </>
              ) : (
                <>
                  <Eye size={13} />
                  <span>图表</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            aria-label="复制代码"
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[6px] font-medium text-[#27272A] hover:text-[#18181B] hover:bg-white/60 transition"
          >
            {copied ? (
              <>
                <Check size={13} className="text-[#059669]" />
                <span className="text-[#059669]">已复制</span>
              </>
            ) : (
              <>
                <Copy size={13} />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      </div>

      {showDiagram ? (
        <div
          className="p-5 bg-white overflow-x-auto flex justify-center [&_svg]:max-w-full [&_svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: svg! }}
        />
      ) : (
        <pre className="p-4 overflow-x-auto text-[14px] leading-[1.7] font-mono text-[#27272A]">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
};
