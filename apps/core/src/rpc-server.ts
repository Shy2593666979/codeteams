import {
  CoreError,
  JsonRpcRequestSchema,
  RpcSchemas,
  type CoreEvent,
  type JsonRpcNotification,
  type JsonRpcResponse,
  type RpcMethod,
} from "@codeteams/shared";
import type { CodeTeamsRuntime } from "@codeteams/engine";

function writeFrame(frame: JsonRpcResponse | JsonRpcNotification): void {
  // stdout is strictly reserved for newline-delimited JSON-RPC 2.0 frames (Spec Section 3)
  process.stdout.write(JSON.stringify(frame) + "\n");
}

export function logStderr(level: "info" | "warn" | "error", msg: string, data?: unknown): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...(data !== undefined ? { data } : {}),
  };
  process.stderr.write(JSON.stringify(entry) + "\n");
}

export class CoreRpcServer {
  private unsubscribeEvents: (() => void) | null = null;

  constructor(private readonly runtime: CodeTeamsRuntime) {}

  async dispatch(method: string, rawParams: unknown): Promise<unknown> {
    if (!(method in RpcSchemas)) {
      throw new CoreError("NOT_FOUND", `Unknown RPC method: ${method}`);
    }

    const rpcMethod = method as RpcMethod;
    const schema = RpcSchemas[rpcMethod];
    const parsed = schema.safeParse(rawParams ?? {});
    if (!parsed.success) {
      throw new CoreError(
        "VALIDATION_ERROR",
        `Invalid parameters for ${method}: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`
      );
    }

    const p = parsed.data as Record<string, unknown>;

    switch (rpcMethod) {
      case "system.ping":
        return { ok: true, ts: new Date().toISOString(), pid: process.pid };
      case "system.info":
        return {
          version: "0.1.0",
          bunVersion: Bun.version,
          platform: process.platform,
          arch: process.arch,
          userDataDir: this.runtime.storage.paths.userDataDir,
          latestEventSeq: this.runtime.eventBus.getLatestSeq(),
        };

      case "cliHistory.adapters": return this.runtime.listCliHistoryAdapters();
      case "cliHistory.discover": return this.runtime.discoverCliHistory(p as Parameters<CodeTeamsRuntime["discoverCliHistory"]>[0]);
      case "cliHistory.previewNative": return this.runtime.previewCliNativeHistory(p as Parameters<CodeTeamsRuntime["previewCliNativeHistory"]>[0]);
      case "cliHistory.previewExport": return this.runtime.previewCliHistoryExport(p as Parameters<CodeTeamsRuntime["previewCliHistoryExport"]>[0]);
      case "cliHistory.commit": return this.runtime.commitCliHistory(p.token as string, p.mode as "background" | "native");
      case "cliHistory.discard": return this.runtime.discardCliHistory(p.token as string);

      // Projects
      case "projects.list":
        return this.runtime.listProjects(Boolean(p.includeArchived));
      case "projects.open":
        return this.runtime.openProject(
          p.path as string,
          p.name as string | undefined
        );
      case "projects.get":
        return this.runtime.getProject(p.projectId as string);
      case "projects.archive":
        return this.runtime.archiveProject(
          p.projectId as string,
          Boolean(p.archived)
        );
      case "projects.workspaceStatus":
        return await this.runtime.getWorkspaceStatusAsync(p.projectId as string);
      case "projects.branches":
        return await this.runtime.listWorkspaceBranches(p.projectId as string);
      case "projects.switchBranch":
        return await this.runtime.switchWorkspaceBranch(p.projectId as string, p.branch as string);
      case "projects.listFiles":
        return this.runtime.listWorkspaceFiles(
          p.projectId as string,
          p.relativePath as string | undefined
        );
      case "projects.searchFiles":
        return this.runtime.searchWorkspaceFiles(
          p.projectId as string,
          p.query as string | undefined,
          p.limit as number | undefined
        );
      case "projects.outputFile":
        return this.runtime.readOutputFile(p.projectId as string, p.relativePath as string, Boolean(p.preview));
      case "projects.readFile":
        return this.runtime.readWorkspaceFile(
          p.projectId as string,
          p.relativePath as string
        );
      case "projects.gitDiff":
        return this.runtime.getWorkspaceGitDiff(
          p.projectId as string,
          p.relativePath as string | undefined
        );
      case "projects.revertFile":
        return this.runtime.revertWorkspaceFile(
          p.projectId as string,
          p.relativePath as string
        );
      case "projects.memory.get":
        return this.runtime.getProjectMemory(p.projectId as string);
      case "projects.memory.update":
        return this.runtime.updateProjectMemory(
          p.projectId as string,
          p.content as string
        );

      // Agents
      case "agents.list":
        return this.runtime.listAgents();
      case "agents.detect": {
        const detected = this.runtime.detectAgents(p.agentId as string | undefined);
        // Kick off background native auth-method discovery ONLY for installed agents (0 downloads)
        this.runtime.startBackgroundAuthMetadataProbing();
        return detected;
      }
      case "agents.install":
        return await this.runtime.installAgent(p.agentId as string);
      case "agents.uninstall":
        return await this.runtime.uninstallAgent(p.agentId as string);
      case "agents.checkUpdates":
        return await this.runtime.checkAgentUpdates({
          force: Boolean(p.force),
        });
      case "agents.configure":
        return this.runtime.configureAgent(
          p as Parameters<CodeTeamsRuntime["configureAgent"]>[0]
        );
      case "agents.registerCustom":
        return this.runtime.registerCustomAgent(
          p as Parameters<CodeTeamsRuntime["registerCustomAgent"]>[0]
        );
      case "agents.deleteCustom":
        return this.runtime.deleteCustomAgent(p.agentId as string);
      case "agents.resetPreset":
        return this.runtime.resetPresetAgent(p.agentId as string);
      case "agents.testConnection":
        return await this.runtime.testAgentConnection(
          p as Parameters<CodeTeamsRuntime["testAgentConnection"]>[0]
        );
      case "agents.probeAuth":
        return await this.runtime.probeAgentAuthMetadata(p.agentId as string);
      case "agents.authenticate":
        return await this.runtime.authenticateAgent(
          p as Parameters<CodeTeamsRuntime["authenticateAgent"]>[0]
        );
      case "agents.launchTerminalAuth":
        return this.runtime.launchTerminalAuth(
          p as Parameters<CodeTeamsRuntime["launchTerminalAuth"]>[0]
        );
      case "agents.startBrowserAuth":
        return await this.runtime.startBrowserAuth(
          p as Parameters<CodeTeamsRuntime["startBrowserAuth"]>[0]
        );
      case "agents.cancelBrowserAuth":
        return await this.runtime.cancelBrowserAuth(p.agentId as string);
      case "agents.respondBrowserAuth":
        return this.runtime.respondBrowserAuth(
          p as Parameters<CodeTeamsRuntime["respondBrowserAuth"]>[0]
        );
      case "agents.logout":
        return await this.runtime.logoutAgent(
          p as Parameters<CodeTeamsRuntime["logoutAgent"]>[0]
        );
      case "agents.capabilities": {
        const agent = this.runtime.getAgent(p.agentId as string);
        return {
          agentId: agent.id,
          capabilities: agent.status.capabilities ?? null,
          supportsLoadSession: Boolean(agent.supportsLoadSession),
        };
      }
      case "agents.getSessionDefaults":
        return await this.runtime.ensureAgentSessionDefaults(
          p.agentId as string,
          {
            refresh: Boolean(p.refresh),
            autoFetch: p.autoFetch !== false,
            cwd: p.cwd as string | undefined,
          }
        );
      case "agents.setSecret":
        return this.runtime.setAgentSecret(
          p.agentId as string,
          p.envKey as string,
          p.value as string
        );

      // Conversations
      case "conversations.list":
        return this.runtime.listConversations(
          p as Parameters<CodeTeamsRuntime["listConversations"]>[0]
        );
      case "conversations.create":
        return this.runtime.createConversation(
          p as Parameters<CodeTeamsRuntime["createConversation"]>[0]
        );
      case "conversations.get":
        return this.runtime.getConversationDetail(p.conversationId as string);
      case "conversations.getWorkingState":
        return this.runtime.getWorkingState(p.conversationId as string, p.version as number | undefined);
      case "conversations.updateWorkingState":
        return this.runtime.updateWorkingState(p as Parameters<CodeTeamsRuntime["updateWorkingState"]>[0]);
      case "conversations.send":
        return await this.runtime.sendMessage(
          p as Parameters<CodeTeamsRuntime["sendMessage"]>[0]
        );
      case "conversations.setSessionOption":
        return await this.runtime.setConversationSessionOption(
          p as Parameters<CodeTeamsRuntime["setConversationSessionOption"]>[0]
        );
      case "conversations.setSessionMode":
        return await this.runtime.setConversationSessionMode(
          p as Parameters<CodeTeamsRuntime["setConversationSessionMode"]>[0]
        );
      case "conversations.prepareSession":
        return await this.runtime.prepareConversationSession(
          p.conversationId as string,
          p.agentId as string | undefined
        );
      case "conversations.cancel":
        return await this.runtime.cancelConversation(
          p.conversationId as string
        );
      case "conversations.rename":
        return this.runtime.renameConversation(
          p.conversationId as string,
          p.title as string
        );
      case "conversations.archive":
        return this.runtime.archiveConversation(
          p.conversationId as string,
          Boolean(p.archived)
        );
      case "conversations.delete":
        return await this.runtime.deleteConversation(
          p.conversationId as string
        );

      // Workflows
      case "workflows.list":
        return this.runtime.listWorkflows(p.projectId as string | undefined);
      case "workflows.get":
        return this.runtime.getWorkflow(p.workflowId as string);
      case "workflows.save":
        return this.runtime.saveWorkflow(
          p as Parameters<CodeTeamsRuntime["saveWorkflow"]>[0]
        );
      case "workflows.validate":
        return this.runtime.validateWorkflow(p.definition, false);
      case "workflows.delete":
        return this.runtime.deleteWorkflow(p.workflowId as string);

      // Runs
      case "runs.start":
        return await this.runtime.startRun(
          p as Parameters<CodeTeamsRuntime["startRun"]>[0]
        );
      case "runs.get":
        return this.runtime.getRun(p.runId as string);
      case "runs.list":
        return this.runtime.listRuns(
          p as Parameters<CodeTeamsRuntime["listRuns"]>[0]
        );
      case "runs.cancel":
        return await this.runtime.cancelRun(p.runId as string);
      case "runs.pauseAfterCurrent":
        return this.runtime.pauseRunAfterCurrent(p.runId as string);
      case "runs.resume":
        return await this.runtime.resumeRun(
          p as Parameters<CodeTeamsRuntime["resumeRun"]>[0]
        );
      case "runs.retryNode":
        return await this.runtime.retryNode(
          p as Parameters<CodeTeamsRuntime["retryNode"]>[0]
        );

      // Permissions
      case "permissions.listPending":
        return this.runtime.permissions.listPending(
          p as { runId?: string; conversationId?: string }
        );
      case "permissions.respond":
        return this.runtime.permissions.respond(
          p as {
            permissionId: string;
            outcome: "selected" | "cancelled";
            optionId?: string;
          }
        );

      // Context
      case "context.getHandoff":
        return this.runtime.contextEngine.listHandoffsForRun(p.runId as string);
      case "context.getProjectMemory":
        return this.runtime.getProjectMemory(p.projectId as string);
      case "context.getSnapshot": {
        if (p.runId) {
          return this.runtime.getRun(p.runId as string);
        }
        if (p.conversationId) {
          return this.runtime.getConversationDetail(p.conversationId as string);
        }
        return {
          latestSeq: this.runtime.eventBus.getLatestSeq(),
          projects: this.runtime.listProjects(),
          workflows: this.runtime.listWorkflows(),
          agents: this.runtime.listAgents(),
        };
      }

      // Events
      case "events.snapshotAfterCursor":
        return {
          latestSeq: this.runtime.eventBus.getLatestSeq(),
          events: this.runtime.eventBus.snapshotAfterCursor(
            p as {
              afterSeq: number;
              projectId?: string;
              conversationId?: string;
              runId?: string;
              limit?: number;
            }
          ),
        };

      // Team Collaboration v1.0
      case "team.route":
        return this.runtime.team.route(
          p as Parameters<CodeTeamsRuntime["team"]["route"]>[0]
        );
      case "team.preview":
        return this.runtime.team.preview(
          p as Parameters<CodeTeamsRuntime["team"]["preview"]>[0]
        );
      case "team.start":
        return await this.runtime.team.start(
          p as Parameters<CodeTeamsRuntime["team"]["start"]>[0]
        );
      case "team.getState":
        return this.runtime.team.getState(p.runId as string);
      case "team.listRuns":
        return this.runtime.team.listRuns(
          p as Parameters<CodeTeamsRuntime["team"]["listRuns"]>[0]
        );
      case "team.control":
        return await this.runtime.team.control(
          p as Parameters<CodeTeamsRuntime["team"]["control"]>[0]
        );
      case "team.capabilities":
        return this.runtime.team.getCapabilities(
          p?.agentId as string | undefined
        );

      // Storage & Settings
      case "storage.backup":
        return this.runtime.storage.createBackup("manual");
      case "storage.export":
        return this.runtime.exportRecords(p.projectId as string | undefined);
      case "storage.diagnostics":
        return this.runtime.storage.getDiagnostics();
      case "settings.getAll":
        return this.runtime.getAllSettings();
      case "settings.set":
        return this.runtime.setSetting(p.key as string, p.value);
    }
  }

  async serveStdio(): Promise<void> {
    this.unsubscribeEvents = this.runtime.subscribeEvents((event: CoreEvent) => {
      writeFrame({
        jsonrpc: "2.0",
        method: "core.event",
        params: event,
      });
    });

    // Emit ready notification so Electron Main knows Core has booted & migrated SQLite
    writeFrame({
      jsonrpc: "2.0",
      method: "core.ready",
      params: {
        version: "0.1.0",
        bunVersion: Bun.version,
        latestEventSeq: this.runtime.eventBus.getLatestSeq(),
        userDataDir: this.runtime.storage.paths.userDataDir,
      },
    });

    // Silently discover native auth methods for installed agents & check registry versions (0 downloads)
    const bgProbeTimer = setTimeout(() => {
      this.runtime.startBackgroundAuthMetadataProbing();
      this.runtime.startBackgroundSessionDefaultsWarmup();
      void this.runtime.checkAgentUpdates().catch(() => {});
    }, 1200);
    if (typeof bgProbeTimer === "object" && "unref" in bgProbeTimer) {
      bgProbeTimer.unref();
    }

    const decoder = new TextDecoder();
    const reader = Bun.stdin.stream().getReader();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line.length > 0) {
            void this.handleLine(line);
          }
          newlineIdx = buffer.indexOf("\n");
        }
      }
    } finally {
      reader.releaseLock();
      this.unsubscribeEvents?.();
      await this.runtime.shutdown();
    }
  }

  private async handleLine(line: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      writeFrame({
        jsonrpc: "2.0",
        id: 0,
        error: {
          code: -32700,
          message: "Parse error: invalid JSON frame",
        },
      });
      return;
    }

    const parsed = JsonRpcRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const id =
        typeof (raw as { id?: unknown })?.id === "string" ||
        typeof (raw as { id?: unknown })?.id === "number"
          ? ((raw as { id: string | number }).id)
          : 0;
      writeFrame({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32600,
          message: "Invalid JSON-RPC 2.0 request",
        },
      });
      return;
    }

    const req = parsed.data;
    try {
      const result = await this.dispatch(req.method, req.params);
      writeFrame({
        jsonrpc: "2.0",
        id: req.id,
        result,
      });
    } catch (err) {
      if (err instanceof CoreError) {
        writeFrame({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32000,
            message: err.message,
            data: err.toPayload(),
          },
        });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        logStderr("error", `RPC ${req.method} failed`, { error: msg });
        writeFrame({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32603,
            message: msg,
            data: { code: "INTERNAL_ERROR", message: msg },
          },
        });
      }
    }
  }
}
