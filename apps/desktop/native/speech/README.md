# Windows dictation helper

The home and conversation composers use `Windows.Media.SpeechRecognition` through this helper. Click the microphone to start; click again to stop and flush final recognition results. Text is inserted into the current draft and is never submitted automatically. Navigating away, sending the draft, closing the window, or quitting cancels the session.

The helper uses continuous dictation without Windows' Win+H toolbar. Recognition language follows the UI language (`zh-CN` or `en-US`). Windows microphone permissions, online speech recognition settings, and an available recognition language are required. Audio is not written to disk by CodeTeams.

## Build and checks

From the repository root:

```powershell
bun run build:speech
& .\apps\desktop\resources\bin\codeteams-speech.exe --probe
& .\apps\desktop\resources\bin\codeteams-speech.exe --check zh-CN
```

`--probe` lists supported topic languages; `--check` initializes the recognizer and compiles dictation constraints. Neither starts a recording. The Windows build uses the system .NET Framework compiler and WinRT metadata. Forge development/package asset generation and `bun run build:desktop` build the executable automatically. The executable is distributed in `resources/bin` alongside the core binary. Other platforms disable the microphone button.

## Session protocol

Each recording has a separate hidden child process. Its language is passed as the first argument. UTF-8 JSON lines on stdout report `listening`, `result` (with `text`), `error` (with `message` and HRESULT `code`), and `stopped`.

Writing `stop` followed by a newline to stdin finishes recognition and delivers pending results. EOF or another line cancels recognition. Electron additionally kills the child on cancellation, rejects late results by session ID, and enforces startup/stop deadlines. IPC operations are restricted to the application renderer that owns the session.

## Validation

`bun test tests/unit/speech.test.ts` covers final-result flushing, split UTF-8 data, cancellation between conversations, process crashes, and insertion into existing drafts. Actual microphone accuracy must be checked interactively on the target device.
