import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface LocalOutputFileResult {
  path: string;
  name: string;
  size: number;
  mime: string | null;
  dataUri: string | null;
}

const PREVIEWABLE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

const ALLOWED_ASSET_EXTENSIONS = new Set<string>([
  ...Object.keys(PREVIEWABLE_MIME_BY_EXT),
  ".svg",
  ".mp4",
  ".mov",
  ".webm",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".zip",
  ".7z",
  ".tar",
  ".gz",
]);

const MAX_LOCAL_PREVIEW_BYTES = 12 * 1024 * 1024;

function normalizeInputPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) throw new Error("文件路径为空。");
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      const stripped = trimmed.replace(/^file:\/+/i, "");
      return /^[A-Za-z]:/.test(stripped) ? stripped : `/${stripped}`;
    }
  }
  return trimmed;
}

function defaultAllowedRoots(): string[] {
  const home = homedir();
  return [
    join(home, ".codex", "generated_images"),
    join(home, ".codex", "tmp"),
    join(home, ".claude"),
    join(home, ".gemini"),
    tmpdir(),
  ];
}

function isInsideRoot(targetRealPath: string, root: string): boolean {
  let rootReal = resolve(root);
  if (existsSync(rootReal)) {
    try {
      rootReal = realpathSync(rootReal);
    } catch {
      // Keep resolved path
    }
  }
  const isWin = process.platform === "win32";
  const normTarget = (isWin ? targetRealPath.toLowerCase() : targetRealPath).replace(/\\/g, "/");
  const normRoot = (isWin ? rootReal.toLowerCase() : rootReal).replace(/\\/g, "/").replace(/\/+$/, "");
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
}

/**
 * Strictly scoped read-only loader for Agent-generated output assets outside the project workspace
 * (e.g. ~/.codex/generated_images/*.png). Rejects arbitrary paths, symlinks escaping allowlisted roots,
 * and non-asset file types.
 */
export function readAllowedLocalOutputFile(
  rawPath: string,
  preview = false,
  extraAllowedRoots: string[] = []
): LocalOutputFileResult {
  const normalized = normalizeInputPath(rawPath);
  const candidate = resolve(normalized);

  if (!existsSync(candidate)) {
    throw new Error("文件不存在，可能已移动或删除。");
  }

  const realPath = realpathSync(candidate);
  const roots = [...defaultAllowedRoots(), ...extraAllowedRoots];
  if (!roots.some((root) => isInsideRoot(realPath, root))) {
    throw new Error("该路径不在允许预览的 Agent 输出目录内，请在文件夹中查看。");
  }

  const st = statSync(realPath);
  if (!st.isFile()) {
    throw new Error("该路径不是文件。");
  }

  const ext = extname(realPath).toLowerCase();
  if (!ALLOWED_ASSET_EXTENSIONS.has(ext)) {
    throw new Error("仅支持预览图片、音频等输出文件类型。");
  }

  const mime = PREVIEWABLE_MIME_BY_EXT[ext] ?? null;
  if (preview && mime && st.size > MAX_LOCAL_PREVIEW_BYTES) {
    throw new Error("文件超过 12 MB 预览限制，请在文件夹中查看。");
  }

  const dataUri =
    preview && mime
      ? `data:${mime};base64,${readFileSync(realPath).toString("base64")}`
      : null;

  return {
    path: realPath,
    name: basename(realPath),
    size: st.size,
    mime,
    dataUri,
  };
}
