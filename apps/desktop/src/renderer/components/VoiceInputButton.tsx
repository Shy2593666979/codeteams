import React, { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic } from "lucide-react";
import { getBridge } from "../lib/bridge";
import { useTr } from "../lib/i18n";

// Windows owns dictation, its microphone indicator and stop controls. Results
// enter the focused textarea as normal text input, rather than through SAPI events.
export function VoiceInputButton({ scopeId, textareaRef, disabled = false }: {
  scopeId: string;
  value: string;
  onChange(value: string): void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  language: string;
  disabled?: boolean;
}) {
  const tr = useTr();
  const [available, setAvailable] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const scope = useRef(scopeId);
  scope.current = scopeId;
  useEffect(() => {
    let alive = true;
    void getBridge().speech.available().then(value => { if (alive) setAvailable(value); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  async function open() {
    if (pending.current || disabled) return;
    const input = textareaRef.current;
    if (!input || input.disabled || input.readOnly) return;
    const activeScope = scope.current;
    pending.current = true;
    setOpening(true);
    setError("");
    // Mouse down preserves the caret; keyboard activation also restores focus.
    input.focus({ preventScroll: true });
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (scope.current !== activeScope || document.activeElement !== input) return;
      await getBridge().speech.openVoiceTyping();
    } catch {
      if (scope.current === activeScope) setError(tr("无法唤起 Windows 语音键入。请在输入框内按 Win+H，并切换到中文输入法。", "Could not open Windows voice typing. Press Win+H in the text field and select your input language."));
    } finally {
      pending.current = false;
      setOpening(false);
    }
  }
  const label = tr("Windows 语音键入（Win+H）", "Windows voice typing (Win+H)");
  return <span className="ct-voice-control relative inline-flex shrink-0">
    <button type="button" className="ct-voice-button" aria-label={label}
      title={available ? tr("Windows 语音键入（Win+H），中文听写请使用中文输入法", "Windows voice typing (Win+H); select your input language in Windows") : tr("此设备暂不支持 Windows 语音键入", "Windows voice typing is unavailable on this device")}
      disabled={!available || disabled || opening} onMouseDown={event => event.preventDefault()} onClick={() => void open()}>
      {opening ? <LoaderCircle size={16} className="animate-spin" /> : <Mic size={17} />}
    </button>
    {error && <span role="alert" className="ct-voice-error">{error}</span>}
  </span>;
}
