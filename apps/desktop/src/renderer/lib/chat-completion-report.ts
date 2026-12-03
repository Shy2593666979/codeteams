const reportTitle = /^(?: {0,3}#{1,6}[ \t]+)?(?:\*\*|__)?(任务完成报告|任务完成总结|最终交付报告|Task completion report|Final delivery report)[：:]?(?:\*\*|__)?[：:]?(?:[ \t]+#+)?[ \t]*$/i;

/** Rearrange only an explicit report section in an already completed text block. */
export function splitCompletionReport(text: string, precedingTextLength = 0): { report: string; process: string } | null {
  const lines = text.split(/\r?\n/);
  let fence: string | null = null;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      const marker = delimiter[1]!;
      if (!fence) fence = marker;
      else if (fence[0] === marker[0] && fence.length <= marker.length && !delimiter[2]?.trim()) fence = null;
      continue;
    }
    if (fence) continue;

    const title = reportTitle.exec(line);
    if (!title) continue;

    const process = lines.slice(0, index).join("\n").trim();
    const body = lines.slice(index + 1).join("\n").trim();
    if (process.length + precedingTextLength >= 180 && body) {
      return { process, report: `### ${title[1]}\n\n${body}` };
    }
  }
  return null;
}
