import { Tiktoken } from "js-tiktoken/lite";
import o200kBase from "js-tiktoken/ranks/o200k_base";

// Only one encoding, bundled locally; no network or model inference is involved.
const encoder = new Tiktoken(o200kBase);
self.onmessage = (event: MessageEvent<{ id: number; text: string; prefix: string }>) => {
  const { id, text, prefix } = event.data;
  try {
    self.postMessage({ id, tokens: encoder.encode(text, [], []).length, prefixTokens: encoder.encode(prefix, [], []).length });
  } catch { self.postMessage({ id, error: true }); }
};
