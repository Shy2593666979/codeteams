import React from "react";
import {
  Database,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  KeyRound,
  Lock,
  Paperclip,
  SlidersHorizontal,
} from "lucide-react";

export type FileVisualKind =
  | "folder"
  | "python"
  | "typescript"
  | "react"
  | "javascript"
  | "html"
  | "css"
  | "scss"
  | "vue"
  | "svelte"
  | "rust"
  | "go"
  | "java"
  | "kotlin"
  | "c"
  | "cpp"
  | "csharp"
  | "php"
  | "ruby"
  | "swift"
  | "dart"
  | "lua"
  | "sql"
  | "shell"
  | "graphql"
  | "docker"
  | "git"
  | "json"
  | "yaml"
  | "xml"
  | "config"
  | "env"
  | "lock"
  | "markdown"
  | "text"
  | "svg"
  | "image"
  | "audio"
  | "video"
  | "font"
  | "pdf"
  | "word"
  | "sheet"
  | "ppt"
  | "archive"
  | "unknown";

export interface FileTypeVisualMeta {
  kind: FileVisualKind;
  bgClass: string;
  label: string;
}

const SPECIAL_BASENAME_MAP: Record<string, FileVisualKind> = {
  dockerfile: "docker",
  "docker-compose.yml": "docker",
  "docker-compose.yaml": "docker",
  "compose.yml": "docker",
  "compose.yaml": "docker",
  ".dockerignore": "docker",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  ".gitkeep": "git",
  "package-lock.json": "lock",
  "yarn.lock": "lock",
  "pnpm-lock.yaml": "lock",
  "bun.lock": "lock",
  "bun.lockb": "lock",
  "uv.lock": "lock",
  "cargo.lock": "lock",
  "poetry.lock": "lock",
  "gemfile.lock": "lock",
  "composer.lock": "lock",
  "go.sum": "lock",
  gemfile: "ruby",
  rakefile: "ruby",
  makefile: "config",
  "cmakelists.txt": "config",
  ".editorconfig": "config",
  ".npmrc": "config",
  ".nvmrc": "config",
  ".prettierrc": "config",
  ".eslintrc": "config",
  ".babelrc": "config",
  license: "text",
  readme: "markdown",
};

const EXT_TO_KIND: Record<string, FileVisualKind> = {
  // Python
  py: "python",
  pyw: "python",
  pyi: "python",
  pyx: "python",
  ipynb: "python",
  // TypeScript / JavaScript / React
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "react",
  jsx: "react",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  // Web Markup & Styles
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sass: "scss",
  less: "scss",
  styl: "scss",
  vue: "vue",
  svelte: "svelte",
  // Systems & Backend Languages
  rs: "rust",
  go: "go",
  java: "java",
  jar: "java",
  class: "java",
  kt: "kotlin",
  kts: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  cs: "csharp",
  csproj: "csharp",
  sln: "csharp",
  php: "php",
  rb: "ruby",
  erb: "ruby",
  swift: "swift",
  dart: "dart",
  lua: "lua",
  // Data / Query / Shell / API
  sql: "sql",
  sqlite: "sql",
  sqlite3: "sql",
  db: "sql",
  prisma: "sql",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ps1: "shell",
  psm1: "shell",
  bat: "shell",
  cmd: "shell",
  graphql: "graphql",
  gql: "graphql",
  // DevOps / Config / Structured Text
  dockerfile: "docker",
  json: "json",
  jsonc: "json",
  json5: "json",
  jsonl: "json",
  yml: "yaml",
  yaml: "yaml",
  xml: "xml",
  plist: "xml",
  xaml: "xml",
  rss: "xml",
  toml: "config",
  ini: "config",
  cfg: "config",
  conf: "config",
  properties: "config",
  proto: "config",
  env: "env",
  pem: "env",
  crt: "env",
  cer: "env",
  lock: "lock",
  lockb: "lock",
  // Docs & Text
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  txt: "text",
  log: "text",
  rst: "text",
  adoc: "text",
  // Vector & Raster Images
  svg: "svg",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  bmp: "image",
  ico: "image",
  avif: "image",
  tiff: "image",
  tif: "image",
  heic: "image",
  heif: "image",
  psd: "image",
  fig: "image",
  // Audio
  mp3: "audio",
  wav: "audio",
  flac: "audio",
  ogg: "audio",
  m4a: "audio",
  aac: "audio",
  wma: "audio",
  opus: "audio",
  aiff: "audio",
  mid: "audio",
  midi: "audio",
  amr: "audio",
  // Video
  mp4: "video",
  mov: "video",
  mkv: "video",
  webm: "video",
  avi: "video",
  flv: "video",
  wmv: "video",
  m4v: "video",
  mpeg: "video",
  mpg: "video",
  "3gp": "video",
  // Fonts
  ttf: "font",
  otf: "font",
  woff: "font",
  woff2: "font",
  eot: "font",
  // Office Documents
  pdf: "pdf",
  doc: "word",
  docx: "word",
  rtf: "word",
  odt: "word",
  pages: "word",
  xls: "sheet",
  xlsx: "sheet",
  csv: "sheet",
  tsv: "sheet",
  ods: "sheet",
  numbers: "sheet",
  ppt: "ppt",
  pptx: "ppt",
  odp: "ppt",
  key: "ppt",
  // Archives & Installers
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  bz2: "archive",
  xz: "archive",
  rar: "archive",
  "7z": "archive",
  zst: "archive",
  dmg: "archive",
  iso: "archive",
  deb: "archive",
  rpm: "archive",
  apk: "archive",
  msi: "archive",
  exe: "archive",
};

const VISUAL_META_BY_KIND: Record<
  FileVisualKind,
  { bgClass: string; label: string }
> = {
  folder: { bgClass: "bg-[#EFF6FF]", label: "DIR" },
  python: { bgClass: "bg-[#EFF6FF]", label: "PY" },
  typescript: { bgClass: "bg-[#EFF6FF]", label: "TS" },
  react: { bgClass: "bg-[#ECFEFF]", label: "JSX" },
  javascript: { bgClass: "bg-[#FEFCE8]", label: "JS" },
  html: { bgClass: "bg-[#FFF7ED]", label: "HTML" },
  css: { bgClass: "bg-[#EFF6FF]", label: "CSS" },
  scss: { bgClass: "bg-[#FDF2F8]", label: "SCSS" },
  vue: { bgClass: "bg-[#ECFDF5]", label: "VUE" },
  svelte: { bgClass: "bg-[#FFF7ED]", label: "SVELTE" },
  rust: { bgClass: "bg-[#FFF7ED]", label: "RS" },
  go: { bgClass: "bg-[#ECFEFF]", label: "GO" },
  java: { bgClass: "bg-[#FEF2F2]", label: "JAVA" },
  kotlin: { bgClass: "bg-[#F5F3FF]", label: "KT" },
  c: { bgClass: "bg-[#EFF6FF]", label: "C" },
  cpp: { bgClass: "bg-[#EFF6FF]", label: "C++" },
  csharp: { bgClass: "bg-[#F5F3FF]", label: "C#" },
  php: { bgClass: "bg-[#EEF2FF]", label: "PHP" },
  ruby: { bgClass: "bg-[#FFF1F2]", label: "RB" },
  swift: { bgClass: "bg-[#FFF7ED]", label: "SWIFT" },
  dart: { bgClass: "bg-[#F0F9FF]", label: "DART" },
  lua: { bgClass: "bg-[#EFF6FF]", label: "LUA" },
  sql: { bgClass: "bg-[#F0F9FF]", label: "SQL" },
  shell: { bgClass: "bg-[#F1F5F9]", label: "SH" },
  graphql: { bgClass: "bg-[#FDF2F8]", label: "GQL" },
  docker: { bgClass: "bg-[#F0F9FF]", label: "DOCKER" },
  git: { bgClass: "bg-[#FEF2F2]", label: "GIT" },
  json: { bgClass: "bg-[#FFFBEB]", label: "JSON" },
  yaml: { bgClass: "bg-[#FEF2F2]", label: "YAML" },
  xml: { bgClass: "bg-[#FFF7ED]", label: "XML" },
  config: { bgClass: "bg-[#F1F5F9]", label: "CFG" },
  env: { bgClass: "bg-[#FFFBEB]", label: "ENV" },
  lock: { bgClass: "bg-[#F1F5F9]", label: "LOCK" },
  markdown: { bgClass: "bg-[#F1F5F9]", label: "MD" },
  text: { bgClass: "bg-[#F1F5F9]", label: "TXT" },
  svg: { bgClass: "bg-[#FFFBEB]", label: "SVG" },
  image: { bgClass: "bg-[#ECFDF5]", label: "IMG" },
  audio: { bgClass: "bg-[#F5F3FF]", label: "AUDIO" },
  video: { bgClass: "bg-[#FDF2F8]", label: "VIDEO" },
  font: { bgClass: "bg-[#F1F5F9]", label: "FONT" },
  pdf: { bgClass: "bg-[#FEF2F2]", label: "PDF" },
  word: { bgClass: "bg-[#EFF6FF]", label: "DOC" },
  sheet: { bgClass: "bg-[#ECFDF5]", label: "SHEET" },
  ppt: { bgClass: "bg-[#FFF7ED]", label: "PPT" },
  archive: { bgClass: "bg-[#EEF2FF]", label: "ZIP" },
  unknown: { bgClass: "bg-[#F1F5F9]", label: "FILE" },
};

export function resolveFileTypeVisual(
  name: string,
  options?: { isDir?: boolean; mimeType?: string }
): FileTypeVisualMeta {
  if (options?.isDir || options?.mimeType === "inode/directory") {
    return { kind: "folder", ...VISUAL_META_BY_KIND.folder };
  }

  const base = name.replace(/\\/g, "/").split("/").pop() ?? name;
  const lower = base.toLowerCase();

  const exactSpecial = SPECIAL_BASENAME_MAP[lower];
  if (exactSpecial) {
    return { kind: exactSpecial, ...VISUAL_META_BY_KIND[exactSpecial] };
  }
  if (lower.startsWith(".env")) {
    return { kind: "env", ...VISUAL_META_BY_KIND.env };
  }
  if (lower.startsWith("dockerfile.") || lower.endsWith(".dockerfile")) {
    return { kind: "docker", ...VISUAL_META_BY_KIND.docker };
  }
  if (lower.endsWith(".d.ts")) {
    return { kind: "typescript", ...VISUAL_META_BY_KIND.typescript };
  }
  if (lower.startsWith(".prettier") || lower.startsWith(".eslint")) {
    return { kind: "config", ...VISUAL_META_BY_KIND.config };
  }

  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < lower.length - 1) {
    const ext = lower.slice(dotIdx + 1);
    const kind = EXT_TO_KIND[ext];
    if (kind) {
      return {
        kind,
        bgClass: VISUAL_META_BY_KIND[kind].bgClass,
        label: ext.toUpperCase().slice(0, 6),
      };
    }
  }

  // Fallback to MIME type hints when filename lacks a recognized extension
  const mime = (options?.mimeType ?? "").toLowerCase();
  if (mime.startsWith("image/svg")) {
    return { kind: "svg", ...VISUAL_META_BY_KIND.svg };
  }
  if (mime.startsWith("image/")) {
    return { kind: "image", ...VISUAL_META_BY_KIND.image };
  }
  if (mime.startsWith("audio/")) {
    return { kind: "audio", ...VISUAL_META_BY_KIND.audio };
  }
  if (mime.startsWith("video/")) {
    return { kind: "video", ...VISUAL_META_BY_KIND.video };
  }
  if (mime === "application/pdf") {
    return { kind: "pdf", ...VISUAL_META_BY_KIND.pdf };
  }
  if (mime.includes("json")) {
    return { kind: "json", ...VISUAL_META_BY_KIND.json };
  }
  if (mime.includes("markdown")) {
    return { kind: "markdown", ...VISUAL_META_BY_KIND.markdown };
  }
  if (mime.includes("zip") || mime.includes("tar") || mime.includes("gzip")) {
    return { kind: "archive", ...VISUAL_META_BY_KIND.archive };
  }

  return { kind: "unknown", ...VISUAL_META_BY_KIND.unknown };
}

/**
 * Renders a crisp, clean vector badge/logo for every recognized file type.
 * Falls back to `Paperclip` ONLY for genuinely unknown file types.
 */
export const FileTypeGlyph: React.FC<{
  kind: FileVisualKind;
  size?: number;
}> = ({ kind, size = 16 }) => {
  switch (kind) {
    case "folder":
      return (
        <Folder
          size={size}
          className="text-[#2563EB]"
          fill="rgba(37,99,235,0.14)"
          strokeWidth={1.9}
        />
      );

    case "python":
      // Classic Python twin-serpent vector mark
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M11.9 2.5C8.5 2.5 8.8 4 8.8 4V6.2H12.1V6.9H7.2C7.2 6.9 4.5 6.6 4.5 10.6C4.5 14.6 6.8 14.4 6.8 14.4H8.2V12.5C8.2 12.5 8.1 10.2 10.4 10.2H13.8C13.8 10.2 15.8 10.2 15.8 8.3V4.8C15.8 4.8 16.1 2.5 11.9 2.5ZM10.2 4.1C10.65 4.1 11 4.45 11 4.9C11 5.35 10.65 5.7 10.2 5.7C9.75 5.7 9.4 5.35 9.4 4.9C9.4 4.45 9.75 4.1 10.2 4.1Z"
            fill="#3776AB"
          />
          <path
            d="M12.1 21.5C15.5 21.5 15.2 20 15.2 20V17.8H11.9V17.1H16.8C16.8 17.1 19.5 17.4 19.5 13.4C19.5 9.4 17.2 9.6 17.2 9.6H15.8V11.5C15.8 11.5 15.9 13.8 13.6 13.8H10.2C10.2 13.8 8.2 13.8 8.2 15.7V19.2C8.2 19.2 7.9 21.5 12.1 21.5ZM13.8 19.9C13.35 19.9 13 19.55 13 19.1C13 18.65 13.35 18.3 13.8 18.3C14.25 18.3 14.6 18.65 14.6 19.1C14.6 19.55 14.25 19.9 13.8 19.9Z"
            fill="#EAB308"
          />
        </svg>
      );

    case "typescript":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="4.5" fill="#3178C6" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="10.2"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
            letterSpacing="-0.4"
          >
            TS
          </text>
        </svg>
      );

    case "javascript":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="4.5" fill="#FACC15" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#1E293B"
            fontSize="10.4"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
            letterSpacing="-0.4"
          >
            JS
          </text>
        </svg>
      );

    case "react":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="2.1" fill="#0284C7" />
          <ellipse cx="12" cy="12" rx="9.2" ry="3.7" stroke="#0EA5E9" strokeWidth="1.5" />
          <ellipse
            cx="12"
            cy="12"
            rx="9.2"
            ry="3.7"
            transform="rotate(60 12 12)"
            stroke="#0EA5E9"
            strokeWidth="1.5"
          />
          <ellipse
            cx="12"
            cy="12"
            rx="9.2"
            ry="3.7"
            transform="rotate(120 12 12)"
            stroke="#0EA5E9"
            strokeWidth="1.5"
          />
        </svg>
      );

    case "html":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 3L5.6 19.2L12 21L18.4 19.2L20 3H4Z" fill="#E34F26" />
          <path d="M12 4.5V19.4L17 18L18.3 4.5H12Z" fill="#EF652A" />
          <path
            d="M7.5 7.5H16.5L16.2 10H10.2L10.4 12.1H16L15.5 16.4L12 17.4L8.5 16.4L8.3 13.8H10.6L10.7 14.9L12 15.3L13.3 14.9L13.5 13.9H8.2L7.5 7.5Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case "css":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 3L5.6 19.2L12 21L18.4 19.2L20 3H4Z" fill="#264DE4" />
          <path d="M12 4.5V19.4L17 18L18.3 4.5H12Z" fill="#2965F1" />
          <path
            d="M7.6 7.5H16.4L15.6 16.3L12 17.4L8.4 16.3L8.2 13.7H10.5L10.6 14.8L12 15.2L13.4 14.8L13.6 12.9H8.1L7.9 10.6H13.8L14 9.7H7.8L7.6 7.5Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case "scss":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#CC6699" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11"
            fontWeight="800"
            fontStyle="italic"
            fontFamily="Georgia, serif"
          >
            S
          </text>
        </svg>
      );

    case "vue":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M2.5 4.5H6.8L12 13.5L17.2 4.5H21.5L12 20.5L2.5 4.5Z" fill="#42B883" />
          <path d="M6.8 4.5H10.1L12 7.8L13.9 4.5H17.2L12 13.5L6.8 4.5Z" fill="#35495E" />
        </svg>
      );

    case "svelte":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#FF3E00" />
          <path
            d="M15.3 8.2C14.4 7.1 12.6 6.8 11.1 7.6L8.8 9C7.6 9.7 7.2 11.2 7.9 12.4C8.2 12.9 8.6 13.2 9.1 13.4L13.7 12.3C14.2 12.5 14.5 13 14.2 13.6L11.8 15C10.9 15.5 9.8 15.2 9.3 14.4"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "rust":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.2" stroke="#EA580C" strokeWidth="2.2" strokeDasharray="3 1.6" />
          <text
            x="12"
            y="15.8"
            textAnchor="middle"
            fill="#C2410C"
            fontSize="10.5"
            fontWeight="900"
            fontFamily="Georgia, serif"
          >
            R
          </text>
        </svg>
      );

    case "go":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2" y="5" width="20" height="14" rx="7" fill="#00ADD8" />
          <text
            x="12"
            y="15.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.8"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            GO
          </text>
        </svg>
      );

    case "java":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M6 10.5H15.5V15C15.5 17.5 13.6 19.2 10.75 19.2C7.9 19.2 6 17.5 6 15V10.5Z" fill="#DC2626" />
          <path d="M15.5 11.5H17.3C18.5 11.5 19.3 12.3 19.3 13.5C19.3 14.7 18.5 15.5 17.3 15.5H15.5" stroke="#DC2626" strokeWidth="1.8" />
          <path d="M9.5 7.5C9.5 6.2 11 5.8 11 4.5M12.8 7.5C12.8 6.4 14 6 14 4.8" stroke="#EA580C" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );

    case "kotlin":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M3.5 3.5H20.5L12 12L20.5 20.5H3.5V3.5Z" fill="#7F52FF" />
          <path d="M3.5 3.5H12.5L3.5 12.5V3.5Z" fill="#C711E1" />
        </svg>
      );

    case "c":
    case "cpp":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon points="12,2 20.5,7 20.5,17 12,22 3.5,17 3.5,7" fill="#2563EB" />
          <text
            x="12"
            y="15.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize={kind === "cpp" ? "8.2" : "10.5"}
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            {kind === "cpp" ? "C++" : "C"}
          </text>
        </svg>
      );

    case "csharp":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon points="12,2 20.5,7 20.5,17 12,22 3.5,17 3.5,7" fill="#7C3AED" />
          <text
            x="12"
            y="15.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.2"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            C#
          </text>
        </svg>
      );

    case "php":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <ellipse cx="12" cy="12" rx="10" ry="6.5" fill="#4F46E5" />
          <text
            x="12"
            y="14.8"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.2"
            fontWeight="800"
            fontStyle="italic"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            php
          </text>
        </svg>
      );

    case "ruby":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon points="6,4 18,4 21,9.5 12,20.5 3,9.5" fill="#E11D48" />
          <polygon points="6,4 18,4 15,9.5 9,9.5" fill="#FB7185" />
          <polygon points="9,9.5 15,9.5 12,20.5" fill="#BE123C" />
        </svg>
      );

    case "swift":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#F97316" />
          <path
            d="M17.4 16.5C14.7 18.1 10.6 17.9 7.2 15.1C9.5 15.6 11.7 15.1 13.1 13.9C10.5 12.8 8.3 10.5 6.8 7.7C8.9 9.4 11.3 10.6 13.6 11.1C11.9 9.3 10.7 7.1 10.3 5.2C12.7 7.4 15.3 9.7 16.7 12.2C17.4 10.3 17.2 8.1 16.3 6.2C18.6 8.8 19.3 12.7 17.4 16.5Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case "dart":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M5.5 6.5L13 3L20 10V17.5L16 20.5H8.5L3.5 15.5L5.5 6.5Z" fill="#0284C7" />
          <path d="M5.5 6.5L16 17L20 17.5V10L13 3L5.5 6.5Z" fill="#38BDF8" />
        </svg>
      );

    case "lua":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="11.5" cy="12.5" r="7.5" fill="#1D4ED8" />
          <circle cx="14.2" cy="9.8" r="2.1" fill="#FFFFFF" />
          <circle cx="18.8" cy="5.2" r="2" fill="#2563EB" />
        </svg>
      );

    case "sql":
      return <Database size={size} className="text-[#0284C7]" strokeWidth={1.9} />;

    case "shell":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="3.5" width="19" height="17" rx="3.5" fill="#1E293B" />
          <path
            d="M7 9.5L10.5 12L7 14.5M12.5 14.5H17"
            stroke="#4ADE80"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "graphql":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon points="12,3.5 19.5,7.8 19.5,16.2 12,20.5 4.5,16.2 4.5,7.8" stroke="#E10098" strokeWidth="1.6" />
          <polygon points="12,4 19,16 5,16" stroke="#E10098" strokeWidth="1.4" />
          <circle cx="12" cy="3.5" r="1.5" fill="#E10098" />
          <circle cx="19.5" cy="7.8" r="1.5" fill="#E10098" />
          <circle cx="19.5" cy="16.2" r="1.5" fill="#E10098" />
          <circle cx="12" cy="20.5" r="1.5" fill="#E10098" />
          <circle cx="4.5" cy="16.2" r="1.5" fill="#E10098" />
          <circle cx="4.5" cy="7.8" r="1.5" fill="#E10098" />
        </svg>
      );

    case "docker":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="6" y="7" width="3" height="2.6" rx="0.5" fill="#0EA5E9" />
          <rect x="9.6" y="7" width="3" height="2.6" rx="0.5" fill="#0EA5E9" />
          <rect x="13.2" y="7" width="3" height="2.6" rx="0.5" fill="#0EA5E9" />
          <rect x="9.6" y="4" width="3" height="2.6" rx="0.5" fill="#0284C7" />
          <path
            d="M3 11.2H17.5C18.2 10.5 19.6 10.2 21 10.8C20.5 12.1 19.7 13 18.8 13.4C17.8 17 14.6 19.2 10.3 19.2C5.8 19.2 3 16.5 3 11.2Z"
            fill="#0EA5E9"
          />
          <circle cx="15.2" cy="14" r="0.9" fill="#FFFFFF" />
        </svg>
      );

    case "git":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect
            x="12"
            y="1.8"
            width="14.4"
            height="14.4"
            rx="3"
            transform="rotate(45 12 1.8)"
            fill="#F05032"
          />
          <circle cx="10.2" cy="9.2" r="1.5" fill="#FFFFFF" />
          <circle cx="10.2" cy="15.2" r="1.5" fill="#FFFFFF" />
          <circle cx="14.8" cy="13.2" r="1.5" fill="#FFFFFF" />
          <path d="M10.2 10.5V14M10.8 10L14.2 12.5" stroke="#FFFFFF" strokeWidth="1.5" />
        </svg>
      );

    case "json":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M8.5 4.5C6.8 4.5 6.2 5.4 6.2 6.8V9.4C6.2 10.7 5.5 11.5 4.2 12C5.5 12.5 6.2 13.3 6.2 14.6V17.2C6.2 18.6 6.8 19.5 8.5 19.5"
            stroke="#D97706"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15.5 4.5C17.2 4.5 17.8 5.4 17.8 6.8V9.4C17.8 10.7 18.5 11.5 19.8 12C18.5 12.5 17.8 13.3 17.8 14.6V17.2C17.8 18.6 17.2 19.5 15.5 19.5"
            stroke="#D97706"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="10" cy="12" r="1.15" fill="#B45309" />
          <circle cx="14" cy="12" r="1.15" fill="#B45309" />
        </svg>
      );

    case "yaml":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="3.5" width="19" height="17" rx="4" fill="#DC2626" />
          <text
            x="12"
            y="15.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.4"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            YML
          </text>
        </svg>
      );

    case "xml":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M8 7.5L3.5 12L8 16.5M16 7.5L20.5 12L16 16.5M13.6 5.5L10.4 18.5"
            stroke="#EA580C"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "config":
      return <SlidersHorizontal size={size} className="text-[#475569]" strokeWidth={1.9} />;

    case "env":
      return <KeyRound size={size} className="text-[#D97706]" strokeWidth={1.9} />;

    case "lock":
      return <Lock size={size} className="text-[#64748B]" strokeWidth={1.9} />;

    case "markdown":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2" y="4.5" width="20" height="15" rx="3" stroke="#334155" strokeWidth="1.8" />
          <path
            d="M5.5 15.5V8.8L8.4 12.3L11.3 8.8V15.5M16.8 8.8V15.2M14.5 12.9L16.8 15.2L19.1 12.9"
            stroke="#0F172A"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "text":
      return <FileText size={size} className="text-[#475569]" strokeWidth={1.9} />;

    case "svg":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="3.5" width="19" height="17" rx="4" fill="#F59E0B" />
          <text
            x="12"
            y="15.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.5"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            SVG
          </text>
        </svg>
      );

    case "image":
      return <FileImage size={size} className="text-[#059669]" strokeWidth={1.9} />;

    case "audio":
      return <FileAudio size={size} className="text-[#7C3AED]" strokeWidth={1.9} />;

    case "video":
      return <FileVideo size={size} className="text-[#DB2777]" strokeWidth={1.9} />;

    case "font":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <text
            x="12"
            y="16.5"
            textAnchor="middle"
            fill="#334155"
            fontSize="13.5"
            fontWeight="700"
            fontFamily="Georgia, serif"
          >
            Aa
          </text>
        </svg>
      );

    case "pdf":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="3.5" width="19" height="17" rx="4" fill="#DC2626" />
          <text
            x="12"
            y="15.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.5"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            PDF
          </text>
        </svg>
      );

    case "word":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#2563EB" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11.5"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            W
          </text>
        </svg>
      );

    case "sheet":
      return <FileSpreadsheet size={size} className="text-[#059669]" strokeWidth={1.9} />;

    case "ppt":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#EA580C" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11.5"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            P
          </text>
        </svg>
      );

    case "archive":
      return <FileArchive size={size} className="text-[#4F46E5]" strokeWidth={1.9} />;

    default:
      // Fallback ONLY for genuinely unknown extensions
      return <Paperclip size={size} className="text-[#64748B]" strokeWidth={1.9} />;
  }
};

export const FileTypeIcon: React.FC<{
  fileName: string;
  size?: number;
  className?: string;
}> = ({ fileName, size = 16, className = "" }) => {
  const base = fileName.replace(/\\/g, "/").split("/").at(-1) ?? fileName;
  const meta = resolveFileTypeVisual(base);
  if (meta.kind === "unknown") {
    return (
      <span
        className={`inline-flex items-center justify-center shrink-0 ${className}`}
        style={{ width: size, height: size }}
      >
        <FileText size={size} className="text-[#71717A]" strokeWidth={1.85} />
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 ${className}`}
      style={{ width: size, height: size }}
    >
      <FileTypeGlyph kind={meta.kind} size={size} />
    </span>
  );
};

export const FileTypeIconBox: React.FC<{
  name: string;
  isDir?: boolean;
  mimeType?: string;
  boxClassName?: string;
  iconSize?: number;
}> = ({
  name,
  isDir = false,
  mimeType,
  boxClassName = "w-7 h-7 rounded-[7px]",
  iconSize = 15,
}) => {
  const meta = resolveFileTypeVisual(name, { isDir, mimeType });
  return (
    <span
      className={`${boxClassName} inline-flex items-center justify-center shrink-0 ${meta.bgClass}`}
    >
      <FileTypeGlyph kind={meta.kind} size={iconSize} />
    </span>
  );
};
