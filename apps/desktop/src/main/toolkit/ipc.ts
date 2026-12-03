import { dialog, ipcMain, type IpcMainInvokeEvent, type BrowserWindow } from "electron";
import { ToolkitService } from "./service";
import { safeError } from "./errors";
import { toolkitProviders } from "./providers";
import { join } from "node:path";

export function registerToolkit(dir: string, authorize: (event: IpcMainInvokeEvent) => void, window: () => BrowserWindow | null): ToolkitService {
  const service = new ToolkitService(join(dir, "toolkit"), toolkitProviders, snapshot => {
    const current = window();
    if (current && !current.isDestroyed()) current.webContents.send("codeteams:toolkitChanged", snapshot);
  });
  ipcMain.handle("codeteams:toolkit", async (event, method: unknown, payload: unknown) => {
    authorize(event);
    try {
      switch (method) {
        case "list": return service.snapshot();
        case "save": return service.save(payload);
        case "remove": return service.remove(payload);
        case "run": return await service.run(payload);
        case "selectApp": {
          const result = await dialog.showOpenDialog({ properties: ["openFile"], title: "选择 WorkBuddy 客户端可执行文件", ...(process.platform === "win32" ? { filters: [{ name: "应用程序", extensions: ["exe"] }] } : {}) });
          return result.canceled ? null : result.filePaths[0] ?? null;
        }
        case "selectData": {
          const result = await dialog.showOpenDialog({ properties: ["openDirectory"], title: "选择 TRAE 数据目录（包含 User 子目录）" });
          return result.canceled ? null : result.filePaths[0] ?? null;
        }
        default: throw new Error();
      }
    } catch (error) { throw new Error(safeError(error)); }
  });
  return service;
}
