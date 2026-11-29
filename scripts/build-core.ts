import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const rootDir = resolve(import.meta.dir, "..");
const outDir = join(rootDir, "apps", "desktop", "resources", "bin");
mkdirSync(outDir, { recursive: true });
// Native PTY binaries plus its Windows socket worker must live outside the executable.
const ptyDir = join(outDir, "auth-runtime", "node-pty");
mkdirSync(ptyDir, { recursive: true });
for (const entry of ["package.json", "LICENSE", "lib", "prebuilds"]) {
  cpSync(join(rootDir, "node_modules", "node-pty", entry), join(ptyDir, entry), { recursive: true, dereference: true });
}
// Linux builds node-pty locally; macOS/Windows normally use the shipped prebuilds.
const localPtyBuild = join(rootDir, "node_modules", "node-pty", "build", "Release");
if (existsSync(localPtyBuild)) {
  cpSync(localPtyBuild, join(ptyDir, "build", "Release"), { recursive: true, dereference: true });
}

const ext = process.platform === "win32" ? ".exe" : "";
const outfile = join(outDir, `codeteams-core${ext}`);
const entry = join(rootDir, "apps", "core", "src", "index.ts");

console.log(`[build-core] Compiling ${entry} -> ${outfile}`);

const proc = Bun.spawnSync(
  [process.execPath, "build", entry, "--compile", "--outfile", outfile],
  {
    cwd: rootDir,
    stdout: "inherit",
    stderr: "inherit",
  }
);

if (proc.exitCode !== 0) {
  console.error(`[build-core] Failed with exit code ${proc.exitCode}`);
  process.exit(proc.exitCode ?? 1);
}

console.log(`[build-core] Successfully built ${outfile}`);
