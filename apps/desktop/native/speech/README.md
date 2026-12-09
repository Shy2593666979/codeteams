# Windows voice typing

The composer microphone button focuses its textarea and opens Windows voice typing
(Win+H). Windows handles capture, recognition, its microphone indicator and stop
controls. Text arrives through the textarea's normal input/onChange path; CodeTeams
does not receive, store or upload audio, and does not automatically submit text.

Windows voice typing uses the current Windows input language, not CodeTeams' UI
language. Select a Chinese input method for Chinese dictation. Windows' own online
speech requirements still apply; there is no application API key or model download.

The hidden helper accepts `--voice-typing <window-handle>`. It checks that the
expected CodeTeams window is still foreground before sending Win+H, avoiding
activation in an unrelated application. `opened` acknowledges keyboard injection;
it is not a claim that the system panel appeared or that speech was recognized.

Build with `bun run build:speech` or `bun run build:desktop`. The helper is shipped
in `resources/bin/codeteams-speech.exe`. `--check-voice-typing` validates native
input layout without sending keys or using a microphone.

Legacy dictation commands (`zh-CN`, `--check`, `--recognize-wave`, `--check-stop`)
remain for diagnostic/regression coverage. The composer no longer calls them.
Their SAPI/WinRT recognition results do not establish Windows voice typing accuracy.

`bun test tests/unit/speech.test.ts` checks helper acknowledgements and errors plus
legacy lifecycle coverage. The Electron E2E test in `tests/e2e/speech.e2e.ts` checks
focus, caret preservation, IPC and normal Chinese text insertion with a substituted
launcher, without activating a live microphone. Actual Win+H panel activation and
human speech accuracy must be tested interactively; automated tests do not prove them.
