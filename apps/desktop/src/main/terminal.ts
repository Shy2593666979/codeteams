import { createRequire } from "node:module";
import { existsSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { app, type BrowserWindow } from "electron";
import type { IPty } from "node-pty";

export interface TerminalSessionInfo {
  sessionId: string;
  cwd: string;
  shellName: string;
}

export interface TerminalDataEvent {
  sessionId: string;
  chunk: string;
  stream: "stdout" | "stderr";
}

export interface TerminalExitEvent {
  sessionId: string;
  code: number | null;
}

export interface TerminalBridgeApi {
  create: (
    cwd: string,
    cols?: number,
    rows?: number
  ) => Promise<TerminalSessionInfo>;
  write: (sessionId: string, data: string) => Promise<boolean>;
  resize: (sessionId: string, cols: number, rows: number) => Promise<boolean>;
  close: (sessionId: string) => Promise<boolean>;
  onData: (listener: (event: TerminalDataEvent) => void) => () => void;
  onExit: (listener: (event: TerminalExitEvent) => void) => () => void;
}

interface ActiveTerminal {
  id: string;
  cwd: string;
  shellName: string;
  pty: IPty;
}

type NodePtyModule = typeof import("node-pty");

let cachedPtyModule: NodePtyModule | null = null;

function loadNodePty(): NodePtyModule {
  if (cachedPtyModule) return cachedPtyModule;

  const runtimeRequire = createRequire(
    typeof __filename === "string"
      ? __filename
      : join(process.cwd(), "package.json")
  );

  const candidates = [
    join(
      process.resourcesPath,
      "bin",
      "auth-runtime",
      "node-pty",
      "lib",
      "index.js"
    ),
    join(
      app.getAppPath(),
      "resources",
      "bin",
      "auth-runtime",
      "node-pty",
      "lib",
      "index.js"
    ),
    join(
      app.getAppPath(),
      "..",
      "..",
      "node_modules",
      "node-pty",
      "lib",
      "index.js"
    ),
    join(process.cwd(), "node_modules", "node-pty", "lib", "index.js"),
  ];

  let entry = candidates.find((p) => existsSync(p));
  if (!entry) {
    entry = runtimeRequire.resolve("node-pty");
  }

  if (process.platform === "win32") {
    // node-pty 1.1.0 forks process.execPath solely to enumerate console children.
    // Disable that redundant enumeration in Electron; we handle tree cleanup on close.
    try {
      const { WindowsPtyAgent } = runtimeRequire(
        join(dirname(entry), "windowsPtyAgent.js")
      ) as {
        WindowsPtyAgent: {
          prototype: { _getConsoleProcessList: () => Promise<number[]> };
        };
      };
      WindowsPtyAgent.prototype._getConsoleProcessList = () =>
        Promise.resolve([]);
    } catch {
      // Ignore if layout differs
    }
  }

  cachedPtyModule = runtimeRequire(entry) as NodePtyModule;
  return cachedPtyModule;
}

function resolveDefaultShell(): { bin: string; args: string[]; name: string } {
  if (process.platform === "win32") {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const psPath = join(
      sysRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe"
    );
    return {
      bin: existsSync(psPath) ? psPath : "powershell.exe",
      args: ["-NoLogo"],
      name: "PowerShell",
    };
  }
  const shellBin = process.env.SHELL || "/bin/bash";
  return {
    bin: shellBin,
    args: ["-l"],
    name: shellBin.split("/").at(-1) || "shell",
  };
}

export class LocalTerminalManager {
  private readonly sessions = new Map<string, ActiveTerminal>();

  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  create(cwd: string, cols = 80, rows = 24): TerminalSessionInfo {
    const resolvedCwd =
      cwd && existsSync(cwd) && statSync(cwd).isDirectory()
        ? cwd
        : process.cwd();

    const safeCols = Math.max(20, Math.min(500, Math.floor(cols || 80)));
    const safeRows = Math.max(5, Math.min(200, Math.floor(rows || 24)));

    const sessionId = randomUUID();
    const shell = resolveDefaultShell();
    const ptyMod = loadNodePty();

    const cleanEnv = Object.fromEntries(
      Object.entries({
        ...process.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
      }).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    );

    const ptyProc = ptyMod.spawn(shell.bin, shell.args, {
      name: "xterm-256color",
      cols: safeCols,
      rows: safeRows,
      cwd: resolvedCwd,
      env: cleanEnv,
    });

    const send = (channel: string, payload: unknown) => {
      const win = this.getWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    };

    ptyProc.onData((chunk: string) => {
      send("codeteams:terminalData", {
        sessionId,
        chunk,
        stream: "stdout",
      } satisfies TerminalDataEvent);
    });

    ptyProc.onExit(({ exitCode }) => {
      this.sessions.delete(sessionId);
      send("codeteams:terminalExit", {
        sessionId,
        code: typeof exitCode === "number" ? exitCode : 0,
      } satisfies TerminalExitEvent);
    });

    this.sessions.set(sessionId, {
      id: sessionId,
      cwd: resolvedCwd,
      shellName: shell.name,
      pty: ptyProc,
    });

    return { sessionId, cwd: resolvedCwd, shellName: shell.name };
  }

  write(sessionId: string, data: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    try {
      entry.pty.write(data);
      return true;
    } catch {
      return false;
    }
  }

  resize(sessionId: string, cols: number, rows: number): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    const safeCols = Math.max(20, Math.min(500, Math.floor(cols || 80)));
    const safeRows = Math.max(5, Math.min(200, Math.floor(rows || 24)));
    try {
      entry.pty.resize(safeCols, safeRows);
      return true;
    } catch {
      return false;
    }
  }

  close(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    this.sessions.delete(sessionId);
    this.killPty(entry.pty);
    return true;
  }

  disposeAll(): void {
    for (const entry of this.sessions.values()) {
      this.killPty(entry.pty);
    }
    this.sessions.clear();
  }

  private killPty(ptyProc: IPty): void {
    const pid = ptyProc.pid;
    try {
      ptyProc.kill();
    } catch {
      // Ignore
    }
    if (process.platform === "win32" && pid) {
      try {
        spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch {
        // Ignore
      }
    }
  }
}
