export interface DiagramSize { width: number; height: number }

const STORAGE_KEY = "codeteams:mermaid-layout:v1";
const LIMIT = 64;

function keyFor(code: string): string {
  let hash = 2166136261;
  for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 16777619);
  return `${code.length}:${hash >>> 0}`;
}

function valid(size: DiagramSize | undefined): size is DiagramSize {
  return !!size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

export function readDiagramSize(code: string): DiagramSize | undefined {
  try {
    const entries = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as [string, DiagramSize][];
    const size = entries.find(([key]) => key === keyFor(code))?.[1];
    return valid(size) ? size : undefined;
  } catch { return undefined; }
}

export function writeDiagramSize(code: string, size: DiagramSize): void {
  if (!valid(size)) return;
  try {
    const key = keyFor(code);
    const entries = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as [string, DiagramSize][];
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...entries.filter(([id]) => id !== key), [key, size]].slice(-LIMIT)));
  } catch { /* Storage may be unavailable or full; rendering still works. */ }
}
