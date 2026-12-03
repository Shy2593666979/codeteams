import React from "react";

const outlines = {
  files: "M4.5 5h4l2.7 3H20a1.5 1.5 0 0 1 1.5 1.5v8.8a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7V7a2 2 0 0 1 2-2ZM6.5 12h11",
  terminal: "M6.5 9l2.8 3-2.8 3m5.5 0h5",
  diff: "M12 4v16M3.5 9h4m-4 6h4m8-3h5m-2.5-2.5v5",
  outputs: "M4.5 8v11a2 2 0 0 0 2 2H16M11.5 8h5m-5 4h5",
  team: "M12 7.5V10m-6 6v-3a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v3",
  new: "M3.5 9h17M9.5 14h5M12 11.5v5",
};

export function WorkspaceIcon({ kind, size = 18 }: { kind: keyof typeof outlines; size?: number }) {
  return (
    <svg
      className="ct-workspace-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {kind === "terminal" && <rect x={2.5} y={4.5} width={19} height={15} rx={2.7} />}
      {kind === "outputs" && <rect x={8} y={3} width={12} height={15} rx={2} />}
      {kind === "team" && <><rect x={9.5} y={2.5} width={5} height={5} rx={1} /><rect x={3.5} y={16} width={5} height={5} rx={1} /><rect x={15.5} y={16} width={5} height={5} rx={1} /></>}
      {kind === "new" && <rect x={3} y={5} width={18} height={14} rx={2.4} />}
      <path d={outlines[kind]} />
    </svg>
  );
}
