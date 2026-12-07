import React, { useEffect, useRef, useState } from "react";
import { Plus, SquareTerminal, X } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { getBridge } from "../lib/bridge";
import { tr as trStatic, useTr } from "../lib/i18n";

const XTERM_LIGHT_THEME = {
  background: "#FFFFFF",
  foreground: "#1F2937",
  cursor: "#15803D",
  cursorAccent: "#FFFFFF",
  selectionBackground: "rgba(37, 99, 235, 0.16)",
  selectionInactiveBackground: "rgba(148, 163, 184, 0.22)",
  black: "#18181B",
  red: "#DC2626",
  green: "#15803D",
  yellow: "#B45309",
  blue: "#2563EB",
  magenta: "#7C3AED",
  cyan: "#0891B2",
  white: "#64748B",
  brightBlack: "#71717A",
  brightRed: "#EF4444",
  brightGreen: "#16A34A",
  brightYellow: "#D97706",
  brightBlue: "#3B82F6",
  brightMagenta: "#9333EA",
  brightCyan: "#06B6D4",
  brightWhite: "#334155",
};

interface TermTab {
  sessionId: string;
  title: string;
  shellName: string;
  cwd: string;
  exited: boolean;
  term: Terminal;
  fitAddon: FitAddon;
  containerEl: HTMLDivElement;
  opened: boolean;
  lastCols: number;
  lastRows: number;
}

interface CwdStoreState {
  tabs: TermTab[];
  activeId: string | null;
  counter: number;
  booting: boolean;
  bootError: string | null;
}

// Module-level store keyed by cwd so React StrictMode double-mount and
// switching tabs/chats NEVER kill live PTY sessions or lose terminal buffers.
const cwdStores = new Map<string, CwdStoreState>();
const listeners = new Set<() => void>();
let globalBridgeBound = false;
let unsubGlobalData: (() => void) | null = null;
let unsubGlobalExit: (() => void) | null = null;

function getOrCreateStore(cwd: string): CwdStoreState {
  let state = cwdStores.get(cwd);
  if (!state) {
    state = {
      tabs: [],
      activeId: null,
      counter: 0,
      booting: false,
      bootError: null,
    };
    cwdStores.set(cwd, state);
  }
  return state;
}

function emitStoreChange(): void {
  for (const listener of listeners) listener();
}

function findTabBySessionId(sessionId: string): {
  store: CwdStoreState;
  tab: TermTab;
} | null {
  for (const store of cwdStores.values()) {
    const tab = store.tabs.find((t) => t.sessionId === sessionId);
    if (tab) return { store, tab };
  }
  return null;
}

function ensureGlobalBridgeSubscriptions(): void {
  if (globalBridgeBound) return;
  const bridge = getBridge();
  if (!bridge?.terminal) return;
  globalBridgeBound = true;

  unsubGlobalData = bridge.terminal.onData(({ sessionId, chunk }) => {
    if (!chunk) return;
    const found = findTabBySessionId(sessionId);
    if (!found) return;
    found.tab.term.write(chunk);
  });

  unsubGlobalExit = bridge.terminal.onExit(({ sessionId, code }) => {
    const found = findTabBySessionId(sessionId);
    if (!found) return;
    found.tab.exited = true;
    found.tab.term.writeln(
      `\r\n\x1b[90m${trStatic(`[进程已退出 (code ${code ?? 0})，点击 + 新建终端]`, `[Process exited (code ${code ?? 0}), click + to open a new terminal]`)}\x1b[0m`
    );
    emitStoreChange();
  });
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unsubGlobalData?.();
    unsubGlobalExit?.();
    unsubGlobalData = null;
    unsubGlobalExit = null;
    globalBridgeBound = false;
  });
}

function fitAndSyncTab(tab: TermTab): void {
  if (!tab.opened || !tab.containerEl.isConnected) return;
  const rect = tab.containerEl.getBoundingClientRect();
  if (rect.width < 40 || rect.height < 40) return;
  try {
    tab.fitAddon.fit();
  } catch {
    return;
  }
  const cols = tab.term.cols;
  const rows = tab.term.rows;
  if (
    cols > 0 &&
    rows > 0 &&
    (cols !== tab.lastCols || rows !== tab.lastRows)
  ) {
    tab.lastCols = cols;
    tab.lastRows = rows;
    if (!tab.exited) {
      void getBridge().terminal?.resize?.(tab.sessionId, cols, rows).catch(() => {});
    }
  }
}

interface WorkspaceTerminalPanelProps {
  cwd: string;
  projectName: string;
  visible: boolean;
}

export const WorkspaceTerminalPanel: React.FC<WorkspaceTerminalPanelProps> = ({
  cwd,
  visible,
}) => {
  const tr = useTr();
  const [, setTick] = useState(0);
  const hostRef = useRef<HTMLDivElement>(null);

  const store = getOrCreateStore(cwd);

  useEffect(() => {
    ensureGlobalBridgeSubscriptions();
    const onUpdate = () => setTick((n) => n + 1);
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const spawnTab = async (targetCwd: string) => {
    const s = getOrCreateStore(targetCwd);
    if (s.booting) return;
    s.booting = true;
    s.bootError = null;
    emitStoreChange();
    try {
      ensureGlobalBridgeSubscriptions();
      const bridge = getBridge();
      if (!bridge?.terminal) {
        throw new Error("No handler registered for codeteams:terminal");
      }

      // Estimate initial cols/rows from the visible host container
      const hostRect = hostRef.current?.getBoundingClientRect();
      const estCols = hostRect && hostRect.width > 80
        ? Math.max(30, Math.floor((hostRect.width - 24) / 7.6))
        : 80;
      const estRows = hostRect && hostRect.height > 80
        ? Math.max(10, Math.floor((hostRect.height - 20) / 19))
        : 24;

      const info = await bridge.terminal.create(targetCwd, estCols, estRows);
      const num = ++s.counter;

      const term = new Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        cursorWidth: 2,
        fontFamily:
          "'JetBrains Mono', 'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', monospace",
        fontSize: 12.5,
        lineHeight: 1.45,
        letterSpacing: 0,
        scrollback: 5000,
        convertEol: false,
        allowTransparency: false,
        theme: XTERM_LIGHT_THEME,
      });

      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);

      const containerEl = document.createElement("div");
      containerEl.style.width = "100%";
      containerEl.style.height = "100%";

      // Native-feeling Ctrl+C (copy selection or send SIGINT) & Ctrl+V (paste)
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        const isMod = ev.ctrlKey || ev.metaKey;
        if (isMod && !ev.altKey && ev.key.toLowerCase() === "c") {
          const sel = term.getSelection();
          if (sel) {
            void navigator.clipboard?.writeText(sel).catch(() => {});
            term.clearSelection();
            return false;
          }
          return true; // No selection -> let xterm send real SIGINT (\x03)
        }
        if (isMod && !ev.altKey && ev.key.toLowerCase() === "v") {
          void navigator.clipboard
            ?.readText()
            .then((text) => {
              if (text) void getBridge().terminal.write(info.sessionId, text);
            })
            .catch(() => {});
          return false;
        }
        return true;
      });

      term.onData((data) => {
        void getBridge().terminal.write(info.sessionId, data);
      });

      const nextTab: TermTab = {
        sessionId: info.sessionId,
        title: num === 1 ? info.shellName : `${info.shellName} ${num}`,
        shellName: info.shellName,
        cwd: info.cwd,
        exited: false,
        term,
        fitAddon,
        containerEl,
        opened: false,
        lastCols: estCols,
        lastRows: estRows,
      };

      s.tabs = [...s.tabs, nextTab];
      s.activeId = info.sessionId;
      emitStoreChange();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (/No handler registered|Cannot read properties of undefined/i.test(raw)) {
        s.bootError = tr(
          "Electron 主进程尚未加载新版 PTY 终端模块。请彻底关闭窗口并重新启动（开发模式下重跑 bun run dev）。",
          "The Electron main process has not loaded the updated PTY terminal module. Please fully close and restart the app (in dev mode, re-run bun run dev)."
        );
      } else {
        s.bootError = raw;
      }
      emitStoreChange();
    } finally {
      s.booting = false;
      emitStoreChange();
    }
  };

  // Lazily create first terminal session when tab becomes visible
  useEffect(() => {
    if (!visible || !cwd) return;
    const s = getOrCreateStore(cwd);
    if (s.tabs.length === 0 && !s.booting) {
      void spawnTab(cwd);
    }
  }, [visible, cwd]);

  const activeTab =
    store.tabs.find((t) => t.sessionId === store.activeId) ??
    store.tabs[0] ??
    null;

  // Mount activeTab's persistent containerEl into hostRef and sync dimensions
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!activeTab) {
      host.replaceChildren();
      return;
    }

    if (activeTab.containerEl.parentNode !== host) {
      host.replaceChildren(activeTab.containerEl);
    }

    if (!activeTab.opened) {
      activeTab.term.open(activeTab.containerEl);
      activeTab.opened = true;
    }

    let rafId = 0;
    let timerId = 0;
    const scheduleFit = (focusAfter = false) => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        fitAndSyncTab(activeTab);
        if (focusAfter && visible) {
          activeTab.term.focus();
        }
      });
    };

    if (visible) {
      scheduleFit(true);
      timerId = window.setTimeout(() => scheduleFit(true), 120);
    }

    const observer = new ResizeObserver(() => {
      if (visible) scheduleFit(false);
    });
    observer.observe(host);

    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      observer.disconnect();
    };
  }, [activeTab?.sessionId, visible]);

  const handleSelectTab = (sessionId: string) => {
    store.activeId = sessionId;
    emitStoreChange();
  };

  const handleCloseTab = (sessionId: string) => {
    const target = store.tabs.find((t) => t.sessionId === sessionId);
    if (target) {
      try {
        target.term.dispose();
      } catch {
        // Ignore
      }
    }
    void getBridge().terminal?.close(sessionId).catch(() => {});
    store.tabs = store.tabs.filter((t) => t.sessionId !== sessionId);
    if (store.activeId === sessionId) {
      store.activeId = store.tabs[store.tabs.length - 1]?.sessionId ?? null;
    }
    emitStoreChange();
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-white">
      {/* Terminal Session Strip — Clean Soft-Mint Active Pill Matching Reference */}
      <div className="h-[40px] px-2.5 border-b border-slate-900/[0.06] bg-white flex items-center justify-between gap-2 shrink-0 select-none">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          {store.tabs.map((tab) => {
            const active = tab.sessionId === activeTab?.sessionId;
            return (
              <div
                key={tab.sessionId}
                onClick={() => handleSelectTab(tab.sessionId)}
                className={`group inline-flex items-center gap-1.5 h-[28px] pl-2.5 pr-2 rounded-[8px] text-[12.5px] shrink-0 transition cursor-pointer ${
                  active
                    ? "bg-[#EBF4EE] text-[#141518] font-medium"
                    : "text-[#64748B] hover:text-[#141518] hover:bg-slate-900/[0.04]"
                }`}
              >
                <SquareTerminal
                  size={13.5}
                  strokeWidth={1.8}
                  className={
                    tab.exited
                      ? "text-[#94A3B8] shrink-0"
                      : active
                        ? "text-[#141518] shrink-0"
                        : "text-[#64748B] shrink-0"
                  }
                />
                <span className="max-w-[120px] truncate">{tab.title}</span>
                  <button
                    type="button"
                    aria-label={tr(`关闭 ${tab.title}`, `Close ${tab.title}`)}
                    title={tr(`关闭 ${tab.title}`, `Close ${tab.title}`)}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCloseTab(tab.sessionId);
                    }}
                    className="ml-0.5 w-4 h-4 rounded-[4px] inline-flex items-center justify-center text-[#71717A] hover:text-[#141518] hover:bg-black/[0.06] transition"
                  >
                    <X size={11.5} />
                  </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => void spawnTab(cwd)}
            title={tr("新建终端", "New terminal")}
            aria-label={tr("新建终端", "New terminal")}
            className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center text-[#71717A] hover:bg-slate-900/[0.05] hover:text-[#141518] transition shrink-0"
          >
            <Plus size={14.5} />
          </button>
        </div>

      </div>

      {/* Boot Error Banner (only if PTY failed to start) */}
      {store.bootError && (
        <div className="mx-3 mt-2.5 rounded-[8px] bg-[#FEF2F2] border border-[#FECACA] px-3 py-2 text-[12px] text-[#B91C1C] leading-relaxed flex items-start justify-between gap-2 shrink-0">
          <span>{tr("终端启动失败：", "Failed to start terminal: ")}{store.bootError}</span>
          <button
            type="button"
            onClick={() => void spawnTab(cwd)}
            className="shrink-0 px-2 py-0.5 rounded-[5px] bg-white border border-[#FECACA] text-[11px] font-medium text-[#B91C1C] hover:bg-[#FEE2E2] transition"
          >
            {tr("重试", "Retry")}
          </button>
        </div>
      )}

      {/* Real Full-Canvas Interactive PTY Terminal (Direct Typing, No Bottom Input Box) */}
      <div
        className="ct-xterm-host flex-1 min-h-0 w-full bg-white px-3 py-2.5 overflow-hidden cursor-text"
        onClick={() => activeTab?.term.focus()}
      >
        <div ref={hostRef} className="w-full h-full" />
      </div>
    </div>
  );
};
