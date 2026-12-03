import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCipheriv, createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { createWorkBuddyProvider } from "../../apps/desktop/src/main/toolkit/providers/workbuddy";
import { readWorkBuddyAuth } from "../../apps/desktop/src/main/toolkit/providers/workbuddy-auth";
import { WORKBUDDY_AUTH_HELPER } from "../../apps/desktop/src/main/toolkit/providers/workbuddy-auth-helper";
import { createDefaultTasks } from "../../apps/desktop/src/main/toolkit/types";

const auth = async () => ({ token: "test-only-token", uid: "test-user", domain: "www.codebuddy.cn", enterpriseId: "test-enterprise" });
const task = createDefaultTasks()[0]!;
const signal = () => new AbortController().signal;

test("WorkBuddy recognizes a closed campaign without attempting a claim", async () => {
  let calls = 0;
  const provider = createWorkBuddyProvider({ auth, request: (async (_url: unknown, options: RequestInit) => {
    calls++;
    expect(options.redirect).toBe("error");
    expect(options.headers).toMatchObject({ "X-User-Id": "test-user", "X-Enterprise-Id": "test-enterprise", "X-Tenant-Id": "test-enterprise" });
    return Response.json({ code: 0, data: { active: false, today_checked_in: false } });
  }) as unknown as typeof fetch });
  expect((await provider.run(task, signal())).status).toBe("skipped");
  expect(calls).toBe(1);
});

test("WorkBuddy accepts both documented already-claimed responses, but never 401/403", async () => {
  for (const claim of [Response.json(null), Response.json({ code: 10001 }, { status: 400 })]) {
    let calls = 0;
    const provider = createWorkBuddyProvider({ auth, request: (async () => ++calls === 1 ? Response.json({ today_checked_in: false }) : claim) as unknown as typeof fetch });
    expect((await provider.run(task, signal())).status).toBe("already");
    expect(calls).toBe(2);
  }
  for (const http of [401, 403]) {
    let calls = 0;
    const provider = createWorkBuddyProvider({ auth, request: (async () => ++calls === 1 ? Response.json({ today_checked_in: false }) : Response.json({ code: 10001 }, { status: http })) as unknown as typeof fetch });
    await expect(provider.run(task, signal())).rejects.toThrow("登录态已失效或访问被拒绝");
  }
});

test("WorkBuddy does not retry a timed-out claim, and explicit receipts survive delayed status updates", async () => {
  let calls = 0;
  const timedOut = createWorkBuddyProvider({ auth, request: (async () => { calls++; if (calls === 1) return Response.json({ today_checked_in: false }); throw new Error("raw sensitive details"); }) as unknown as typeof fetch });
  await expect(timedOut.run(task, signal())).rejects.toThrow("结果尚不确定");
  expect(calls).toBe(2);
  const replies = [{ today_checked_in: false }, { data: { credit: 100 } }, { today_checked_in: false }];
  const delayed = createWorkBuddyProvider({ auth, request: (async () => Response.json(replies.shift())) as unknown as typeof fetch });
  const result = await delayed.run(task, signal());
  expect(result.status).toBe("success"); expect(result.credits).toBe(100);
  expect(result.summary).toContain("状态同步可能稍有延迟");
});

test("WorkBuddy uses plaintext locally without starting a runtime, validates the endpoint and delegates only encrypted values", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-wb-auth-"));
  const file = join(dir, "workbuddy-desktop.info");
  const session = { account: { uid: "test-user" }, auth: { accessToken: "test-only-token", endpoint: "https://copilot.tencent.com" } };
  writeFileSync(file, JSON.stringify(session));
  expect((await readWorkBuddyAuth("", signal(), { candidates: [file], resolve: async () => { throw new Error("must not resolve plaintext"); } })).token).toBe("test-only-token");
  session.auth.endpoint = "https://untrusted.example";
  writeFileSync(file, JSON.stringify(session));
  await expect(readWorkBuddyAuth("", signal(), { candidates: [file] })).rejects.toThrow("仅支持");
  const encrypted = { $wbEncrypted: 1, envelope: "fixture" };
  writeFileSync(file, JSON.stringify({ account: { uid: "test-user" }, auth: { accessToken: encrypted } }));
  let encryptedSeen: unknown;
  const found = await readWorkBuddyAuth("", signal(), { candidates: [file], resolve: async () => "fixture-executable", decrypt: async (_path, value) => { encryptedSeen = value; return "decrypted-test-token"; } });
  expect(encryptedSeen).toEqual(encrypted); expect(found.token).toBe("decrypted-test-token");
});

test("native worker decrypts a valid sym-v1 envelope and never returns key material", () => {
  const secret = Buffer.alloc(32, 7).toString("base64");
  const key = createHash("sha256").update(secret, "utf8").digest();
  const keyId = createHash("sha256").update(key).digest("hex").slice(0, 16);
  const lp = (s: string) => { const bytes = Buffer.from(s); const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length); return Buffer.concat([length, bytes]); };
  const aad = Buffer.concat([Buffer.from("WB-AAD\0"), Buffer.from([1]), lp("WBEV1"), lp("sym-v1"), Buffer.from([0, 0, 0, 1]), lp(keyId), Buffer.from([2, 0, 0])]);
  const nonce = Buffer.alloc(12, 9);
  const cipher = createCipheriv("aes-256-gcm", key, nonce); cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update("fixture-plaintext-token", "utf8"), cipher.final()]);
  const envelope = { suite: 1, keyId, nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
  const run = (payload: unknown) => {
    const stdin = new EventEmitter(); let output = "";
    runInNewContext(WORKBUDDY_AUTH_HELPER, { Buffer, require: createRequire(import.meta.url), process: {
      stdin, versions: { electron: "fixture" }, exit: () => {},
      stdout: { write: (text: string, done: () => void) => { output += text; done(); } },
      _linkedBinding: () => ({ loggerGet: () => JSON.stringify({ version: 1, atRestSecretKey: secret }) }),
    } });
    stdin.emit("data", Buffer.from(JSON.stringify({ version: 1, operation: "decrypt", value: { $wbEncrypted: 1, envelope: Buffer.from(JSON.stringify(payload)).toString("base64") } })));
    stdin.emit("end");
    expect(output).not.toContain(secret); expect(output).not.toContain("atRestSecretKey");
    return JSON.parse(output);
  };
  expect(run(envelope)).toEqual({ version: 1, ok: true, accessToken: "fixture-plaintext-token" });
  expect(run({ ...envelope, authTag: Buffer.alloc(16).toString("base64") })).toEqual({ version: 1, ok: false, reason: "DECRYPT_FAILED" });
  expect(run({ ...envelope, suite: 99 })).toEqual({ version: 1, ok: false, reason: "UNSUPPORTED_ENVELOPE" });
});
