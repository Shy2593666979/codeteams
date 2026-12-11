import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { CodeTeamsStorage, messagesTable } from "@codeteams/storage";
import { CodeTeamsRuntime } from "@codeteams/engine";

const [dataDir, projectDir] = process.argv.slice(2);
if (!dataDir || !projectDir) throw new Error("Expected isolated data and project directories.");
const storage = new CodeTeamsStorage(dataDir);
const runtime = new CodeTeamsRuntime(storage);
// Reading a fixture chat can prepare a session; never launch a real local agent.
runtime.configureAgent({ id: "codex", command: process.execPath, args: ["run", join(import.meta.dir, "mock-acp-server.ts")], automationPolicy: "allowed" });
const project = runtime.openProject(projectDir);
const long = runtime.createConversation({ projectId: project.id, title: "对话定位测试", mode: "single", agentId: "codex" });
const single = runtime.createConversation({ projectId: project.id, title: "单轮对话", mode: "single", agentId: "codex" });
const empty = runtime.createConversation({ projectId: project.id, title: "空对话", mode: "single", agentId: "codex" });
for (const [conversation, count] of [[long, 8], [single, 1]] as const) {
  for (let turn = 0; turn < count; turn++) {
    for (const role of ["user", "assistant"] as const) {
      storage.db.insert(messagesTable).values({
        id: randomUUID(), conversationId: conversation.id, role, kind: "text",
        agentId: role === "assistant" ? "codex" : null,
        seq: turn * 2 + (role === "user" ? 1 : 2),
        content: role === "user" ? `问题 ${turn + 1}：梳理项目架构与实现步骤。`
          : Array.from({ length: 14 }, (_, line) => `第 ${turn + 1} 轮的说明 ${line + 1}：保持界面清晰，并验证代码、权限与上下文处理。`).join("\n\n"),
        createdAt: new Date().toISOString(),
        ...(conversation.id === single.id && role === "assistant" ? { metadataJson: JSON.stringify({ segments: [
          { type: "tool", toolCallId: "fixture-edit", title: "Update README.md", kind: "edit", status: "completed", locations: [{ path: "README.md" }], diffs: [{ path: "README.md", oldText: "# Before\n", newText: "# After\nA detail\n" }], rawInputPreview: null, rawOutputPreview: null, contentPreview: null },
          { type: "tool", toolCallId: "fixture-assets", title: "Generate preview files", kind: "write", status: "completed", locations: [{ path: "output.wav" }, { path: "preview.png" }], rawInputPreview: null, rawOutputPreview: null, contentPreview: null },
          { type: "text", text: "已更新项目说明。" },
        ] }) } : {}),
      }).run();
    }
  }
}
const monochrome = runtime.createConversation({ projectId: project.id, title: "查看当前的项目", mode: "single", agentId: "codex" });
const intro = "启动方式见 [README.md](https://example.invalid/README.md)：运行 `uv run evalweave --config config/application.yaml`。\n\n我会核对仓库状态、测试配置和关键调用链。";
const summary = "当前项目主要包括：\n\n- **后端**：FastAPI、SQLModel、Celery + Redis。\n- **核心代码**：`src/evalweave/`；前端页面：`web/src/views/`；测试：`tests/`。\n- **分支**：`main`，提交 `c42b39aa1e10`。\n\n```typescript\nexport const review = { status: 'ready' };\n```";
const reportProcess = "先核对项目说明，再查看本地入口、测试配置和目录结构。收集信息后核对了后端服务与前端页面的边界，确认了任务队列和缓存依赖。接着检查代码目录、测试目录和当前分支，记录文档中可验证的启动条件。由于这里只做静态核对，未启动依赖服务，也未改动代码。最后整理可直接跳转的文件入口，补充项目结构、分支信息与实际验证范围，供下一次执行参考。以上排查过程与最终报告分别保留。若需验证服务运行，还应配置独立的测试环境，并按文档逐项确认依赖。";
const reportContent = process.env.MOCK_COMPLETION_REPORT
  ? [reportProcess, "## 任务完成报告", summary, "项目说明见 `README.md`。"].join("\n\n")
  : summary;
storage.db.insert(messagesTable).values({ id: randomUUID(), conversationId: monochrome.id, role: "user", seq: 1, kind: "text", content: "查看当前的项目", createdAt: new Date().toISOString() }).run();
storage.db.insert(messagesTable).values({
  id: randomUUID(), conversationId: monochrome.id, role: "assistant", agentId: "codex", seq: 2, kind: "text", content: `${intro}\n\n${reportContent}`, createdAt: new Date().toISOString(),
  metadataJson: JSON.stringify({ segments: [
    { type: "text", text: intro },
    ...[
      ["Get-Location; git status --short; rg --files -g AGENTS.md -g package.json", "execute", "failed"],
      ["mcp.node_repl.js", "execute", "failed"], ["Guardian Review", "think", "completed"],
    ].map(([title, kind, status], index) => ({ type: "tool", toolCallId: `preview-${index}`, title, kind, status, locations: [], rawInputPreview: title, rawOutputPreview: status === "failed" ? "Windows process startup error 1385" : "Review complete", contentPreview: null })),
    { type: "thought", text: "独立检查工具执行结果，思考不属于命令记录。", durationMs: 1200 },
    { type: "text", text: reportContent },
  ] }),
}).run();
let referenceTypography: string | undefined;
if (process.env.MOCK_REFERENCE_TYPOGRAPHY === "1") {
  const conversation = runtime.createConversation({ projectId: project.id, title: "简单问候", mode: "single", agentId: "codex" });
  referenceTypography = conversation.id;
  const text = (value: string) => ({ type: "text", text: value });
  let toolNumber = 0;
  const tools = (commands: number, reads = 0, other = 0) => Array.from({ length: commands + reads + other }, (_, index) => ({
    type: "tool", toolCallId: `reference-${toolNumber++}`, title: index < commands ? "Get-Location" : index < commands + reads ? "README.md" : "Review session metadata",
    kind: index < commands ? "execute" : index < commands + reads ? "read" : "other", status: "completed", locations: [], rawInputPreview: "Preview fixture", rawOutputPreview: null, contentPreview: null,
  }));
  const thought = () => ({ type: "thought", text: "核对工作区路径与会话来源，再统计会话数量。", durationMs: 1200 });
  const segments = [
    text("我先查看 D:\\项目文档，找出这里的 Codex 会话管理目录或记录，再核对数量。"),
    ...tools(1), thought(),
    text("工作区顶层没有看到会话目录。我会参考 openai-docs 技能，再检查 Codex 的本地会话记录里有多少条归属这个工作区。"),
    ...tools(10, 1), thought(), ...tools(7, 0, 2), thought(), ...tools(1, 0, 1), thought(), ...tools(1, 0, 1),
    text("本地 Codex 会话索引显示，`D:\\项目文档` 有 **5 个主会话**，其中 3 个来自 VS Code，2 个来自命令行。另外有 1 个子代理会话，合计 6 条记录，均未归档。"),
  ];
  storage.db.insert(messagesTable).values({ id: randomUUID(), conversationId: conversation.id, role: "user", seq: 1, kind: "text", content: "查一下当前目录下的codex会话管理有多少个", createdAt: new Date().toISOString() }).run();
  storage.db.insert(messagesTable).values({ id: randomUUID(), conversationId: conversation.id, role: "assistant", agentId: "codex", seq: 2, kind: "text", content: segments.filter(s => s.type === "text").map(s => (s as { text: string }).text).join("\n\n"), metadataJson: JSON.stringify({ segments }), createdAt: new Date().toISOString() }).run();
}
console.log(JSON.stringify({ long: long.id, single: single.id, empty: empty.id, monochrome: monochrome.id, referenceTypography }));
await runtime.shutdown();
