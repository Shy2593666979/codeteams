import { createContext, useContext, useSyncExternalStore } from "react";

export const ACTIVITY_STYLES = ["plain", "label", "flow", "terminal"] as const;
export type ActivityStyle = typeof ACTIVITY_STYLES[number];
const storageKey = "codeteams:activity-style";
const listeners = new Set<() => void>();

export function isActivityStyle(value: unknown): value is ActivityStyle {
  return typeof value === "string" && ACTIVITY_STYLES.includes(value as ActivityStyle);
}

let current: ActivityStyle = (() => {
  try { const saved = localStorage.getItem(storageKey); return isActivityStyle(saved) ? saved : "plain"; }
  catch { return "plain"; }
})();

export function applyActivityStyle(style: ActivityStyle): void {
  current = style;
  try { localStorage.setItem(storageKey, style); } catch {}
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => current;
export const ActivityStylePreviewContext = createContext<ActivityStyle | null>(null);

export function useActivityStyle(): ActivityStyle {
  const preview = useContext(ActivityStylePreviewContext);
  const selected = useSyncExternalStore(subscribe, snapshot, () => "plain" as const);
  return preview ?? selected;
}
