import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolkitService, validateTask } from "../../apps/desktop/src/main/toolkit/service";
import { createDefaultTasks, type ToolkitProvider, type ToolkitResult } from "../../apps/desktop/src/main/toolkit/types";
import { createTraeProvider } from "../../apps/desktop/src/main/toolkit/providers/trae";
import { readTraeAuth, decryptTraeEnvelope } from "../../apps/desktop/src/main/toolkit/providers/trae-auth";
import { createWorkBuddyProvider } from "../../apps/desktop/src/main/toolkit/providers/workbuddy";

const temp = () => mkdtempSync(join(tmpdir(), "ct-toolkit-unit-"));
const success = async (): Promise<ToolkitResult> => ({ status: "success", summary: "签到完成", credits: 100 });
const providers = (run: ToolkitProvider["run"] = success) => ({ workbuddy: { id: "workbuddy" as const, run }, trae: { id: "trae" as const, run } });

test("toolkit persists opt-in schedules, catches up once and skips a completed day after restart", async () => {
  const dir = temp();
  let now = new Date(2026, 10, 30, 8, 0);
  let calls = 0;
  const adapters = providers(async () => { calls++; return success(); });
  const service = new ToolkitService(dir, adapters, undefined, () => now);
  expect(service.snapshot().tasks.every(t => !t.enabled)).toBe(true);
  const task = service.snapshot().tasks[0]!;
  service.save({ ...task, enabled: true });
  await service.tick(); expect(calls).toBe(0);
  now = new Date(2026, 10, 30, 11, 30);
  await service.tick(); await service.tick(); expect(calls).toBe(1);
  service.dispose();
  const reloaded = new ToolkitService(dir, adapters, undefined, () => now);
  await reloaded.tick(); expect(calls).toBe(1);
  now = new Date(2026, 11, 1, 11, 30);
  await reloaded.tick(); expect(calls).toBe(2);
  reloaded.remove(task.id);
  expect(new ToolkitService(dir, adapters).snapshot().tasks.some(t => t.id === task.id)).toBe(false);
});

test("toolkit prevents concurrent runs of the same client and prevents editing a running task", async () => {
  let finish!: (result: ToolkitResult) => void;
  const service = new ToolkitService(temp(), providers(() => new Promise(resolve => { finish = resolve; })));
  const task = service.snapshot().tasks[0]!;
  service.save({ ...task, id: "other-workbuddy" });
  const run = service.run(task.id);
  await expect(service.run("other-workbuddy")).rejects.toThrow("已有任务执行中");
  expect(() => service.save(task)).toThrow("任务执行中");
  finish(await success()); await run;
  expect(service.snapshot().runningTaskIds).toEqual([]);
});

test("startup tasks enabled during a session wait until the next application launch", async () => {
  const dir = temp(); let calls = 0;
  const adapters = providers(async () => { calls++; return success(); });
  const first = new ToolkitService(dir, adapters);
  first.start();
  first.save({ ...first.snapshot().tasks[0]!, triggerMode: "on_startup", enabled: true });
  await first.tick(); expect(calls).toBe(0);
  first.dispose();
  const next = new ToolkitService(dir, adapters);
  next.start(); await next.tick(); await next.tick();
  expect(calls).toBe(1);
  next.dispose();
});

test("toolkit limits automatic failures to three per day with a 15-minute cooldown and redacts raw errors", async () => {
  let now = new Date(2026, 10, 30, 10, 0);
  const dir = temp(); let calls = 0;
  const service = new ToolkitService(dir, providers(async () => { calls++; throw new Error("Authorization: secret-access-token"); }), undefined, () => now);
  service.save({ ...service.snapshot().tasks[0]!, enabled: true });
  await service.tick(); await service.tick(); expect(calls).toBe(1);
  for (let i = 1; i <= 4; i++) { now = new Date(2026, 10, 30, 10, i * 15); await service.tick(); }
  expect(calls).toBe(3);
  expect(readFileSync(join(dir, "state.json"), "utf8")).not.toContain("secret-access-token");
});

test("toolkit recovers uncertain executions without automatically repeating a claim", async () => {
  const dir = temp(); const task = { ...createDefaultTasks()[0]!, enabled: true };
  const date = new Date(2026, 10, 30, 10, 0);
  writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, tasks: [task], runs: [{ id: "run", taskId: task.id, source: "schedule", startedAt: date.toISOString(), status: "running", summary: "pending" }] }));
  let calls = 0;
  const service = new ToolkitService(dir, providers(async () => { calls++; return success(); }), undefined, () => date);
  expect(service.snapshot().runs[0]!.status).toBe("interrupted");
  await service.tick(); expect(calls).toBe(0);
});

test("invalid config never enables default tasks and task validation rejects unsafe paths", () => {
  const dir = temp();
  writeFileSync(join(dir, "state.json"), '{"version":1,"tasks":[{}],"runs":[]}');
  const service = new ToolkitService(dir, providers());
  expect(service.snapshot().tasks.every(t => !t.enabled)).toBe(true);
  expect(() => validateTask({ ...createDefaultTasks()[0]!, scheduleTime: "25:00" })).toThrow();
  expect(() => validateTask({ ...createDefaultTasks()[0]!, appPath: "powershell -Command anything" })).toThrow();
  expect(validateTask({ ...createDefaultTasks()[0]!, cdpPort: 19222 })).not.toHaveProperty("cdpPort");
});

test("TRAE reads the selected client's identity, requires a real device id and rejects damaged encryption", async () => {
  const root = temp(); const storage = join(root, "User", "globalStorage");
  mkdirSync(storage, { recursive: true });
  writeFileSync(join(storage, "storage.json"), JSON.stringify({ "iCubeAuthInfo://icube.cloudide": JSON.stringify({ token: "test-opaque-token" }) }));
  await expect(readTraeAuth(root)).rejects.toThrow("真实设备标识");
  const logs = join(root, "logs", "aha_log"); mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "aha_electron_20261130.log"), "InitDeviceId: ok device_id: 1234567890123456");
  expect(await readTraeAuth(root)).toEqual({ token: "test-opaque-token", deviceId: "1234567890123456" });
  expect(() => decryptTraeEnvelope("not-an-envelope")).toThrow("解密失败");
});

test("TRAE queries before claiming and verifies arrival; already claimed never sends a claim", async () => {
  const task = createDefaultTasks()[1]!; const paths: string[] = [];
  const responses = [{ checked_in: false, enable: true, credits: 150 }, { code: 0 }, { checked_in: true }];
  const request = (async (url: string | URL | Request, options?: RequestInit) => {
    paths.push(String(url));
    expect(options?.redirect).toBe("error");
    expect(JSON.parse(String(options?.body))).toEqual({ req_source: 2 });
    return Response.json(responses.shift());
  }) as typeof fetch;
  const provider = createTraeProvider({ auth: async () => ({ token: "test", deviceId: "12345678" }), request });
  expect((await provider.run(task, new AbortController().signal)).status).toBe("success");
  expect(paths.map(path => path.split("/").pop())).toEqual(["status", "claim", "status"]);
  responses.push({ checked_in: true }); paths.length = 0;
  expect((await provider.run(task, new AbortController().signal)).status).toBe("already");
  expect(paths).toHaveLength(1);
});

test("TRAE does not report unverified claims or ineligible accounts as successful", async () => {
  const replies: unknown[] = [{ checked_in: false, enable: true }, { code: 0 }, { checked_in: false }];
  const provider = createTraeProvider({ auth: async () => ({ token: "test", deviceId: "12345678" }), request: (async () => Response.json(replies.shift())) as unknown as typeof fetch });
  await expect(provider.run(createDefaultTasks()[1]!, new AbortController().signal)).rejects.toThrow("尚未确认到账");
  replies.push({ checked_in: false, enable: false });
  await expect(provider.run(createDefaultTasks()[1]!, new AbortController().signal)).rejects.toThrow("暂不支持签到");
  replies.push({ code: 9074, message: "private upstream detail" });
  await expect(provider.run(createDefaultTasks()[1]!, new AbortController().signal)).rejects.toThrow("9074");
});

test("WorkBuddy uses v2 APIs, skips already claimed and requires an explicit claim receipt", async () => {
  const calls: string[] = [];
  const replies: unknown[] = [{ data: { today_checked_in: false } }, { credit: 100 }, { data: { today_checked_in: true } }];
  const provider = createWorkBuddyProvider({ auth: async () => ({ token: "test", uid: "test-user" }), request: (async (url: unknown) => { calls.push(String(url)); return Response.json(replies.shift()); }) as unknown as typeof fetch });
  const task = createDefaultTasks()[0]!;
  expect((await provider.run(task, new AbortController().signal)).credits).toBe(100);
  expect(calls[1]).toBe("https://copilot.tencent.com/v2/billing/meter/daily-checkin");
  replies.push({ today_checked_in: true }); calls.length = 0;
  expect((await provider.run(task, new AbortController().signal)).status).toBe("already");
  expect(calls).toHaveLength(1);
  replies.push({ today_checked_in: false }, { code: 0 });
  await expect(provider.run(task, new AbortController().signal)).rejects.toThrow("未返回领取凭证");
});
