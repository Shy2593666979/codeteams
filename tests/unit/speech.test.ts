import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { spawn } from "node:child_process";
import { SpeechService } from "../../apps/desktop/src/main/speech/service";
import type { SpeechEvent } from "../../apps/desktop/src/main/speech/types";
import { insertDictation } from "../../apps/desktop/src/renderer/lib/dictation-text";

function fixture() {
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
  const service = new SpeechService("fixture", event => events.push(event), launch);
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
