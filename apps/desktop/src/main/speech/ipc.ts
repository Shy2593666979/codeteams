import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { existsSync } from "node:fs";
import { SpeechService } from "./service";
import type { SpeechEvent } from "./types";

export function registerSpeech(executable: string, authorize: (event: IpcMainInvokeEvent) => void,
  createService = (path: string, emit: (event: SpeechEvent) => void) => new SpeechService(path, emit)): SpeechService {
  let owner: WebContents | undefined;
  const service = createService(executable, event => {
    if (owner && !owner.isDestroyed()) owner.send("codeteams:speechEvent", event);
    if (event.type === "stopped") owner = undefined;
  });
  const watched = new WeakSet<WebContents>();
  ipcMain.handle("codeteams:speech", (event, method: unknown, id: unknown, language: unknown) => {
    authorize(event);
    const available = process.platform === "win32" && existsSync(executable);
    if (method === "available") return available;
    if (method === "openVoiceTyping") {
      if (!available) throw new Error("Windows voice typing is unavailable.");
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window?.isFocused()) throw new Error("Focus CodeTeams before opening voice typing.");
      const handle = window.getNativeWindowHandle();
      return service.openVoiceTyping((handle.length >= 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString());
    }
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error("Invalid speech session.");
    if (method === "start") {
      if (!available) throw new Error("Speech input is unavailable on this device.");
      if (language !== "zh-CN" && language !== "en-US") throw new Error("Unsupported speech language.");
      if (owner && owner !== event.sender) throw new Error("Speech input is in use.");
      owner = event.sender;
      if (!watched.has(owner)) {
        watched.add(owner);
        const source = owner;
        const cancel = () => { if (owner === source) { service.cancel(); owner = undefined; } };
        source.once("destroyed", cancel);
        source.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) cancel(); });
      }
      service.start(id, language);
    } else if (owner === event.sender) {
      if (method === "stop") service.stop(id);
      else if (method === "cancel") service.cancel(id);
      else throw new Error("Unknown speech operation.");
    }
  });
  return service;
}
