import { contextBridge, ipcRenderer } from "electron";
import type { CoreEvent, RpcMethod, RpcParams } from "@codeteams/shared";
import type { AgentLogoAssetEntry } from "../main/logos";
import type { ToolkitApi, ToolkitSnapshot } from "../main/toolkit/types";
import type { QuotaApi, QuotaSnapshot } from "../main/toolkit/quota-assistant/types";
import type {
  TerminalBridgeApi,
  TerminalDataEvent,
  TerminalExitEvent,
} from "../main/terminal";
import type { LocalOutputFileResult } from "../main/local-output";
import type { SpeechApi, SpeechEvent } from "../main/speech/types";

export interface CodeTeamsBridgeApi {
  speech: SpeechApi;
  quotaAssistant: QuotaApi;
  toolkit: ToolkitApi;
  terminal: TerminalBridgeApi;
  rpc: <M extends RpcMethod, R = unknown>(
    method: M,
    params?: RpcParams<M>
  ) => Promise<R>;
  onEvent: (listener: (event: CoreEvent) => void) => () => void;
  onCoreDisconnected: (listener: (info: { code: number | null }) => void) => () => void;
  onNavigate: (listener: (path: string) => void) => () => void;
  selectProjectDirectory: () => Promise<string | null>;
  openExternalUrl: (url: string) => Promise<boolean>;
  openDataDirectory: () => Promise<boolean>;
  openPathInExplorer: (targetPath: string) => Promise<boolean>;
  readLocalOutputFile: (
    targetPath: string,
    preview?: boolean
  ) => Promise<LocalOutputFileResult>;
  getAppMeta: () => Promise<{
    version: string;
    platform: string;
    arch: string;
    userDataDir: string;
    isPackaged: boolean;
  }>;
  getAgentLogos: () => Promise<Record<string, AgentLogoAssetEntry>>;
  setWindowTheme: (theme: "light" | "dark") => Promise<boolean>;
}

const api: CodeTeamsBridgeApi = {
  speech: {
    available: () => ipcRenderer.invoke("codeteams:speech", "available"),
    openVoiceTyping: () => ipcRenderer.invoke("codeteams:speech", "openVoiceTyping"),
    start: (id, language) => ipcRenderer.invoke("codeteams:speech", "start", id, language),
    stop: id => ipcRenderer.invoke("codeteams:speech", "stop", id),
    cancel: id => ipcRenderer.invoke("codeteams:speech", "cancel", id),
    onEvent: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, event: SpeechEvent) => listener(event);
      ipcRenderer.on("codeteams:speechEvent", wrapped);
      return () => ipcRenderer.removeListener("codeteams:speechEvent", wrapped);
    },
  },
  quotaAssistant: {
    get: () => ipcRenderer.invoke("codeteams:quota", "get"),
    save: config => ipcRenderer.invoke("codeteams:quota", "save", config),
    refresh: () => ipcRenderer.invoke("codeteams:quota", "refresh"),
    selectExecutable: () => ipcRenderer.invoke("codeteams:quota", "selectExecutable"),
    onChanged: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, snapshot: QuotaSnapshot) => listener(snapshot);
      ipcRenderer.on("codeteams:quotaChanged", wrapped);
      return () => ipcRenderer.removeListener("codeteams:quotaChanged", wrapped);
    },
  },
  toolkit: {
    list: () => ipcRenderer.invoke("codeteams:toolkit", "list"),
    save: task => ipcRenderer.invoke("codeteams:toolkit", "save", task),
    remove: id => ipcRenderer.invoke("codeteams:toolkit", "remove", id),
    run: id => ipcRenderer.invoke("codeteams:toolkit", "run", id),
    selectPath: kind => ipcRenderer.invoke("codeteams:toolkit", kind === "app" ? "selectApp" : "selectData"),
    onChanged: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, snapshot: ToolkitSnapshot) => listener(snapshot);
      ipcRenderer.on("codeteams:toolkitChanged", wrapped);
      return () => ipcRenderer.removeListener("codeteams:toolkitChanged", wrapped);
    },
  },
  terminal: {
    create: (cwd, cols, rows) =>
      ipcRenderer.invoke("codeteams:terminal", "create", cwd, cols, rows),
    write: (sessionId, data) =>
      ipcRenderer.invoke("codeteams:terminal", "write", sessionId, data),
    resize: (sessionId, cols, rows) =>
      ipcRenderer.invoke("codeteams:terminal", "resize", sessionId, cols, rows),
    close: (sessionId) =>
      ipcRenderer.invoke("codeteams:terminal", "close", sessionId),
    onData: (listener) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: TerminalDataEvent
      ) => listener(payload);
      ipcRenderer.on("codeteams:terminalData", wrapped);
      return () =>
        ipcRenderer.removeListener("codeteams:terminalData", wrapped);
    },
    onExit: (listener) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: TerminalExitEvent
      ) => listener(payload);
      ipcRenderer.on("codeteams:terminalExit", wrapped);
      return () =>
        ipcRenderer.removeListener("codeteams:terminalExit", wrapped);
    },
  },
  rpc: (method, params) => ipcRenderer.invoke("codeteams:rpc", method, params),
  onEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: CoreEvent) => {
      listener(payload);
    };
    ipcRenderer.on("codeteams:event", wrapped);
    return () => ipcRenderer.removeListener("codeteams:event", wrapped);
  },
  onCoreDisconnected: (listener) => {
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      info: { code: number | null }
    ) => {
      listener(info);
    };
    ipcRenderer.on("codeteams:core-disconnected", wrapped);
    return () =>
      ipcRenderer.removeListener("codeteams:core-disconnected", wrapped);
  },
  onNavigate: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, path: string) => {
      listener(path);
    };
    ipcRenderer.on("codeteams:navigate", wrapped);
    return () => ipcRenderer.removeListener("codeteams:navigate", wrapped);
  },
  selectProjectDirectory: () =>
    ipcRenderer.invoke("codeteams:selectProjectDirectory"),
  openExternalUrl: (url) => ipcRenderer.invoke("codeteams:openExternalUrl", url),
  openDataDirectory: () => ipcRenderer.invoke("codeteams:openDataDirectory"),
  openPathInExplorer: (targetPath) =>
    ipcRenderer.invoke("codeteams:openPathInExplorer", targetPath),
  readLocalOutputFile: (targetPath, preview = false) =>
    ipcRenderer.invoke("codeteams:readLocalOutputFile", targetPath, preview),
  getAppMeta: () => ipcRenderer.invoke("codeteams:getAppMeta"),
  getAgentLogos: () => ipcRenderer.invoke("codeteams:getAgentLogos"),
  setWindowTheme: (theme) => ipcRenderer.invoke("codeteams:setWindowTheme", theme),
};

contextBridge.exposeInMainWorld("codeteams", api);
