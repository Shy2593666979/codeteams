import type { QueryClient } from "@tanstack/react-query";
import type { ConversationSessionState } from "@codeteams/shared";

const CACHE_PREFIX = "codeteams:startup-cache:v1:";
const AGENT_SESSION_CACHE_PREFIX = "codeteams:agent-session:v1:";
const CONV_DETAIL_CACHE_PREFIX = "codeteams:conv-detail:v1:";
const CONV_DETAIL_LRU_KEY = "codeteams:conv-detail-lru:v1";
const MAX_CACHED_CONVERSATIONS = 12;
const CACHED_QUERY_KEYS = [
  "projects",
  "conversations",
  "agents",
  "workflows",
] as const;

export function readCachedConversationDetail<T = unknown>(
  conversationId: string | undefined
): T | undefined {
  if (!conversationId || typeof window === "undefined" || !window.localStorage) {
    return undefined;
  }
  try {
    const raw = window.localStorage.getItem(
      `${CONV_DETAIL_CACHE_PREFIX}${conversationId}`
    );
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { data?: T };
    return parsed?.data;
  } catch {
    return undefined;
  }
}

export function writeCachedConversationDetail(
  conversationId: string,
  data: unknown
): void {
  if (!conversationId || !data || typeof window === "undefined" || !window.localStorage) {
    return;
  }
  try {
    const serialized = JSON.stringify({ ts: Date.now(), data });
    // Skip unusually huge transcripts (>500KB) so localStorage stays snappy
    if (serialized.length > 500_000) return;
    window.localStorage.setItem(
      `${CONV_DETAIL_CACHE_PREFIX}${conversationId}`,
      serialized
    );
    let lru: string[] = [];
    try {
      const rawLru = window.localStorage.getItem(CONV_DETAIL_LRU_KEY);
      if (rawLru) {
        const parsed = JSON.parse(rawLru);
        if (Array.isArray(parsed)) {
          lru = parsed.filter((x): x is string => typeof x === "string");
        }
      }
    } catch {
      lru = [];
    }
    const nextLru = [conversationId, ...lru.filter((id) => id !== conversationId)];
    while (nextLru.length > MAX_CACHED_CONVERSATIONS) {
      const evicted = nextLru.pop();
      if (evicted) {
        window.localStorage.removeItem(`${CONV_DETAIL_CACHE_PREFIX}${evicted}`);
      }
    }
    window.localStorage.setItem(CONV_DETAIL_LRU_KEY, JSON.stringify(nextLru));
  } catch {
    // Ignore quota errors
  }
}

export type CachedAgentSessionDefaults = Pick<
  ConversationSessionState,
  "configOptions" | "modes" | "availableCommands"
>;

export function readCachedAgentSessionState(
  agentId: string
): CachedAgentSessionDefaults | null {
  if (!agentId || typeof window === "undefined" || !window.localStorage) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(
      `${AGENT_SESSION_CACHE_PREFIX}${agentId}`
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      configOptions?: unknown;
      modes?: unknown;
      availableCommands?: unknown;
    };
    const configOptions = Array.isArray(parsed?.configOptions)
      ? (parsed.configOptions as ConversationSessionState["configOptions"])
      : [];
    const modes =
      parsed?.modes && typeof parsed.modes === "object"
        ? (parsed.modes as ConversationSessionState["modes"])
        : null;
    const availableCommands = Array.isArray(parsed?.availableCommands)
      ? (parsed.availableCommands as ConversationSessionState["availableCommands"])
      : undefined;
    if (
      configOptions.length === 0 &&
      !modes &&
      (!availableCommands || availableCommands.length === 0)
    ) {
      return null;
    }
    return {
      configOptions,
      modes,
      ...(availableCommands && availableCommands.length > 0
        ? { availableCommands }
        : {}),
    };
  } catch {
    return null;
  }
}

export function writeCachedAgentSessionState(
  agentId: string,
  state: CachedAgentSessionDefaults
): void {
  if (!agentId || typeof window === "undefined" || !window.localStorage) return;
  if (
    state.configOptions.length === 0 &&
    !state.modes &&
    (!state.availableCommands || state.availableCommands.length === 0)
  ) {
    return;
  }
  try {
    window.localStorage.setItem(
      `${AGENT_SESSION_CACHE_PREFIX}${agentId}`,
      JSON.stringify({
        ts: Date.now(),
        configOptions: state.configOptions,
        modes: state.modes,
        ...(state.availableCommands && state.availableCommands.length > 0
          ? { availableCommands: state.availableCommands }
          : {}),
      })
    );
  } catch {
    // Ignore quota errors
  }
}

type CachedKey = (typeof CACHED_QUERY_KEYS)[number];

function isCachedRootKey(key: unknown): key is CachedKey {
  return (
    typeof key === "string" &&
    (CACHED_QUERY_KEYS as readonly string[]).includes(key)
  );
}

/**
 * Synchronously seeds React Query cache from localStorage before first paint so
 * sidebar workspaces, conversations, and agents render immediately on Frame 1 (0ms),
 * while live Core RPCs refresh in the background.
 */
export function hydrateStartupCache(queryClient: QueryClient): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  for (const key of CACHED_QUERY_KEYS) {
    try {
      const raw = window.localStorage.getItem(`${CACHE_PREFIX}${key}`);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { data?: unknown };
      if (parsed && Array.isArray(parsed.data)) {
        // Set dataUpdatedAt: 0 so React Query immediately revalidates fresh data from Core
        queryClient.setQueryData([key], parsed.data, { updatedAt: 0 });
      }
    } catch {
      // Ignore corrupt cache entries
    }
  }
}

/**
 * Persists fresh non-secret list snapshots whenever Core returns updated data.
 */
export function attachStartupCachePersistence(queryClient: QueryClient): () => void {
  if (typeof window === "undefined" || !window.localStorage) return () => {};
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const qk = event.query.queryKey;
    if (qk.length !== 1 || !isCachedRootKey(qk[0])) return;
    const data = event.query.state.data;
    if (!Array.isArray(data)) return;
    try {
      window.localStorage.setItem(
        `${CACHE_PREFIX}${qk[0]}`,
        JSON.stringify({ ts: Date.now(), data })
      );
    } catch {
      // Ignore quota errors
    }
  });
}
