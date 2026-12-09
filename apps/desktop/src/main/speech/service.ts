import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { SpeechEvent } from "./types";

type Session = {
  id: string;
  process: ChildProcessWithoutNullStreams;
  timer: ReturnType<typeof setTimeout>;
  buffer: string;
  stopped: boolean;
  listening: boolean;
  receivedError: boolean;
  stopAcknowledged: boolean;
};

export class SpeechService {
  private session?: Session;
  constructor(private readonly executable: string, private readonly emit: (event: SpeechEvent) => void,
    private readonly launch: typeof spawn = spawn,
    private readonly deadlines = { startMs: 20_000, stopMs: 15_000 }) {}

  openVoiceTyping(window: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.launch(this.executable, ["--voice-typing", window], { windowsHide: true, stdio: "pipe" }) as ChildProcessWithoutNullStreams;
      let output = "";
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) { child.kill(); reject(error); } else resolve();
      };
      const timer = setTimeout(() => finish(new Error("Windows voice typing did not open. Press Win+H in the text field.")), 10000);
      child.stdin.end();
      child.stderr.resume();
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        output += chunk;
        if (output.length > 16000) finish(new Error("Invalid Windows voice typing response."));
      });
      child.on("error", finish);
      child.on("close", (code) => {
        if (settled) return;
        try {
          const event = JSON.parse(output.replace(/^\uFEFF/, "").trim());
          finish(code === 0 && event.type === "opened" ? undefined : new Error(event.message || "Could not open Windows voice typing."));
        } catch { finish(new Error("Could not open Windows voice typing. Press Win+H in the text field.")); }
      });
    });
  }

  start(id: string, language: string): void {
    if (this.session) throw new Error("A dictation session is already active.");
    const child = this.launch(this.executable, [language], { windowsHide: true, stdio: "pipe" }) as ChildProcessWithoutNullStreams;
    const session: Session = {
      id, process: child, buffer: "", stopped: false, listening: false, receivedError: false, stopAcknowledged: false,
      timer: setTimeout(() => this.fail(session, "Speech recognition did not start in time."), this.deadlines.startMs),
    };
    this.session = session;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.receive(session, chunk));
    child.stderr.resume();
    child.stdin.on("error", () => { /* Process exit is handled below. */ });
    child.on("error", error => this.fail(session, error.message));
    child.on("close", () => {
      if (this.session !== session) return;
      if (session.buffer.trim()) this.receive(session, "\n");
      if (this.session === session && !session.receivedError)
        this.emit({ sessionId: id, type: "error", message: "Speech recognition ended unexpectedly." });
      this.finish(session);
    });
  }

  private receive(session: Session, chunk: string): void {
    if (this.session !== session) return;
    session.buffer += chunk;
    if (session.buffer.length > 256_000) { this.fail(session, "Invalid speech recognition response."); return; }
    let newline: number;
    while ((newline = session.buffer.indexOf("\n")) >= 0) {
      const line = session.buffer.slice(0, newline).replace(/^\uFEFF/, "").trim();
      session.buffer = session.buffer.slice(newline + 1);
      if (!line) continue;
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        if (event.type === "listening") {
          if (!session.stopped) {
            session.listening = true;
            clearTimeout(session.timer);
            this.emit({ sessionId: session.id, type: "listening" });
          }
        } else if (event.type === "result" && typeof event.text === "string" && event.text.trim()) {
          this.emit({ sessionId: session.id, type: "result", text: event.text.slice(0, 32_000) });
        } else if (event.type === "error" && typeof event.message === "string") {
          session.receivedError = true;
          this.emit({ sessionId: session.id, type: "error", message: event.message.slice(0, 1000), code: typeof event.code === "number" ? event.code : undefined });
          this.cancel(session.id);
          return;
        } else if (event.type === "stop-received") {
          session.stopAcknowledged = true;
        } else if (event.type === "stopped") {
          this.finish(session);
          // Final results precede this acknowledgement. Release a helper that
          // could otherwise remain blocked in native recognizer disposal.
          session.process.kill();
          return;
        }
      } catch { this.fail(session, "Invalid speech recognition response."); return; }
    }
  }

  stop(id: string): void {
    const session = this.session;
    if (!session || session.id !== id || session.stopped) return;
    // The helper cannot drain a recognizer that has not started yet. Its
    // command reader may still be waiting for StartAsync; cancel startup instead.
    if (!session.listening) { this.cancel(id); return; }
    session.stopped = true;
    clearTimeout(session.timer);
    // Arm before writing: a fast acknowledgement must be able to clear it.
    session.timer = setTimeout(() => this.fail(session, session.stopAcknowledged
      ? "Windows received the stop request but did not finish recognition. Recognized text was kept; the last phrase may be incomplete."
      : "The speech helper did not acknowledge the stop request. Restart the application to reload the speech helper."), this.deadlines.stopMs);
    // EOF makes the one-command pipe unambiguous, including shutdown during startup.
    session.process.stdin.end("stop\n");
  }

  cancel(id?: string): void {
    const session = this.session;
    if (!session || (id && session.id !== id)) return;
    // Detach before killing, so late results cannot reach another conversation.
    this.finish(session);
    session.process.kill();
  }

  private fail(session: Session, message: string): void {
    if (this.session !== session) return;
    this.emit({ sessionId: session.id, type: "error", message });
    this.cancel(session.id);
  }

  private finish(session: Session): void {
    if (this.session !== session) return;
    clearTimeout(session.timer);
    this.session = undefined;
    this.emit({ sessionId: session.id, type: "stopped" });
  }
}
