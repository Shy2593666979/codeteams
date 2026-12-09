import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawn as nativeSpawn } from "node:child_process";
import { formatSpeechError } from "../../apps/desktop/src/renderer/lib/speech-error";
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { spawn } from "node:child_process";
import { SpeechService } from "../../apps/desktop/src/main/speech/service";
import type { SpeechEvent } from "../../apps/desktop/src/main/speech/types";
import { insertDictation } from "../../apps/desktop/src/renderer/lib/dictation-text";

function fixture(deadlines?: { startMs: number; stopMs: number }) {
  const events: SpeechEvent[] = [];
  const processes: Array<EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; killed: boolean; kill(): boolean }> = [];
  const launch = (() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), killed: false,
      kill() { this.killed = true; return true; },
    });
    processes.push(child);
    return child;
  }) as unknown as typeof spawn;
  const service = new SpeechService("fixture", event => events.push(event), launch, deadlines);
  return { service, events, processes };
}

describe("dictation process lifecycle", () => {
  test("graceful stop preserves trailing recognition results, including split UTF-8", () => {
    const { service, processes, events } = fixture();
    service.start("one", "zh-CN");
    const child = processes[0]!;
    child.stdout.write('{"type":"listening"}\n');
    service.stop("one");
    expect(child.stdin.read().toString()).toBe("stop\n");
    const bytes = Buffer.from('{"type":"result","text":"保留最后一句"}\n');
    const split = bytes.indexOf(Buffer.from("最")) + 1;
    child.stdout.write(bytes.subarray(0, split));
    child.stdout.write(bytes.subarray(split));
    child.stdout.write('{"type":"stopped"}\n');
    child.emit("close", 0);
    expect(events.map(e => e.type)).toEqual(["listening", "result", "stopped"]);
    expect(events[1]).toMatchObject({ text: "保留最后一句" });
  });

  test("cancelling detaches late results before another conversation starts", () => {
    const { service, processes, events } = fixture();
    service.start("old", "zh-CN");
    const old = processes[0]!;
    service.cancel("old");
    expect(old.killed).toBe(true);
    service.start("new", "en-US");
    old.stdout.write('{"type":"result","text":"wrong conversation"}\n');
    old.emit("close", 1);
    expect(events).toEqual([{ sessionId: "old", type: "stopped" }]);
    service.cancel("old");
    expect(processes[1]!.killed).toBe(false);
    service.cancel("new");
  });

  test("reports helper crashes and allows retry", () => {
    const { service, processes, events } = fixture();
    service.start("first", "zh-CN");
    processes[0]!.emit("close", 1);
    expect(events.map(e => e.type)).toEqual(["error", "stopped"]);
    service.start("retry", "zh-CN");
    service.cancel();
  });

  test("rejects overlapping sessions and terminates malformed responses", () => {
    const { service, processes, events } = fixture();
    service.start("first", "zh-CN");
    expect(() => service.start("second", "zh-CN")).toThrow();
    processes[0]!.stdout.write("not json\n");
    expect(events.map(e => e.type)).toEqual(["error", "stopped"]);
    expect(processes[0]!.killed).toBe(true);
  });
});

describe("dictation draft insertion", () => {
  test("replaces the selection without losing the rest of the draft", () => {
    expect(insertDictation("前面待替换后面", "新内容", 2, 5)).toEqual({ value: "前面新内容后面", caret: 5 });
    expect(insertDictation("hello world", "new", 6, 6)).toEqual({ value: "hello new world", caret: 10 });
  });
  test("appends phrases with Latin spacing and no extra Chinese spaces", () => {
    expect(insertDictation("hello", "world", 5, 5).value).toBe("hello world");
    expect(insertDictation("请帮我", "检查代码。", 3, 3).value).toBe("请帮我检查代码。");
  });
});


describe("speech error diagnostics", () => {
  test("native errors preserve their HRESULT and release the session immediately", () => {
    const { service, processes, events } = fixture();
    service.start("denied", "zh-CN");
    processes[0]!.stdout.write(JSON.stringify({ type: "error", message: "Access denied", code: -2147024891 }) + "\n");
    expect(events).toEqual([{ sessionId: "denied", type: "error", message: "Access denied", code: -2147024891 }, { sessionId: "denied", type: "stopped" }]);
    expect(processes[0]!.killed).toBe(true);
    service.start("retry", "zh-CN");
    service.cancel();
  });
});

test("speech failures expose real details rather than guessing permissions", () => {
  expect(formatSpeechError({ message: "Access denied", code: -2147024891 }, true)).toBe("语音识别失败：Access denied (0x80070005)");
  expect(formatSpeechError({ message: "Speech recognition: NetworkFailure", code: 0 }, false)).toBe("Speech recognition failed: Speech recognition: NetworkFailure");
});

test("opening system voice typing waits for a successful native acknowledgement", async () => {
  const { service, processes, events } = fixture();
  const opened = service.openVoiceTyping("12345");
  processes[0]!.stdout.write('{"type":"opened"}\n');
  processes[0]!.emit("close", 0);
  await opened;
  expect(events).toEqual([]); // Windows, not our service, owns the recording state.
});

test("a rejected voice typing launch returns the actual error", async () => {
  const { service, processes } = fixture();
  const opened = service.openVoiceTyping("12345");
  const rejected = opened.catch(error => error as Error);
  processes[0]!.stdout.write('{"type":"error","message":"Focus the CodeTeams text field"}\n');
  processes[0]!.emit("close", 1);
  expect((await rejected as Error).message).toContain("Focus the CodeTeams text field");
});


describe("dictation stop completion", () => {
  test("stopped acknowledgement releases native disposal and allows a new session", async () => {
    const { service, processes, events } = fixture({ startMs: 1000, stopMs: 30 });
    service.start("one", "zh-CN");
    processes[0]!.stdout.write('{"type":"listening"}\n');
    service.stop("one");
    processes[0]!.stdout.write('{"type":"result","text":"最后一句"}\n{"type":"stopped"}\n');
    expect(processes[0]!.killed).toBe(true);
    service.start("two", "zh-CN");
    processes[0]!.emit("close", 1);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(events.map(e => e.type)).toEqual(["listening", "result", "stopped"]);
    expect(processes[1]!.killed).toBe(false);
    service.cancel();
  });

  test("a stuck stop keeps received text, terminates the helper and permits retry", async () => {
    const { service, processes, events } = fixture({ startMs: 1000, stopMs: 20 });
    service.start("stuck", "zh-CN");
    processes[0]!.stdout.write('{"type":"listening"}\n');
    service.stop("stuck");
    processes[0]!.stdout.write('{"type":"result","text":"已识别的内容"}\n');
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(events.map(e => e.type)).toEqual(["listening", "result", "error", "stopped"]);
    expect(processes[0]!.killed).toBe(true);
    service.start("retry", "zh-CN");
    processes[0]!.stdout.write('{"type":"result","text":"late"}\n');
    expect(events).toHaveLength(4);
    service.cancel();
  });

  test("a synchronous stop acknowledgement clears the already armed deadline", async () => {
    const { service, processes, events } = fixture({ startMs: 1000, stopMs: 20 });
    service.start("fast", "zh-CN");
    const child = processes[0]!;
    child.stdout.write('{"type":"listening"}\n');
    child.stdin.on("data", () => child.stdout.write('{"type":"stopped"}\n'));
    service.stop("fast");
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(events.map(e => e.type)).toEqual(["listening", "stopped"]);
    expect(child.killed).toBe(true);
  });
});


test("stop deadlines distinguish missing IPC acknowledgement from Windows drain failure", async () => {
  const { service, processes, events } = fixture({ startMs: 1000, stopMs: 20 });
  service.start("acknowledged", "zh-CN");
  processes[0]!.stdout.write('{"type":"listening"}\n');
  service.stop("acknowledged");
  processes[0]!.stdout.write('{"type":"stop-received"}\n');
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(events.find(e => e.type === "error")).toMatchObject({ message: expect.stringContaining("Windows received the stop request") });
  service.start("unacknowledged", "zh-CN");
  processes[1]!.stdout.write('{"type":"listening"}\n');
  service.stop("unacknowledged");
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(events.filter(e => e.type === "error").at(-1)).toMatchObject({ message: expect.stringContaining("did not acknowledge") });
});

const helperPath = resolve("apps/desktop/resources/bin/codeteams-speech.exe");
test.skipIf(process.platform !== "win32" || !existsSync(helperPath))("real native stop protocol works without using a microphone", async () => {
  const events: SpeechEvent[] = [];
  let listening!: () => void;
  let stopped!: () => void;
  const ready = new Promise<void>(resolve => { listening = resolve; });
  const ended = new Promise<void>(resolve => { stopped = resolve; });
  const launch = ((file: string, _args: string[], options: object) => nativeSpawn(file, ["--check-stop"], options)) as typeof nativeSpawn;
  const service = new SpeechService(helperPath, event => {
    events.push(event);
    if (event.type === "listening") listening();
    if (event.type === "stopped") stopped();
  }, launch);
  try {
    service.start("native-protocol", "zh-CN");
    await ready;
    service.stop("native-protocol");
    await ended;
    expect(events.map(e => e.type)).toEqual(["listening", "stopped"]);
  } finally { service.cancel(); }
}, 15000);


test("stop during startup cancels immediately instead of waiting for unread input", async () => {
  const { service, processes, events } = fixture({ startMs: 20, stopMs: 20 });
  service.start("starting", "zh-CN");
  service.stop("starting");
  expect(processes[0]!.killed).toBe(true);
  expect(events).toEqual([{ sessionId: "starting", type: "stopped" }]);
  processes[0]!.stdout.write('{"type":"listening"}\n');
  service.start("retry", "zh-CN");
  processes[1]!.stdout.write('{"type":"listening"}\n');
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(events.map(e => e.type)).toEqual(["stopped", "listening"]);
  expect(processes[1]!.killed).toBe(false);
  service.cancel();
});
