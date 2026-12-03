import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseWindowsWorkBuddyPaths, resolveWorkBuddyExecutable, resolveWorkBuddyRuntime } from "../../apps/desktop/src/main/toolkit/providers/workbuddy-path";

test("WorkBuddy finds a custom install through running-process/registry discovery", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-wb-path-"));
  const path = join(dir, "WorkBuddy.exe"); writeFileSync(path, "fixture");
  const candidates = parseWindowsWorkBuddyPaths(JSON.stringify([path, `"${path}",0`, path, join(dir, "uninstall.exe")]));
  expect(candidates).toEqual([path]);
  expect(await resolveWorkBuddyExecutable("", { platform: "win32", defaults: [join(dir, "missing.exe")], probe: async () => candidates })).toBe(path);
});

test("WorkBuddy update launcher resolves only the activated version's actual Electron binary", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-wb-versioned-"));
  const launcher = join(dir, "WorkBuddy.exe"); writeFileSync(launcher, "launcher");
  for (const version of ["5.12.1", "5.13.0"]) {
    const root = join(dir, "versions", version); mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "WorkBuddy-app.exe"), "runtime");
    writeFileSync(join(root, "icudtl.dat"), "fixture");
  }
  writeFileSync(join(dir, "activation.record"), "WB-ACTIVATION-1\n1\nhealthy\n5.12.1\n-\n0\n");
  expect(await resolveWorkBuddyRuntime(launcher)).toBe(join(dir, "versions", "5.12.1", "WorkBuddy-app.exe"));
  writeFileSync(join(dir, "activation.record"), "WB-ACTIVATION-1\n1\nhealthy\n5.99.0\n-\n0\n");
  await expect(resolveWorkBuddyRuntime(launcher)).rejects.toThrow("可能正在更新");
});

test("explicit WorkBuddy path wins; invalid configuration and directories are not launched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-wb-explicit-"));
  const path = join(dir, "WorkBuddy.exe"); writeFileSync(path, "fixture");
  expect(await resolveWorkBuddyExecutable(path, { probe: async () => { throw new Error("should not probe"); } })).toBe(path);
  const folder = join(dir, "folder.exe"); mkdirSync(folder);
  await expect(resolveWorkBuddyExecutable(folder, { platform: "win32", probe: async () => [path] })).rejects.toThrow("配置的 WorkBuddy 客户端路径无效");
  expect(parseWindowsWorkBuddyPaths("invalid JSON")).toEqual([]);
});
