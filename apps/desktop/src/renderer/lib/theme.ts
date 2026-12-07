export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const THEME_STORAGE_KEY = "codeteams:theme";

let currentMode: ThemeMode = "light";
let mediaListenerAttached = false;
const subscribers = new Set<(mode: ThemeMode, resolved: ResolvedTheme) => void>();

export function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === "system" || value === "light" || value === "dark";
}

export function getStoredThemeMode(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidThemeMode(saved)) return saved;
  } catch {
    // Ignore storage access errors
  }
  return "light";
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "light";
}

function syncDomAndWindow(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  root.classList.toggle("dark", resolved === "dark");
  try {
    void window.codeteams?.setWindowTheme?.(resolved);
  } catch {
    // Ignore when bridge is not ready
  }
}

export function applyThemeMode(mode: ThemeMode, persist = true): ResolvedTheme {
  currentMode = mode;
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write errors
    }
  }
  const resolved = resolveTheme(mode);
  syncDomAndWindow(resolved);
  for (const fn of subscribers) {
    fn(mode, resolved);
  }
  return resolved;
}

export function getThemeMode(): ThemeMode {
  return currentMode;
}

export function subscribeTheme(
  listener: (mode: ThemeMode, resolved: ResolvedTheme) => void
): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

export function initTheme(): ResolvedTheme {
  const mode = getStoredThemeMode();
  const resolved = applyThemeMode(mode, false);
  if (!mediaListenerAttached && typeof window !== "undefined" && window.matchMedia) {
    mediaListenerAttached = true;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", () => {
      if (currentMode === "system") {
        const next = resolveTheme("system");
        syncDomAndWindow(next);
        for (const fn of subscribers) {
          fn(currentMode, next);
        }
      }
    });
  }
  return resolved;
}
