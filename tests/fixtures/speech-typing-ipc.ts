// E2E-only: validate production IPC/focus without activating a live microphone.
import { registerSpeech } from "../../apps/desktop/src/main/speech/ipc";
import { SpeechService } from "../../apps/desktop/src/main/speech/service";
const calls: string[] = [];
export function install(executable: string) {
  return registerSpeech(executable, () => {}, (path, emit) => {
    const service = new SpeechService(path, emit);
    service.openVoiceTyping = async window => { calls.push(window); };
    return service;
  });
}
export function getCalls() { return calls; }
