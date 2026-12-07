import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { existsSync } from "node:fs";
import { SpeechService } from "./service";

export function registerSpeech(executable: string, authorize: (event: IpcMainInvokeEvent) => void): SpeechService {
  let owner: WebContents | undefined;
  const service = new SpeechService(executable, event => {
    if (owner && !owner.isDestroyed()) owner.send("codeteams:speechEvent", event);
    if (event.type === "stopped") owner = undefined;
  });
  const watched = new WeakSet<WebContents>();
  ipcMain.handle("codeteams:speech", (event, method: unknown, id: unknown, language: unknown) => {
    authorize(event);
    const available = process.platform === "win32" && existsSync(executable);
    if (method === "available") return available;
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
