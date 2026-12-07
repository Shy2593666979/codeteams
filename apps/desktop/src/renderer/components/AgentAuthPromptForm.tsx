import React, { useState } from "react";
import type { AgentAuthPrompt } from "@codeteams/shared";
import { useTr } from "../lib/i18n";

export function AgentAuthPromptForm({ prompt, onSubmit }: {
  prompt: AgentAuthPrompt;
  onSubmit: (value: string) => Promise<void>;
}) {
  const tr = useTr();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (answer: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await onSubmit(answer); setValue(""); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); setBusy(false); }
  };
  return <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void submit(value); }}>
    <label htmlFor={`auth-${prompt.id}`} className="block text-[13px] font-medium text-[#141518]">{prompt.title}</label>
    {prompt.kind === "input" ? <div className="flex gap-2">
      <input id={`auth-${prompt.id}`} type={prompt.secret ? "password" : "text"} autoComplete="off" autoFocus
        value={value} disabled={busy} onChange={(event) => setValue(event.target.value)}
        className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-[13px]" />
      <button type="submit" disabled={busy || (!value.trim() && !prompt.optional)} className="ct-btn-primary px-3 text-[12px] disabled:opacity-50">{busy ? tr("提交中…", "Submitting...") : tr("继续", "Continue")}</button>
    </div> : <div className="grid gap-2">
      {prompt.options?.map((option) => <button type="button" key={option.id} disabled={busy}
        onClick={() => void submit(option.id)} className="ct-btn-secondary px-3 py-2 text-left text-[12px] disabled:opacity-50">{option.label}</button>)}
    </div>}
    {error && <p role="alert" className="text-[12px] text-red-600">{error}</p>}
  </form>;
}
