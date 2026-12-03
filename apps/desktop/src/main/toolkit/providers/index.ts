import type { ToolkitProvider, ToolkitProviderId } from "../types";
import { createTraeProvider } from "./trae";
import { createWorkBuddyProvider } from "./workbuddy";

/** Add a provider here; persistence, scheduling, IPC and history stay unchanged. */
export const toolkitProviders: Record<ToolkitProviderId, ToolkitProvider> = {
  workbuddy: createWorkBuddyProvider(),
  trae: createTraeProvider(),
};
