import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, copyFileSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { createDefaultTasks, type ToolkitProvider, type ToolkitProviderId, type ToolkitRun, type ToolkitSnapshot, type ToolkitTask } from "./types";
import { ToolkitError, safeError } from "./errors";

export function validateTask(value: unknown): ToolkitTask {
  if (!value || typeof value !== "object") throw new ToolkitError("任务配置格式无效。");
  const t = value as ToolkitTask;
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(t.id) || !["workbuddy", "trae"].includes(t.providerId) || !["daily", "on_startup", "manual"].includes(t.triggerMode)
    || typeof t.enabled !== "boolean" || typeof t.name !== "string" || !t.name.trim() || t.name.length > 100
    || typeof t.description !== "string" || t.description.length > 1000 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t.scheduleTime)) throw new ToolkitError("请填写有效的任务名称和执行时间。");
  for (const p of [t.appPath, t.dataPath]) {
    if (typeof p !== "string" || p.length > 2048 || /[\r\n\0]/.test(p) || (p && !isAbsolute(p))) throw new ToolkitError("客户端和数据路径必须是绝对路径。");
  }
  return { id: t.id, providerId: t.providerId, name: t.name.trim(), description: t.description, enabled: t.enabled, triggerMode: t.triggerMode, scheduleTime: t.scheduleTime, appPath: t.appPath, dataPath: t.dataPath };
}

const localDay = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export class ToolkitService {
  private tasks: ToolkitTask[];
  private runs: ToolkitRun[] = [];
  private active = new Map<string, AbortController>();
  private activeProviders = new Set<ToolkitProviderId>();
  private timer?: ReturnType<typeof setInterval>;
  private startupPending = new Set<string>();
  private disposed = false;
  private file: string;

  constructor(dir: string, private providers: Record<ToolkitProviderId, ToolkitProvider>, private changed: (snapshot: ToolkitSnapshot) => void = () => {}, private clock: () => Date = () => new Date()) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "state.json");
    this.tasks = createDefaultTasks();
    if (existsSync(this.file)) {
      try {
        const state = JSON.parse(readFileSync(this.file, "utf8"));
        if (state.version !== 1 || !Array.isArray(state.tasks) || !Array.isArray(state.runs)) throw new Error();
        this.tasks = state.tasks.map(validateTask);
        for (const task of this.tasks) {
          if (task.providerId === "workbuddy" && task.name === "WorkBuddy 自动领积分") task.name = "WorkBuddy 每日领积分";
        }
        if (new Set(this.tasks.map(t => t.id)).size !== this.tasks.length) throw new Error();
        this.runs = state.runs.slice(0, 100).filter((r: ToolkitRun) => typeof r.id === "string" && typeof r.taskId === "string" && typeof r.startedAt === "string" && Number.isFinite(Date.parse(r.startedAt)) && typeof r.summary === "string" && ["running", "success", "already", "skipped", "failed", "interrupted"].includes(r.status));
        for (const run of this.runs) if (run.status === "running") { run.status = "interrupted"; run.summary = "上次执行因应用退出而中断，请先查询客户端状态后重试。"; run.finishedAt = this.clock().toISOString(); }
      } catch {
        // Preserve damaged configuration for recovery and never enable defaults.
        copyFileSync(this.file, `${this.file}.invalid-${Date.now()}`);
        this.tasks = createDefaultTasks();
        this.runs = [];
      }
    }
    this.persist();
  }

  snapshot(): ToolkitSnapshot {
    return structuredClone({ tasks: this.tasks, runs: this.runs, runningTaskIds: [...this.active.keys()] });
  }
  private persist(): void {
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: 1, tasks: this.tasks, runs: this.runs }, null, 2), { mode: 0o600 });
    renameSync(temporary, this.file);
  }
  private publish(): void { this.changed(this.snapshot()); }
  save(value: unknown): ToolkitSnapshot {
    const task = validateTask(value);
    if (this.active.has(task.id)) throw new ToolkitError("任务执行中，完成后才能修改配置。");
    const index = this.tasks.findIndex(t => t.id === task.id);
    if (index < 0 && this.tasks.length >= 50) throw new ToolkitError("工具任务最多保留 50 个。");
    if (index < 0) this.tasks.push(task); else this.tasks[index] = task;
    this.persist(); this.publish(); return this.snapshot();
  }
  remove(id: unknown): ToolkitSnapshot {
    if (typeof id !== "string" || this.active.has(id)) throw new ToolkitError("任务执行中或编号无效，无法移除。");
    this.tasks = this.tasks.filter(t => t.id !== id);
    this.persist(); this.publish(); return this.snapshot();
  }
  async run(id: unknown, source: ToolkitRun["source"] = "manual"): Promise<ToolkitSnapshot> {
    const task = this.tasks.find(t => t.id === id);
    if (!task || this.disposed) throw new ToolkitError("任务不存在或执行引擎已停止。");
    if (this.activeProviders.has(task.providerId)) throw new ToolkitError("该客户端已有任务执行中，请等待完成。");
    const controller = new AbortController();
    const run: ToolkitRun = { id: randomUUID(), taskId: task.id, source, status: "running", startedAt: this.clock().toISOString(), summary: "正在检查签到状态…" };
    this.active.set(task.id, controller); this.activeProviders.add(task.providerId);
    this.runs.unshift(run); this.runs = this.runs.slice(0, 100);
    try {
      // Journal before making any remote change; restart recovers uncertain runs.
      this.persist(); this.publish();
      const result = await this.providers[task.providerId].run(structuredClone(task), AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]));
      Object.assign(run, result);
    } catch (error) { run.status = "failed"; run.summary = safeError(error); }
    finally {
      run.finishedAt = this.clock().toISOString();
      this.active.delete(task.id); this.activeProviders.delete(task.providerId);
      this.persist(); this.publish();
    }
    return this.snapshot();
  }
  start(): void {
    if (this.timer || this.disposed) return;
    this.startupPending = new Set(this.tasks.filter(t => t.enabled && t.triggerMode === "on_startup").map(t => t.id));
    void this.tick();
    this.timer = setInterval(() => { void this.tick(); }, 30_000);
    this.timer.unref?.();
  }
  async tick(): Promise<void> {
    if (this.disposed) return;
    const now = this.clock();
    const today = localDay(now);
    for (const task of this.tasks) {
      if (!task.enabled || task.triggerMode === "manual" || this.activeProviders.has(task.providerId)) continue;
      if (task.triggerMode === "on_startup") {
        if (!this.startupPending.delete(task.id)) continue;
      } else {
        const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        if (time < task.scheduleTime) continue;
        const todayRuns = this.runs.filter(r => r.taskId === task.id && localDay(new Date(r.startedAt)) === today);
        if (todayRuns.some(r => ["success", "already", "skipped", "interrupted"].includes(r.status))) continue;
        const autoRuns = todayRuns.filter(r => r.source !== "manual");
        if (autoRuns.length >= 3 || (todayRuns[0] && now.getTime() - Date.parse(todayRuns[0].startedAt) < 15 * 60_000)) continue;
      }
      // Each run handles its own failure, and concurrent ticks share provider locks.
      await this.run(task.id, task.triggerMode === "on_startup" ? "startup" : "schedule").catch(() => {});
    }
  }
  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    for (const controller of this.active.values()) controller.abort();
  }
}
