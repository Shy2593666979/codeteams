// Capability handshake only: never creates a session or sends an agent prompt.
// Usage: bun run scripts/probe-cli-history.ts codex claude-code
import { AcpAgentClient, redactSecrets } from "@codeteams/acp";
import { BUILTIN_AGENT_PRESETS } from "@codeteams/shared";

const ids = process.argv.slice(2);
if (!ids.length) throw new Error("Specify one or more built-in agent IDs.");
for (const id of ids) {
  const preset = BUILTIN_AGENT_PRESETS.find(a => a.id === id);
  if (!preset) throw new Error(`Unknown built-in agent: ${id}`);
  const client = new AcpAgentClient({ command: preset.command, args: preset.args, cwd: process.cwd(), initTimeoutMs: 20_000 });
  try {
    const init = await client.connect();
    console.log(JSON.stringify({ agentId: id, adapterVersion: init.agentInfo?.version ?? null,
      configuredVersion: preset.pinnedVersion ?? null, canList: client.supportsListSessions, canLoad: client.supportsLoadSession,
      validation: "initialize_handshake_only" }));
  } catch (error) {
    const knownSecrets = Object.entries(process.env).filter(([key]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key)).map(([, value]) => value ?? "");
    console.log(JSON.stringify({ agentId: id, validation: "unavailable", error: redactSecrets(String(error), knownSecrets).slice(0, 600) }));
  } finally { await client.close(); }
}
