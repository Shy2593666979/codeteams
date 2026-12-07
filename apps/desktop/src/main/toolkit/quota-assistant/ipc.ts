import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { QuotaAssistant } from "./service";
import type { QuotaNotice } from "./types";

export function registerQuotaAssistant(dir: string, authorize: (e: IpcMainInvokeEvent) => void, window: () => BrowserWindow | null, notify: (n: QuotaNotice) => void) {
  const service = new QuotaAssistant(join(dir, "toolkit/quota-assistant"), snapshot => {
    const w = window(); if (w && !w.isDestroyed()) w.webContents.send("codeteams:quotaChanged", snapshot);
  }, (notice, desktop) => { if (desktop) notify(notice); });
  ipcMain.handle("codeteams:quota", async (event, method, payload) => {
    authorize(event);
    switch (method) {
      case "get": return service.snapshot();
      case "save": return service.save(payload);
      case "refresh": return service.refresh();
      case "selectExecutable": {
        const result = await dialog.showOpenDialog({ title: "选择 Codex CLI 可执行文件", properties: ["openFile"], filters: [{ name: "Codex", extensions: ["exe"] }] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      }
      default: throw new Error("未知额度助手操作");
    }
  });
  service.start(); return service;
}
