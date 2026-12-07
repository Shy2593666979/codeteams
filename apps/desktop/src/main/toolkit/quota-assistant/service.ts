import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { findCodex, readQuota, triggerWindow } from "./codex";
import type { QuotaConfig, QuotaObservation, QuotaSnapshot, QuotaNotice } from "./types";

export const defaultQuotaConfig: QuotaConfig = { enabled: false, time: "07:30", weekdaysOnly: true, remind: true, desktop: true, executable: "" };
export function validateQuotaConfig(c: QuotaConfig): QuotaConfig {
  if (!c || ![c.enabled, c.weekdaysOnly, c.remind, c.desktop].every(v => typeof v === "boolean") || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(c.time) || typeof c.executable !== "string" || c.executable.length > 2048 || /[\r\n\0]/.test(c.executable) || (c.executable && (!isAbsolute(c.executable) || !/\.exe$/i.test(c.executable)))) throw new Error("额度助手配置无效，请检查时间和 Codex 路径。");
  return { enabled: c.enabled, time: c.time, weekdaysOnly: c.weekdaysOnly, remind: c.remind, desktop: c.desktop, executable: c.executable };
}
export function windowIdle(previous: QuotaObservation | null, current: QuotaObservation): boolean {
  if (!previous || previous.account !== current.account || previous.bucket !== current.bucket || previous.used !== 0 || current.used !== 0 || current.observedAt - previous.observedAt < 30_000 || current.observedAt - previous.observedAt > 180_000) return false;
  // A moving future reset timestamp is evidence of an unopened window. A fixed
  // future reset (even rounded to 0%) is not permission to send another request.
  const elapsed = current.observedAt - previous.observedAt;
  return current.resetsAt + 60_000 < current.observedAt || Math.abs((current.resetsAt - previous.resetsAt) - elapsed) < 5_000;
}
export function quotaRecovered(a: QuotaObservation | null, b: QuotaObservation): boolean {
  return !!a && a.account === b.account && a.bucket === b.bucket && b.used <= a.used - 1 && b.observedAt > a.observedAt;
}
type Stored = { version: 1; config: QuotaConfig; observation: QuotaObservation | null; notices: QuotaNotice[]; notified: string[]; attemptedAt: number; attemptedDay: string };
export interface QuotaBackend { read(path: string, signal: AbortSignal): Promise<QuotaObservation>; trigger(path: string, cwd: string, signal: AbortSignal): Promise<void>; find(path: string): string }
export class QuotaAssistant {
  private state: Stored = { version: 1, config: { ...defaultQuotaConfig }, observation: null, notices: [], notified: [], attemptedAt: 0, attemptedDay: "" };
  private busy = false;
  private message = "尚未连接；点击刷新检查 Codex 额度。";
  private timer?: ReturnType<typeof setInterval>;
  private lifetime = new AbortController();
  private file: string;
  constructor(private dir: string, private changed: (s: QuotaSnapshot) => void, private notify: (n: QuotaNotice, desktop: boolean) => void, private backend: QuotaBackend = { read: readQuota, trigger: triggerWindow, find: findCodex }) {
    mkdirSync(dir, { recursive: true }); this.file = join(dir, "state.json");
    if (existsSync(this.file)) {
      try {
        const raw = JSON.parse(readFileSync(this.file, "utf8"));
        if (raw.version !== 1 || !Array.isArray(raw.notices) || !Array.isArray(raw.notified) || !Number.isFinite(raw.attemptedAt) || typeof raw.attemptedDay !== "string") throw new Error();
        const o = raw.observation;
        if (o !== null && (!o || typeof o.account !== "string" || o.bucket !== "codex" || !Number.isFinite(o.used) || o.used < 0 || o.used > 100 || !Number.isFinite(o.resetsAt) || !Number.isFinite(o.observedAt))) throw new Error();
        this.state = { ...raw, config: validateQuotaConfig(raw.config), notices: raw.notices.filter((n: QuotaNotice) => n && typeof n.id === "string" && typeof n.title === "string" && typeof n.body === "string" && Number.isFinite(Date.parse(n.at))).slice(0, 20), notified: raw.notified.filter((key: unknown) => typeof key === "string").slice(-100) };
        this.message = "已读取配置，额度待刷新。";
      } catch { this.message = "保存的配置无法读取，自动触发已关闭；请重新配置。"; }
    }
  }
  snapshot(): QuotaSnapshot { return structuredClone({ config: this.state.config, observation: this.state.observation, busy: this.busy, message: this.message, notices: this.state.notices }); }
  private persist() { writeFileSync(this.file + ".tmp", JSON.stringify(this.state), { mode: 0o600 }); renameSync(this.file + ".tmp", this.file); }
  private publish() { this.changed(this.snapshot()); }
  save(config: QuotaConfig) {
    if (this.busy) throw new Error("正在检查额度，请稍后保存。");
    this.state.config = validateQuotaConfig(config); this.persist(); this.publish(); return this.snapshot();
  }
  start() { if (!this.timer) { this.timer = setInterval(() => { if (this.state.config.enabled) void this.refresh(true); }, 60_000); this.timer.unref?.(); } }
  dispose() { clearInterval(this.timer); this.lifetime.abort(); }
  async refresh(scheduled = false): Promise<QuotaSnapshot> {
    if (this.busy || this.lifetime.signal.aborted) return this.snapshot();
    this.busy = true; this.publish();
    try {
      const config = this.state.config;
      const path = this.backend.find(config.executable);
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(30_000)]);
      const observation = await this.backend.read(path, signal);
      const previous = this.state.observation;
      this.state.observation = observation;
      this.message = "额度已更新。";
      if (quotaRecovered(previous, observation) && config.remind) {
        const key = `${observation.account}:${previous!.resetsAt}`;
        if (!this.state.notified.includes(key)) {
          const notice = { id: randomUUID(), title: "Codex 额度已恢复", body: `五小时额度剩余 ${Math.round(100 - observation.used)}%，已根据最新额度读取确认。`, at: new Date().toISOString() };
          this.state.notified.push(key); this.state.notified = this.state.notified.slice(-100);
          this.state.notices = [notice, ...this.state.notices].slice(0, 20);
          this.persist();
          try { this.notify(notice, config.desktop); } catch { /* The persistent inbox remains available. */ }
        }
      }
      const now = new Date(observation.observedAt);
      const minute = now.getHours() * 60 + now.getMinutes();
      const [h, m] = config.time.split(":").map(Number);
      const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
      const due = scheduled && config.enabled && (!config.weekdaysOnly || ![0, 6].includes(now.getDay())) && minute >= h! * 60 + m! && minute < h! * 60 + m! + 15 && this.state.attemptedDay !== day;
      if (due) {
        if (observation.used > 0) this.message = "窗口已在使用，本次不发送轻量请求。";
        else if (!windowIdle(previous, observation)) this.message = "尚未确认窗口空闲，等待下一次额度检查。";
        else if (observation.observedAt - this.state.attemptedAt >= 301 * 60_000) {
          // Persist BEFORE sending; a crash/timeout must never cause a blind retry.
          this.state.attemptedDay = day; this.state.attemptedAt = observation.observedAt; this.persist();
          await this.backend.trigger(path, join(this.dir, "workspace"), AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(90_000)]));
          this.message = "轻量请求已完成；窗口开始时间等待官方额度确认。";
        }
      }
      this.persist();
    } catch (error) { this.message = error instanceof Error ? error.message : "额度读取失败，已跳过自动触发。"; }
    finally { this.busy = false; this.publish(); }
    return this.snapshot();
  }
}
