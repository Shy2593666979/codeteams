import { resolve } from "node:path";
import { buildSpeechHelper } from "../apps/desktop/build-speech";

buildSpeechHelper(resolve(import.meta.dir, "../apps/desktop"));
