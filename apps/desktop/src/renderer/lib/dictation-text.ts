/** Insert at the caret without dropping an existing draft or selected text outside the range. */
export function insertDictation(value: string, text: string, start: number, end: number): { value: string; caret: number } {
  const from = Math.max(0, Math.min(value.length, start));
  const to = Math.max(from, Math.min(value.length, end));
  const left = value.slice(0, from);
  const right = value.slice(to);
  // Separate Latin words while leaving Chinese punctuation and characters adjacent.
  const prefix = /[\p{L}\p{N}]$/u.test(left) && /^[A-Za-z0-9]/.test(text) ? " " : "";
  const suffix = /[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(right) ? " " : "";
  const inserted = prefix + text + suffix;
  return { value: left + inserted + right, caret: from + inserted.length };
}
