import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceManager } from "@codeteams/engine";
import { readAllowedLocalOutputFile } from "../../apps/desktop/src/main/local-output";

test("output metadata and bounded media previews stay inside the project", () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-output-file-"));
  const root = join(dir, "project"), outside = join(dir, "outside");
  mkdirSync(root); mkdirSync(outside);
  const workspace = new WorkspaceManager();
  try {
    writeFileSync(join(root, "track.wav"), Buffer.from([1, 2, 3]));
    expect(workspace.readOutputFile(root, "track.wav")).toMatchObject({ size: 3, mime: "audio/wav", dataUri: null });
    expect(workspace.readOutputFile(root, "track.wav", true).dataUri).toBe("data:audio/wav;base64,AQID");
    writeFileSync(join(root, "script.exe"), "not media");
    expect(workspace.readOutputFile(root, "script.exe", true).dataUri).toBeNull();
    writeFileSync(join(root, "large.wav"), ""); truncateSync(join(root, "large.wav"), 9 * 1024 * 1024);
    expect(workspace.readOutputFile(root, "large.wav").size).toBe(9 * 1024 * 1024);
    expect(() => workspace.readOutputFile(root, "large.wav", true)).toThrow(/8 MB/);
    writeFileSync(join(outside, "secret.wav"), "private");
    expect(() => workspace.readOutputFile(root, "../outside/secret.wav", true)).toThrow(/escapes authorized workspace/);
    symlinkSync(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    expect(() => workspace.readOutputFile(root, "linked/secret.wav", true)).toThrow(/escapes authorized workspace/);
    expect(() => workspace.readOutputFile(root, ".")).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readAllowedLocalOutputFile allows agent media outputs and blocks non-assets or unapproved roots", () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-local-output-"));
  try {
    const pngPath = join(dir, "poster.png");
    writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const res = readAllowedLocalOutputFile(pngPath, true);
    expect(res).toMatchObject({
      name: "poster.png",
      size: 4,
      mime: "image/png",
      dataUri: "data:image/png;base64,iVBORw==",
    });

    const envPath = join(dir, ".env");
    writeFileSync(envPath, "SECRET=123");
    expect(() => readAllowedLocalOutputFile(envPath, true)).toThrow(/仅支持预览/);

    // Reject path outside allowlisted roots (e.g. repo package.json)
    expect(() => readAllowedLocalOutputFile(join(process.cwd(), "package.json"), true)).toThrow(/不在允许预览/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
