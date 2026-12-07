import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseQuota } from "../../apps/desktop/src/main/toolkit/quota-assistant/codex";
import { QuotaAssistant, defaultQuotaConfig, quotaRecovered, validateQuotaConfig, windowIdle, type QuotaBackend } from "../../apps/desktop/src/main/toolkit/quota-assistant/service";
import type { QuotaObservation } from "../../apps/desktop/src/main/toolkit/quota-assistant/types";

const observation = (used = 0, now = new Date(2026, 11, 7, 7, 30).getTime()): QuotaObservation => ({ account: "a", bucket: "codex", used, observedAt: now, resetsAt: now + 300 * 60_000 });
test("quota parser selects only a confirmed 300-minute Codex window", () => {
  const window = { usedPercent: 30, windowDurationMins: 300, resetsAt: 1800000000 };
  expect(parseQuota({ rateLimits: { primary: window } }, "a", 100).used).toBe(30);
  expect(() => parseQuota({ rateLimits: { primary: { ...window, windowDurationMins: 10080 } } }, "a", 100)).toThrow();
  expect(() => parseQuota({ rateLimitsByLimitId: { review: { primary: window } } }, "a", 100)).toThrow();
  expect(() => parseQuota({ rateLimits: { primary: { ...window, usedPercent: null } } }, "a", 100)).toThrow();
});
test("a single zero or fixed future reset never authorizes generation", () => {
  const a = observation(); const b = observation(0, a.observedAt + 60_000);
  expect(windowIdle(null, a)).toBe(false);
  expect(windowIdle(a, { ...b, resetsAt: a.resetsAt })).toBe(false);
  expect(windowIdle(a, b)).toBe(true);
  expect(windowIdle(a, { ...b, account: "other" })).toBe(false);
  expect(windowIdle(a, observation(0, a.observedAt + 3600_000))).toBe(false);
});
test("recovery requires observed usage decrease for the same account", () => {
  const a = observation(90); const b = observation(0, a.observedAt + 60_000);
  expect(quotaRecovered(a, b)).toBe(true);
  expect(quotaRecovered(null, b)).toBe(false);
  expect(quotaRecovered(a, { ...b, account: "b" })).toBe(false);
  expect(quotaRecovered(a, { ...b, used: 95 })).toBe(false);
});
function fixture(readings: QuotaObservation[], throws = false) {
  let triggers = 0, notices = 0;
  const backend: QuotaBackend = { find: () => "fake", read: async () => { const next = readings.shift(); if (!next) throw new Error("offline"); return next; }, trigger: async () => { triggers++; if (throws) throw new Error("uncertain"); } };
  const dir = mkdtempSync(join(tmpdir(), "quota-test-"));
  const create = () => new QuotaAssistant(dir, () => {}, () => { notices++; }, backend);
  return { create, counts: () => ({ triggers, notices }) };
}
test("manual refresh never generates; default config is disabled", async () => {
  const a = observation(); const f = fixture([a, observation(0, a.observedAt + 60_000)]); const service = f.create();
  expect(service.snapshot().config.enabled).toBe(false);
  service.save({ ...defaultQuotaConfig, enabled: true });
  await service.refresh(); await service.refresh();
  expect(f.counts().triggers).toBe(0);
});
test("an uncertain trigger is journaled and not repeated after restart", async () => {
  const a = observation(); const f = fixture([a, observation(0, a.observedAt + 60_000), observation(0, a.observedAt + 120_000)], true);
  let service = f.create(); service.save({ ...defaultQuotaConfig, enabled: true });
  await service.refresh(true); await service.refresh(true);
  service = f.create(); await service.refresh(true);
  expect(f.counts().triggers).toBe(1);
});
test("missed schedules and weekends do not generate", async () => {
  for (const date of [new Date(2026, 11, 7, 10), new Date(2026, 11, 6, 7, 30)]) {
    const a = observation(0, date.getTime()); const f = fixture([a, observation(0, a.observedAt + 60_000)]); const service = f.create();
    service.save({ ...defaultQuotaConfig, enabled: true }); await service.refresh(true); await service.refresh(true);
    expect(f.counts().triggers).toBe(0);
  }
});
test("recovery persists a single inbox notice and does not repeat on refresh or restart", async () => {
  const a = observation(100); const f = fixture([a, observation(0, a.observedAt + 60_000), observation(0, a.observedAt + 120_000)]);
  const service = f.create(); await service.refresh(); await service.refresh();
  const reloaded = f.create(); await reloaded.refresh();
  expect(f.counts().notices).toBe(1); expect(reloaded.snapshot().notices).toHaveLength(1);
});
test("invalid settings and shell launchers are rejected", () => {
  expect(() => validateQuotaConfig({ ...defaultQuotaConfig, time: "25:00" })).toThrow();
  expect(() => validateQuotaConfig({ ...defaultQuotaConfig, executable: "C:\\codex.cmd" })).toThrow();
});
