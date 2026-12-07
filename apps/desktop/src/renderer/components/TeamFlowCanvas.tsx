import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type OnEdgesChange,
  type OnNodeDrag,
  type OnNodesChange,
} from "@xyflow/react";
import {
  LayoutGrid,
  Maximize2,
  Minus,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type {
  AgentWithStatus,
  WorkflowEdge,
  WorkflowStep,
} from "@codeteams/shared";
import { AgentLogo } from "./AgentLogo";
import { useTr } from "../lib/i18n";

interface AgentNodeData extends Record<string, unknown> {
  stepId: string;
  agentId: string;
  agentName: string;
  title: string;
  stageIndex: number;
  isParallelStage: boolean;
  isReadOnly: boolean;
  onDelete: (stepId: string) => void;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 64;
const STEP_GAP_X = 260;
const STEP_GAP_Y = 90;
const BASE_X = 180;
const BASE_Y = 35;

function resolveCanvasEdges(
  steps: WorkflowStep[],
  edges?: WorkflowEdge[]
): WorkflowEdge[] {
  if (edges !== undefined) return edges;
  const waves: WorkflowStep[][] = [];
  for (const step of steps) {
    const prevWave = waves.at(-1);
    const gid = step.parallelGroupId?.trim();
    if (gid && prevWave && prevWave[0]?.parallelGroupId?.trim() === gid) {
      prevWave.push(step);
    } else {
      waves.push([step]);
    }
  }
  const implicit: WorkflowEdge[] = [];
  for (let w = 0; w < waves.length - 1; w++) {
    for (const src of waves[w]!) {
      for (const dst of waves[w + 1]!) {
        implicit.push({
          id: `edge-${src.id}-${dst.id}`,
          source: src.id,
          target: dst.id,
        });
      }
    }
  }
  return implicit;
}

function computeDagLayers(
  steps: WorkflowStep[],
  edges: WorkflowEdge[]
): WorkflowStep[][] | null {
  if (steps.length === 0) return [];
  const byId = new Map(steps.map((s) => [s.id, s]));
  const inDeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const s of steps) {
    inDeg.set(s.id, 0);
    out.set(s.id, []);
  }
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    out.get(e.source)!.push(e.target);
    inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
  }
  const orderIdx = new Map(steps.map((s, idx) => [s.id, idx]));
  const layers: WorkflowStep[][] = [];
  let ready = steps.filter((s) => (inDeg.get(s.id) ?? 0) === 0);
  let visited = 0;
  while (ready.length > 0) {
    layers.push(ready);
    visited += ready.length;
    const nextReady: WorkflowStep[] = [];
    for (const node of ready) {
      for (const nxtId of out.get(node.id) ?? []) {
        const d = (inDeg.get(nxtId) ?? 0) - 1;
        inDeg.set(nxtId, d);
        if (d === 0) nextReady.push(byId.get(nxtId)!);
      }
    }
    nextReady.sort(
      (a, b) => (orderIdx.get(a.id) ?? 0) - (orderIdx.get(b.id) ?? 0)
    );
    ready = nextReady;
  }
  return visited === steps.length ? layers : null;
}

function autoLayoutSteps(
  steps: WorkflowStep[],
  edges: WorkflowEdge[]
): WorkflowStep[] {
  const layers = computeDagLayers(steps, edges) ?? steps.map((s) => [s]);
  const posMap = new Map<string, { x: number; y: number }>();
  layers.forEach((layer, colIdx) => {
    const totalW = (layer.length - 1) * STEP_GAP_X;
    const startX = Math.max(25, BASE_X - totalW / 2);
    layer.forEach((step, rowIdx) => {
      posMap.set(step.id, {
        x: Math.round(startX + rowIdx * STEP_GAP_X),
        y: BASE_Y + colIdx * STEP_GAP_Y,
      });
    });
  });
  return steps.map((s) => ({
    ...s,
    position: posMap.get(s.id) ?? s.position ?? { x: BASE_X, y: BASE_Y },
  }));
}

const AgentStepNode: React.FC<NodeProps<Node<AgentNodeData>>> = ({
  data,
  selected,
}) => {
  const tr = useTr();
  return (
    <div
      className={`ct-office-flow-node group relative w-[220px] rounded-[12px] bg-white border px-3 py-2.5 shadow-[0_2px_10px_rgba(15,23,42,0.06)] transition ${
        selected
          ? "border-[#141518] ring-2 ring-[#141518]/12"
          : "border-slate-900/[0.11] hover:border-slate-900/[0.24]"
      }`}
      data-readonly={data.isReadOnly || undefined}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!w-2.5 !h-2.5 !bg-white !border-2 !border-[#71717A]"
      />
      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-2.5 !h-2.5 !bg-white !border-2 !border-[#141518]"
      />

      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="ct-editor-flow-avatar w-7 h-7 rounded-[8px] bg-[#F4F5F8] inline-flex items-center justify-center shrink-0">
            <AgentLogo agentId={data.agentId} name={data.agentName} size={26} />
          </span>
          <div className="min-w-0">
            <div className="ct-editor-node-title text-[13px] font-semibold text-[#141518] truncate">
              {data.title}
            </div>
            <div className="ct-editor-node-owner text-[11px] text-[#71717A] truncate">
              {data.agentName}
              {data.isReadOnly ? tr(" · 只读", " · Read-only") : ""}
            </div>
          </div>
        </div>

        <button
          type="button"
          aria-label={tr("删除步骤", "Delete step")}
          onClick={(e) => {
            e.stopPropagation();
            data.onDelete(data.stepId);
          }}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 w-5 h-5 rounded-[5px] inline-flex items-center justify-center text-[#71717A] hover:text-[#DC2626] hover:bg-[#FEF2F2] transition shrink-0"
        >
          <X size={12} />
        </button>
      </div>

      <div className="mt-2 flex items-center gap-1.5 text-[10.5px] text-[#71717A]">
        <span className="px-1.5 py-0.5 rounded bg-[#F4F5F8] font-medium">
          {tr(`阶段 ${data.stageIndex + 1}`, `Stage ${data.stageIndex + 1}`)}
        </span>
        {data.isParallelStage && (
          <span className="px-1.5 py-0.5 rounded bg-[#EEF2FF] text-[#4338CA] font-medium">
            {tr("并行", "Parallel")}
          </span>
        )}
      </div>
    </div>
  );
};

const nodeTypes = { agentStep: AgentStepNode };

interface TeamFlowCanvasProps {
  steps: WorkflowStep[];
  edges: WorkflowEdge[] | undefined;
  agents: AgentWithStatus[];
  readyAgents?: AgentWithStatus[];
  selectedStepId: string | null;
  onSelectStep: (stepId: string | null) => void;
  onChange: (nextSteps: WorkflowStep[], nextEdges: WorkflowEdge[]) => void;
  onAddStep: (agentId: string) => void;
  onDeleteStep: (stepId: string) => void;
}

const TeamFlowCanvasInner: React.FC<TeamFlowCanvasProps> = ({
  steps,
  edges,
  agents,
  readyAgents,
  selectedStepId,
  onSelectStep,
  onChange,
  onAddStep,
  onDeleteStep,
}) => {
  const tr = useTr();
  const lang = tr("zh", "en");
  const { fitView, zoomIn, zoomOut } = useReactFlow();
  const canvasBoxRef = useRef<HTMLDivElement>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [cycleWarning, setCycleWarning] = useState<string | null>(null);
  const [liveDragPos, setLiveDragPos] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const [measuredDims, setMeasuredDims] = useState<
    Record<string, { width: number; height: number }>
  >({});

  const resolvedEdges = useMemo(
    () => resolveCanvasEdges(steps, edges),
    [steps, edges]
  );

  const stageInfo = useMemo(() => {
    const layers = computeDagLayers(steps, resolvedEdges) ?? steps.map((s) => [s]);
    const map = new Map<string, { stageIndex: number; isParallel: boolean }>();
    layers.forEach((layer, idx) => {
      for (const s of layer) {
        map.set(s.id, { stageIndex: idx, isParallel: layer.length > 1 });
      }
    });
    return map;
  }, [steps, resolvedEdges]);

  const agentName = useCallback(
    (id: string) => {
      const raw = agents.find((a) => a.id === id)?.name ?? id;
      return raw === "Gemini CLI" ? "Gemini" : raw;
    },
    [agents]
  );

  const rfNodes: Node<AgentNodeData>[] = useMemo(() => {
    const fallbackLayout = autoLayoutSteps(steps, resolvedEdges);
    const fallbackPosById = new Map(
      fallbackLayout.map((s) => [s.id, s.position!])
    );
    return steps.map((step, idx) => {
      const info = stageInfo.get(step.id) ?? {
        stageIndex: idx,
        isParallel: false,
      };
      const measured = measuredDims[step.id];
      return {
        id: step.id,
        type: "agentStep",
        selected: step.id === selectedStepId,
        initialWidth: NODE_WIDTH,
        initialHeight: NODE_HEIGHT,
        ...(measured ? { measured } : {}),
        position:
          liveDragPos[step.id] ??
          step.position ??
          fallbackPosById.get(step.id) ?? {
            x: BASE_X,
            y: BASE_Y + info.stageIndex * STEP_GAP_Y,
          },
        data: {
          stepId: step.id,
          agentId: step.agentId,
          agentName: agentName(step.agentId),
          title: step.title?.trim() || tr(`步骤 ${idx + 1}`, `Step ${idx + 1}`),
          stageIndex: info.stageIndex,
          isParallelStage: info.isParallel,
          isReadOnly: step.permission === "readonly",
          onDelete: onDeleteStep,
        },
      };
    });
  }, [
    steps,
    resolvedEdges,
    stageInfo,
    selectedStepId,
    liveDragPos,
    measuredDims,
    agentName,
    onDeleteStep,
    lang,
  ]);

  const rfEdges: Edge[] = useMemo(
    () =>
      resolvedEdges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        selected: e.id === selectedEdgeId,
        type: "smoothstep",
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 15,
          height: 15,
          color: e.id === selectedEdgeId ? "#27272A" : "#9B9BA4",
        },
        style: {
          stroke: e.id === selectedEdgeId ? "#27272A" : "#9B9BA4",
          strokeWidth: e.id === selectedEdgeId ? 2 : 1.5,
        },
      })),
    [resolvedEdges, selectedEdgeId]
  );

  const runFitView = useCallback(() => {
    void fitView({
      padding: "16px",
      duration: 180,
      minZoom: 0.35,
      maxZoom: 1.05,
    });
  }, [fitView]);

  useEffect(() => {
    const t1 = window.setTimeout(runFitView, 60);
    const t2 = window.setTimeout(runFitView, 220);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [steps.length, runFitView]);

  useEffect(() => {
    const el = canvasBoxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      window.requestAnimationFrame(runFitView);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [runFitView]);

  const handleNodesChange: OnNodesChange = useCallback(
    (changes) => {
      let dragUpdate: Record<string, { x: number; y: number }> | null = null;
      let dimUpdate: Record<string, { width: number; height: number }> | null =
        null;
      for (const ch of changes) {
        if (ch.type === "select" && ch.selected) {
          onSelectStep(ch.id);
        } else if (ch.type === "position" && ch.position) {
          if (!dragUpdate) dragUpdate = {};
          dragUpdate[ch.id] = ch.position;
        } else if (
          ch.type === "dimensions" &&
          ch.dimensions &&
          ch.dimensions.width > 0 &&
          ch.dimensions.height > 0
        ) {
          if (!dimUpdate) dimUpdate = {};
          dimUpdate[ch.id] = {
            width: ch.dimensions.width,
            height: ch.dimensions.height,
          };
        }
      }
      if (dragUpdate) {
        setLiveDragPos((prev) => ({ ...prev, ...dragUpdate! }));
      }
      if (dimUpdate) {
        setMeasuredDims((prev) => {
          let changed = false;
          for (const [id, d] of Object.entries(dimUpdate!)) {
            const cur = prev[id];
            if (!cur || cur.width !== d.width || cur.height !== d.height) {
              changed = true;
              break;
            }
          }
          return changed ? { ...prev, ...dimUpdate! } : prev;
        });
      }
    },
    [onSelectStep]
  );

  const handleNodeDragStop: OnNodeDrag = useCallback(
    (_event, node) => {
      setLiveDragPos((prev) => {
        const next = { ...prev };
        delete next[node.id];
        return next;
      });
      const next = steps.map((s) =>
        s.id === node.id
          ? {
              ...s,
              position: {
                x: Math.round(node.position.x),
                y: Math.round(node.position.y),
              },
            }
          : s
      );
      onChange(next, resolvedEdges);
    },
    [steps, resolvedEdges, onChange]
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      if (
        resolvedEdges.some(
          (e) => e.source === conn.source && e.target === conn.target
        )
      ) {
        return;
      }
      const nextEdges: WorkflowEdge[] = [
        ...resolvedEdges,
        {
          id: `edge-${conn.source}-${conn.target}`,
          source: conn.source,
          target: conn.target,
        },
      ];
      if (!computeDagLayers(steps, nextEdges)) {
        setCycleWarning(
          tr(
            "不允许直接连出环路；如需审查退回，请在右侧步骤配置中设置「需修复时」退回目标。",
            "Direct cycles are not allowed. To loop back on review rejection, set the rework target under 'On Fixes Needed' in the step panel."
          )
        );
        window.setTimeout(() => setCycleWarning(null), 4000);
        return;
      }
      setCycleWarning(null);
      onChange(steps, nextEdges);
    },
    [steps, resolvedEdges, onChange]
  );

  const handleEdgesChange: OnEdgesChange = useCallback(
    (changes) => {
      let nextEdges = resolvedEdges;
      let removed = false;
      for (const ch of changes) {
        if (ch.type === "select") {
          setSelectedEdgeId(ch.selected ? ch.id : null);
        } else if (ch.type === "remove") {
          nextEdges = nextEdges.filter((e) => e.id !== ch.id);
          removed = true;
        }
      }
      if (removed) {
        onChange(steps, nextEdges);
      }
    },
    [steps, resolvedEdges, onChange]
  );

  const handleAutoLayout = () => {
    setLiveDragPos({});
    const laidOut = autoLayoutSteps(steps, resolvedEdges);
    onChange(laidOut, resolvedEdges);
    window.setTimeout(runFitView, 50);
  };

  const selectablePool = readyAgents ?? agents;
  const quickAddAgentId =
    selectablePool.find((a) => a.automationPolicy !== "restricted")?.id ??
    selectablePool[0]?.id ??
    "";

  return (
    <div className="ct-office-flow-canvas rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] overflow-hidden flex flex-col">
      {/* Compact Single-Row Toolbar */}
      <div className="px-3 py-1.5 border-b border-[#E9E9EB] bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!quickAddAgentId}
            onClick={() => quickAddAgentId && onAddStep(quickAddAgentId)}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] border border-slate-900/[0.09] bg-white text-[12px] font-medium text-[#141518] hover:bg-[#F4F5F8] disabled:opacity-40 transition"
          >
            <Plus size={12.5} />
            <span>{tr("添加节点", "Add Node")}</span>
          </button>
          <button
            type="button"
            onClick={handleAutoLayout}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] border border-slate-900/[0.09] bg-white text-[12px] font-medium text-[#52525B] hover:text-[#141518] hover:bg-[#F4F5F8] transition"
          >
            <LayoutGrid size={12.5} />
            <span>{tr("自动排列", "Auto Layout")}</span>
          </button>
          <button
            type="button"
            onClick={runFitView}
            className="inline-flex items-center gap-1 h-7 px-2 rounded-[7px] border border-slate-900/[0.09] bg-white text-[12px] font-medium text-[#52525B] hover:text-[#141518] hover:bg-[#F4F5F8] transition"
            title={tr("适配画布视图", "Fit view")}
          >
            <Maximize2 size={12.5} />
          </button>
          {selectedEdgeId && (
            <button
              type="button"
              onClick={() => {
                onChange(
                  steps,
                  resolvedEdges.filter((e) => e.id !== selectedEdgeId)
                );
                setSelectedEdgeId(null);
              }}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] border border-[#FECACA] bg-[#FEF2F2] text-[12px] font-medium text-[#DC2626] hover:bg-[#FEE2E2] transition"
            >
              <Trash2 size={12} />
              <span>{tr("删除连线", "Delete Edge")}</span>
            </button>
          )}
        </div>

        <span className="text-[11.5px] text-[#65656D]">
          {tr("拖拽端点连线 · 点击节点编辑步骤", "Drag handles to connect · Click a node to edit")}
        </span>
      </div>

      {/* Clean Unobstructed Canvas (No Blocking MiniMap) */}
      <div ref={canvasBoxRef} className="ct-editor-flow-surface relative w-full">
        {cycleWarning && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 max-w-[90%] rounded-[9px] px-3 py-1.5 bg-[#FFFBEB] border border-[#FDE68A] shadow-[0_4px_12px_rgba(15,23,42,0.08)] text-[12px] text-[#92400E]">
            {cycleWarning}
          </div>
        )}
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={nodeTypes}
          onNodesChange={handleNodesChange}
          onNodeDragStop={handleNodeDragStop}
          onEdgesChange={handleEdgesChange}
          onConnect={handleConnect}
          onNodeClick={(_ev, node) => onSelectStep(node.id)}
          onPaneClick={() => setSelectedEdgeId(null)}
          minZoom={0.35}
          maxZoom={1.5}
          fitView
          fitViewOptions={{ padding: "16px", minZoom: 0.35, maxZoom: 1.05 }}
          proOptions={{ hideAttribution: true }}
        >
        </ReactFlow>

        {/* Subtle Bottom-Left Zoom Controls */}
        <div className="absolute bottom-3 left-3 z-10 inline-flex items-center rounded-[8px] border border-slate-900/[0.08] bg-white/95 shadow-[0_2px_8px_rgba(15,23,42,0.06)] overflow-hidden">
          <button
            type="button"
            onClick={() => void zoomOut({ duration: 150 })}
            aria-label={tr("缩小画布", "Zoom out")}
            title={tr("缩小", "Zoom out")}
            className="w-7 h-7 inline-flex items-center justify-center text-[#52525B] hover:text-[#141518] hover:bg-[#F4F5F8] transition"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            onClick={() => void zoomIn({ duration: 150 })}
            aria-label={tr("放大画布", "Zoom in")}
            title={tr("放大", "Zoom in")}
            className="w-7 h-7 inline-flex items-center justify-center border-x border-slate-900/[0.07] text-[#52525B] hover:text-[#141518] hover:bg-[#F4F5F8] transition"
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            onClick={runFitView}
            aria-label={tr("适配画布", "Fit canvas")}
            title={tr("适配视图", "Fit view")}
            className="w-7 h-7 inline-flex items-center justify-center text-[#52525B] hover:text-[#141518] hover:bg-[#F4F5F8] transition"
          >
            <Maximize2 size={12} />
          </button>
        </div>
      </div>
    </div>
  );
};

export const TeamFlowCanvas: React.FC<TeamFlowCanvasProps> = (props) => (
  <ReactFlowProvider>
    <TeamFlowCanvasInner {...props} />
  </ReactFlowProvider>
);
