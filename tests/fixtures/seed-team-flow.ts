import { join } from "node:path";
import { CodeTeamsRuntime } from "@codeteams/engine";
import { CodeTeamsStorage } from "@codeteams/storage";

const [dataDir, projectPath] = process.argv.slice(2);
if (!dataDir || !projectPath) throw new Error("Expected isolated data and project paths.");
const storage = new CodeTeamsStorage(dataDir);
const runtime = new CodeTeamsRuntime(storage);
for (const id of ["codex", "codebuddy-code"]) {
  runtime.configureAgent({
    id, command: process.execPath,
    args: ["run", join(import.meta.dir, "mock-team-acp-agent.ts"), "", "workspace-flow"],
    automationPolicy: "allowed",
  });
  storage.sqlite.query("UPDATE agents SET detect_binary = NULL, verification = 'verified' WHERE id = ?").run(id);
}
const project = runtime.openProject(projectPath);
const conversation = runtime.createConversation({ projectId: project.id, title: "协作流程预览", mode: "workflow" });
console.log(JSON.stringify({ projectId: project.id, conversationId: conversation.id }));
await runtime.shutdown();
