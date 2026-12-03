import { contextBridge, ipcRenderer } from "electron";
import type { CoreEvent, RpcMethod, RpcParams } from "@codeteams/shared";
import type { AgentLogoAssetEntry } from "../main/logos";
import type { ToolkitApi, ToolkitSnapshot } from "../main/toolkit/types";
import type {
  TerminalBridgeApi,
  TerminalDataEvent,
  TerminalExitEvent,
} from "../main/terminal";
import type { LocalOutputFileResult } from "../main/local-output";

export interface CodeTeamsBridgeApi {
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
}

const api: CodeTeamsBridgeApi = {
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
};

contextBridge.exposeInMainWorld("codeteams", api);
