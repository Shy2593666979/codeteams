import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { SpeechEvent } from "./types";

type Session = {
  id: string;
  process: ChildProcessWithoutNullStreams;
  timer: ReturnType<typeof setTimeout>;
  buffer: string;
  stopped: boolean;
  receivedError: boolean;
};

export class SpeechService {
  private session?: Session;
  constructor(private readonly executable: string, private readonly emit: (event: SpeechEvent) => void,
    private readonly launch: typeof spawn = spawn) {}

  start(id: string, language: string): void {
    if (this.session) throw new Error("A dictation session is already active.");
    const child = this.launch(this.executable, [language], { windowsHide: true, stdio: "pipe" }) as ChildProcessWithoutNullStreams;
    const session: Session = {
      id, process: child, buffer: "", stopped: false, receivedError: false,
      timer: setTimeout(() => this.fail(session, "Speech recognition did not start in time."), 20_000),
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
            clearTimeout(session.timer);
            this.emit({ sessionId: session.id, type: "listening" });
          }
        } else if (event.type === "result" && typeof event.text === "string" && event.text.trim()) {
          this.emit({ sessionId: session.id, type: "result", text: event.text.slice(0, 32_000) });
        } else if (event.type === "error" && typeof event.message === "string") {
          session.receivedError = true;
          this.emit({ sessionId: session.id, type: "error", message: event.message.slice(0, 1000), code: typeof event.code === "number" ? event.code : undefined });
        } else if (event.type === "stopped") this.finish(session);
      } catch { this.fail(session, "Invalid speech recognition response."); return; }
    }
  }

  stop(id: string): void {
    const session = this.session;
    if (!session || session.id !== id || session.stopped) return;
    session.stopped = true;
    clearTimeout(session.timer);
    session.process.stdin.write("stop\n");
    session.timer = setTimeout(() => this.fail(session, "Speech recognition did not stop in time."), 5000);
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
