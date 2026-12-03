import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname, isAbsolute } from "node:path";
import { ToolkitError } from "../errors";
import { record } from "./http";

// TRAE's local tc envelope format; algorithm reference and MIT notice: ../NOTICE.md.
const SALT_A = [82,9,106,213,48,54,165,56,191,64,163,158,129,243,215,251,124,227,57,130,155,47,255,135,52,142,67,68,196,222,233,203,84,123,148,50,166,194,35,61,238,76,149,11,66,250,195,78,8,46,161,102,40,217,36,178,118,91,162,73,109,139,209,37];
const SALT_B = [31,221,168,51,136,7,199,49,177,18,16,89,39,128,236,95,96,81,127,169,25,181,74,13,45,229,122,159,147,201,156,239,160,224,59,77,174,42,245,176,200,235,187,60,131,83,153,97,23,43,4,126,186,119,214,38,225,105,20,99,85,33,12,125];
const sha = (value: Buffer) => createHash("sha512").update(value).digest();

export function decryptTraeEnvelope(raw: string): string {
  try {
    const blob = Buffer.from(raw, "base64");
    if (blob.length < 54 || blob[0] !== 116 || blob[1] !== 99) throw new Error();
    const material = sha(Buffer.concat([sha(blob.subarray(6, 38)), Buffer.from(SALT_A.map((v, i) => v ^ SALT_B[i]!))]));
    const decipher = createDecipheriv("aes-128-cbc", material.subarray(0, 16), material.subarray(16, 32));
    const plain = Buffer.concat([decipher.update(blob.subarray(38)), decipher.final()]);
    const data = plain.subarray(64);
    if (plain.length < 64 || !timingSafeEqual(plain.subarray(0, 64), sha(data))) throw new Error();
    return data.toString("utf8");
  } catch { throw new ToolkitError("TRAE 登录态解密失败，客户端存储格式可能已更新；请重新登录或更新适配器。"); }
}

async function readLimited(file: string, limit = 5_000_000): Promise<string> {
  if ((await stat(file)).size > limit) throw new Error("oversized local file");
  return (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
}

export interface TraeAuth { token: string; deviceId: string; region?: string }

export async function readTraeAuth(dataPath: string, roots?: string[]): Promise<TraeAuth> {
  const base = process.platform === "win32" ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
    : process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const candidates = dataPath ? [dataPath] : roots ?? ["TRAE SOLO CN", "Trae CN", "TRAE CN", "TRAE"].map(name => join(base, name));
  let failure: unknown;
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) continue;
    const storageFile = candidate.endsWith(".json") ? candidate : join(candidate, "User", "globalStorage", "storage.json");
    let storage: Record<string, unknown>;
    try { storage = record(JSON.parse(await readLimited(storageFile))); } catch { continue; }
    try {
      const raw = storage["iCubeAuthInfo://icube.cloudide"];
      const info = typeof raw === "string" ? record(JSON.parse(raw.trim().startsWith("{") ? raw : decryptTraeEnvelope(raw))) : record(raw);
      const token = typeof info.token === "string" ? info.token : undefined;
      if (!token || /[\r\n]/.test(token)) throw new ToolkitError("TRAE 未登录，请先在国内版客户端完成登录。");
      const jwt = token.split(".");
      if (jwt.length === 3) {
        let expires: unknown;
        try { expires = record(JSON.parse(Buffer.from(jwt[1]!, "base64url").toString())).exp; } catch { /* Upstream validates opaque tokens. */ }
        if (typeof expires === "number" && expires * 1000 <= Date.now()) throw new ToolkitError("TRAE 登录态已过期，请打开客户端重新登录。");
      }
      // Use only identifiers issued by the actual client, never fabricate one.
      const appRoot = dirname(dirname(dirname(storageFile)));
      let deviceId: string | undefined;
      const rawDevice = storage["iCubeAuthInfo://icube-dc"];
      const direct = typeof rawDevice === "string" ? rawDevice : "";
      if (/^\d{6,24}$/.test(direct)) deviceId = direct;
      if (!deviceId) {
        for (const key of Object.keys(storage)) {
          const match = key.match(/^iCubeAuthInfo:\/\/icube-dc\/(\d{6,24})$/);
          if (match) { deviceId = match[1]; break; }
        }
      }
      if (!deviceId) {
        const logDir = join(appRoot, "logs", "aha_log");
        let names: string[] = [];
        try { names = (await readdir(logDir)).filter(n => /^aha_electron_.*\.log$/.test(n)).sort().reverse().slice(0, 8); } catch { /* No logs yet. */ }
        for (const name of names) {
          try {
            const log = await readLimited(join(logDir, name), 8_000_000);
            const match = log.match(/InitDeviceId[^\n]*?device_id:\s*(\d{6,24})/);
            if (match) { deviceId = match[1]; break; }
          } catch { /* Try next recent log. */ }
        }
      }
      if (!deviceId) throw new ToolkitError("未找到 TRAE 真实设备标识，请打开一次客户端，再重新执行。");
      const region = record(info.userRegion).region;
      return { token, deviceId, ...(typeof region === "string" ? { region } : {}) };
    } catch (error) { failure = error; }
  }
  if (failure instanceof ToolkitError) throw failure;
  throw new ToolkitError("未找到 TRAE 国内版登录数据，请先登录客户端，或在配置中选择其数据目录。");
}
