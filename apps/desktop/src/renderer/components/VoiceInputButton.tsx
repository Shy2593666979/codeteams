import React, { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic, Square } from "lucide-react";
import { getBridge } from "../lib/bridge";
import { tr as translate, useTr } from "../lib/i18n";
import { insertDictation } from "../lib/dictation-text";

export function VoiceInputButton({ scopeId, value, onChange, textareaRef, language, disabled = false }: {
  scopeId: string;
  value: string;
  onChange(value: string): void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  language: string;
  disabled?: boolean;
}) {
  const tr = useTr();
  const [available, setAvailable] = useState(false);
  const [phase, setPhase] = useState<"idle" | "starting" | "listening" | "stopping">("idle");
  const [error, setError] = useState("");
  const current = useRef({ value, onChange, scopeId });
  current.current = { value, onChange, scopeId };
  const session = useRef<{ id: string; scope: string; start: number; end: number } | undefined>(undefined);
  const busy = phase !== "idle";

  useEffect(() => {
    const speech = getBridge().speech;
    if (!speech) return;
    let alive = true;
    setPhase("idle");
    setError("");
    void speech.available().then(value => { if (alive) setAvailable(value); }).catch(() => {});
    const unsubscribe = speech.onEvent(event => {
      const active = session.current;
      if (!alive || !active || active.id !== event.sessionId || active.scope !== current.current.scopeId) return;
      if (event.type === "listening") setPhase("listening");
      else if (event.type === "result") {
        const input = textareaRef.current;
        const caretIsCurrent = input && document.activeElement === input && input.value === current.current.value;
        const start = caretIsCurrent ? input.selectionStart : active.start;
        const end = caretIsCurrent ? input.selectionEnd : active.end;
        const inserted = insertDictation(current.current.value, event.text, start, end);
        active.start = active.end = inserted.caret;
        current.current.value = inserted.value;
        current.current.onChange(inserted.value);
        requestAnimationFrame(() => {
          if (alive && current.current.scopeId === active.scope && current.current.value === inserted.value)
            input?.setSelectionRange(inserted.caret, inserted.caret);
        });
      } else if (event.type === "error") {
        setError(translate("语音识别失败，请检查麦克风权限和 Windows 在线语音识别设置。", "Speech recognition failed. Check microphone permissions and Windows online speech recognition settings."));
      } else if (event.type === "stopped") {
        session.current = undefined;
        setPhase("idle");
      }
    });
    return () => {
      alive = false;
      unsubscribe();
      const active = session.current;
      session.current = undefined;
      if (active) void speech.cancel(active.id).catch(() => {});
    };
  }, [scopeId, textareaRef]);

  useEffect(() => {
    if (!disabled || !session.current) return;
    const active = session.current;
    session.current = undefined;
    setPhase("idle");
    void getBridge().speech.cancel(active.id).catch(() => {});
  }, [disabled]);

  async function toggle() {
    const speech = getBridge().speech;
    if (session.current) {
      setPhase("stopping");
      try { await speech.stop(session.current.id); }
      catch { setPhase("idle"); const active = session.current; session.current = undefined; if (active) void speech.cancel(active.id).catch(() => {}); }
      return;
    }
    const input = textareaRef.current;
    const active = { id: crypto.randomUUID(), scope: scopeId, start: input?.selectionStart ?? value.length, end: input?.selectionEnd ?? value.length };
    session.current = active;
    setError("");
    setPhase("starting");
    try { await speech.start(active.id, language.startsWith("zh") ? "zh-CN" : "en-US"); }
    catch {
      if (session.current !== active) return;
      session.current = undefined;
      setPhase("idle");
      setError(tr("无法启动语音输入，请检查麦克风权限。", "Could not start voice input. Check microphone permissions."));
    }
  }

  const label = phase === "starting" ? tr("正在启动语音输入", "Starting voice input")
    : phase === "stopping" ? tr("正在停止语音输入", "Stopping voice input")
    : phase === "listening" ? tr("停止语音输入", "Stop voice input") : tr("语音输入", "Voice input");
  return <span className="ct-voice-control relative inline-flex shrink-0">
    <button type="button" className="ct-voice-button" data-recording={busy || undefined} aria-label={label} aria-pressed={busy}
      title={available ? label : tr("此设备暂不支持语音输入", "Voice input is unavailable on this device")}
      disabled={!available || (!busy && disabled) || phase === "stopping"} onMouseDown={event => event.preventDefault()} onClick={() => void toggle()}>
      {phase === "starting" || phase === "stopping" ? <LoaderCircle size={16} className="animate-spin" /> : busy ? <Square size={12} fill="currentColor" /> : <Mic size={17} />}
    </button>
    <span className="sr-only" role="status">{busy ? label : ""}</span>
    {error && <span role="alert" className="ct-voice-error">{error}</span>}
  </span>;
}
