import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** Uses the .NET Framework compiler and Windows WinRT metadata, without an SDK download. */
export function buildSpeechHelper(desktopDir: string): void {
  if (process.platform !== "win32") return;
  const windows = process.env.SystemRoot || "C:\\Windows";
  const framework = join(windows, "Microsoft.NET", "Framework64", "v4.0.30319");
  const metadata = join(windows, "System32", "WinMetadata");
  const source = resolve(desktopDir, "native/speech/Program.cs");
  const output = resolve(desktopDir, "resources/bin/codeteams-speech.exe");
  if (existsSync(output) && statSync(output).mtimeMs >= statSync(source).mtimeMs) return;
  mkdirSync(resolve(desktopDir, "resources/bin"), { recursive: true });
  execFileSync(join(framework, "csc.exe"), [
    "/nologo", "/utf8output", "/target:exe", "/optimize+", `/out:${output}`,
    `/r:${join(framework, "System.Runtime.WindowsRuntime.dll")}`,
    `/r:${join(framework, "System.Web.Extensions.dll")}`,
    `/r:${join(windows, "Microsoft.NET/assembly/GAC_MSIL/System.Speech/v4.0_4.0.0.0__31bf3856ad364e35/System.Speech.dll")}`,
    `/r:${join(framework, "System.Runtime.dll")}`,
    `/r:${join(framework, "System.Threading.Tasks.dll")}`,
    `/r:${join(framework, "System.Runtime.InteropServices.WindowsRuntime.dll")}`,
    ...["Windows.Foundation", "Windows.Globalization", "Windows.Media"].map(name => `/r:${join(metadata, `${name}.winmd`)}`),
    source,
  ], { windowsHide: true, stdio: "pipe" });
}
