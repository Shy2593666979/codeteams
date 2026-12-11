import {
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  index,
} from "drizzle-orm/sqlite-core";

export const projectsTable = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  canonicalPath: text("canonical_path").notNull().unique(),
  gitRoot: text("git_root"),
  createdAt: text("created_at").notNull(),
  lastOpenedAt: text("last_opened_at").notNull(),
  archivedAt: text("archived_at"),
});

export const agentsTable = sqliteTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  vendor: text("vendor").notNull(),
  officialUrl: text("official_url").notNull(),
  logoAssetId: text("logo_asset_id"),
  source: text("source").notNull(),
  registryId: text("registry_id"),
  command: text("command").notNull(),
  argsJson: text("args_json").notNull(),
  envRefsJson: text("env_refs_json").notNull(),
  pinnedVersion: text("pinned_version"),
  installedVersion: text("installed_version"),
  verification: text("verification").notNull(),
  automationPolicy: text("automation_policy").notNull(),
  automationNote: text("automation_note"),
  description: text("description"),
  installCommandHint: text("install_command_hint"),
  detectBinary: text("detect_binary"),
  capabilitiesJson: text("capabilities_json"),
  lastTestedAt: text("last_tested_at"),
  lastError: text("last_error"),
  isCustom: integer("is_custom").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

export const workflowsTable = sqliteTable("workflows", {
  id: text("id").primaryKey(),
  projectId: text("project_id").references(() => projectsTable.id, {
    onDelete: "set null",
  }),
  name: text("name").notNull(),
  currentVersion: integer("current_version").notNull().default(1),
  latestVersionId: text("latest_version_id").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const workflowVersionsTable = sqliteTable(
  "workflow_versions",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflowsTable.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    definitionJson: text("definition_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_workflow_versions_wf_ver").on(
      table.workflowId,
      table.version
    ),
  ]
);

export const conversationsTable = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    mode: text("mode").notNull(),
    agentId: text("agent_id"),
    workflowId: text("workflow_id").references(() => workflowsTable.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    archivedAt: text("archived_at"),
  },
  (table) => [index("idx_conversations_project").on(table.projectId)]
);

export const workflowRunsTable = sqliteTable(
  "workflow_runs",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversationsTable.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    workflowId: text("workflow_id").references(() => workflowsTable.id, {
      onDelete: "set null",
    }),
    workflowVersionId: text("workflow_version_id").references(
      () => workflowVersionsTable.id,
      { onDelete: "set null" }
    ),
    workflowSnapshotJson: text("workflow_snapshot_json").notNull(),
    objective: text("objective").notNull(),
    state: text("state").notNull(),
    pauseRequested: integer("pause_requested").notNull().default(0),
    workspaceBaselineHead: text("workspace_baseline_head"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (table) => [
    index("idx_workflow_runs_conv").on(table.conversationId),
    index("idx_workflow_runs_proj").on(table.projectId),
    index("idx_workflow_runs_state").on(table.state),
  ]
);

export const nodeRunsTable = sqliteTable(
  "node_runs",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowRunsTable.id, { onDelete: "cascade" }),
    stepId: text("step_id").notNull(),
    agentId: text("agent_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    attempt: integer("attempt").notNull().default(1),
    state: text("state").notNull(),
    stopReason: text("stop_reason"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_node_runs_unique_attempt").on(
      table.runId,
      table.stepId,
      table.attempt
    ),
    index("idx_node_runs_run_ord").on(table.runId, table.ordinal),
  ]
);

export const agentSessionsTable = sqliteTable(
  "agent_sessions",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversationsTable.id, { onDelete: "cascade" }),
    nodeRunId: text("node_run_id").references(() => nodeRunsTable.id, {
      onDelete: "set null",
    }),
    agentId: text("agent_id").notNull(),
    providerSessionId: text("provider_session_id"),
    generation: integer("generation").notNull().default(0),
    executionKind: text("execution_kind").notNull().default("single"),
    participantId: text("participant_id"),
    configDigest: text("config_digest"),
    recoveryMode: text("recovery_mode").notNull().default("unknown"),
    cwd: text("cwd").notNull(),
    runtimeVersion: text("runtime_version"),
    canLoadSession: integer("can_load_session").notNull().default(0),
    state: text("state").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_agent_sessions_conv").on(table.conversationId),
    index("idx_agent_sessions_node_run").on(table.nodeRunId),
  ]
);

export const messagesTable = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversationsTable.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => agentSessionsTable.id, {
      onDelete: "set null",
    }),
    nodeRunId: text("node_run_id").references(() => nodeRunsTable.id, {
      onDelete: "set null",
    }),
    agentId: text("agent_id"),
    role: text("role").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    content: text("content").notNull(),
    metadataJson: text("metadata_json"),
    replayed: integer("replayed").notNull().default(0),
    dedupeKey: text("dedupe_key"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_messages_conv_seq").on(table.conversationId, table.seq),
    index("idx_messages_dedupe").on(table.conversationId, table.dedupeKey),
  ]
);

export const eventsTable = sqliteTable(
  "events",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    eventId: text("event_id").notNull().unique(),
    projectId: text("project_id").notNull(),
    conversationId: text("conversation_id"),
    runId: text("run_id"),
    nodeRunId: text("node_run_id"),
    sessionId: text("session_id"),
    type: text("type").notNull(),
    payloadJson: text("payload_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_events_run").on(table.runId, table.seq),
    index("idx_events_conv").on(table.conversationId, table.seq),
  ]
);

export const runCheckpointsTable = sqliteTable("run_checkpoints", {
  runId: text("run_id")
    .primaryKey()
    .references(() => workflowRunsTable.id, { onDelete: "cascade" }),
  lastCompletedStepId: text("last_completed_step_id"),
  lastCompletedOrdinal: integer("last_completed_ordinal").notNull().default(-1),
  activeNodeRunId: text("active_node_run_id"),
  workspaceBaseline: text("workspace_baseline"),
  recoveryMode: text("recovery_mode").notNull().default("none"),
  updatedAt: text("updated_at").notNull(),
});

export const contextHandoffsTable = sqliteTable(
  "context_handoffs",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowRunsTable.id, { onDelete: "cascade" }),
    sourceNodeRunId: text("source_node_run_id")
      .notNull()
      .references(() => nodeRunsTable.id, { onDelete: "cascade" }),
    sourceAgentId: text("source_agent_id").notNull(),
    payloadJson: text("payload_json").notNull(),
    sourceEventStart: integer("source_event_start").notNull(),
    sourceEventEnd: integer("source_event_end").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_handoffs_run").on(table.runId, table.createdAt),
    uniqueIndex("idx_handoffs_node_run").on(table.sourceNodeRunId),
  ]
);

export const projectMemoriesTable = sqliteTable("project_memories", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projectsTable.id, { onDelete: "cascade" }),
  content: text("content").notNull(),
  source: text("source").notNull().default("user"),
  revision: integer("revision").notNull().default(1),
  updatedAt: text("updated_at").notNull(),
});

export const artifactsTable = sqliteTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowRunsTable.id, { onDelete: "cascade" }),
    nodeRunId: text("node_run_id")
      .notNull()
      .references(() => nodeRunsTable.id, { onDelete: "cascade" }),
    relativePath: text("relative_path").notNull(),
    kind: text("kind").notNull(),
    contentHash: text("content_hash").notNull(),
    size: integer("size").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_artifacts_run").on(table.runId)]
);

export const permissionsTable = sqliteTable(
  "permissions",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull(),
    conversationId: text("conversation_id"),
    runId: text("run_id"),
    nodeRunId: text("node_run_id"),
    agentId: text("agent_id").notNull(),
    projectId: text("project_id").notNull(),
    requestId: text("request_id").notNull(),
    toolTitle: text("tool_title").notNull(),
    toolKind: text("tool_kind"),
    locationsJson: text("locations_json"),
    rawInputJson: text("raw_input_json"),
    optionsJson: text("options_json").notNull(),
    decision: text("decision"),
    selectedOptionId: text("selected_option_id"),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
  },
  (table) => [index("idx_permissions_pending").on(table.decision, table.runId)]
);

export const settingsTable = sqliteTable("settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const idempotencyKeysTable = sqliteTable("idempotency_keys", {
  key: text("key").primaryKey(),
  scope: text("scope").notNull(),
  resultJson: text("result_json").notNull(),
  createdAt: text("created_at").notNull(),
});

// ============================================================================
// Team Collaboration Module v1.0 Tables (Migration 0002)
// ============================================================================

export const teamRunsTable = sqliteTable(
  "team_runs",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversationsTable.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    workflowId: text("workflow_id").references(() => workflowsTable.id, {
      onDelete: "set null",
    }),
    teamSnapshotJson: text("team_snapshot_json").notNull(),
    objective: text("objective").notNull(),
    workingStateVersion: integer("working_state_version").notNull().default(0),
    contextMessageSeq: integer("context_message_seq").notNull().default(0),
    intentJson: text("intent_json").notNull(),
    goalContractJson: text("goal_contract_json"),
    planVersion: integer("plan_version").notNull().default(1),
    state: text("state").notNull(),
    authorizedScopeJson: text("authorized_scope_json").notNull(),
    baselineSnapshotRef: text("baseline_snapshot_ref"),
    candidateSnapshotRef: text("candidate_snapshot_ref"),
    usageJson: text("usage_json").notNull(),
    pauseRequested: integer("pause_requested").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    deliverySummary: text("delivery_summary"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (table) => [
    index("idx_team_runs_conv").on(table.conversationId),
    index("idx_team_runs_proj").on(table.projectId),
    index("idx_team_runs_state").on(table.state),
  ]
);

export const teamTasksTable = sqliteTable(
  "team_tasks",
  {
    id: text("id").notNull(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull().default(1),
    title: text("title").notNull(),
    objective: text("objective").notNull(),
    role: text("role").notNull(),
    executorKind: text("executor_kind").notNull().default("agent"),
    assignmentJson: text("assignment_json").notNull(),
    dependenciesJson: text("dependencies_json").notNull(),
    inputsJson: text("inputs_json").notNull(),
    consumesArtifactIdsJson: text("consumes_artifact_ids_json")
      .notNull()
      .default("[]"),
    outputContractsJson: text("output_contracts_json").notNull(),
    acceptanceCriteriaJson: text("acceptance_criteria_json").notNull(),
    readScopeJson: text("read_scope_json").notNull(),
    writeScopeJson: text("write_scope_json").notNull(),
    permission: text("permission").notNull().default("write"),
    verificationCommand: text("verification_command"),
    state: text("state").notNull(),
    fencingToken: integer("fencing_token").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(2),
    attemptCount: integer("attempt_count").notNull().default(0),
    reworkCount: integer("rework_count").notNull().default(0),
    maxRework: integer("max_rework").notNull().default(2),
    priority: integer("priority").notNull().default(0),
    blockedReason: text("blocked_reason"),
    waitingQuestionId: text("waiting_question_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.id] }),
    index("idx_team_tasks_run_state").on(table.runId, table.state),
  ]
);

export const teamAttemptsTable = sqliteTable(
  "team_attempts",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    taskRevision: integer("task_revision").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    memberId: text("member_id").notNull(),
    agentId: text("agent_id").notNull(),
    sessionRef: text("session_ref"),
    contextPacketRef: text("context_packet_ref"),
    workspaceRef: text("workspace_ref"),
    fencingToken: integer("fencing_token").notNull(),
    leaseUntil: integer("lease_until"),
    state: text("state").notNull(),
    failureClass: text("failure_class"),
    stopReason: text("stop_reason"),
    errorMessage: text("error_message"),
    outputSummary: text("output_summary"),
    createdAt: text("created_at").notNull(),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
  },
  (table) => [index("idx_team_attempts_run_task").on(table.runId, table.taskId)]
);

export const teamArtifactsTable = sqliteTable(
  "team_artifacts",
  {
    id: text("id").notNull(),
    version: integer("version").notNull(),
    digest: text("digest").notNull(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    producerMemberId: text("producer_member_id").notNull(),
    kind: text("kind").notNull(),
    location: text("location").notNull(),
    inputRefsJson: text("input_refs_json").notNull(),
    snapshotRef: text("snapshot_ref"),
    summary: text("summary").notNull(),
    contentText: text("content_text"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.id, table.version] }),
    index("idx_team_artifacts_run").on(table.runId, table.createdAt),
  ]
);

export const teamMessagesTable = sqliteTable(
  "team_messages",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    fromMemberId: text("from_member_id").notNull(),
    toJson: text("to_json").notNull(),
    taskId: text("task_id"),
    kind: text("kind").notNull(),
    body: text("body").notNull(),
    artifactRefsJson: text("artifact_refs_json").notNull(),
    correlationId: text("correlation_id"),
    replyTo: text("reply_to"),
    deliveryState: text("delivery_state").notNull().default("unread"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_team_messages_run").on(table.runId, table.createdAt)]
);

export const teamDecisionsTable = sqliteTable(
  "team_decisions",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    version: integer("version").notNull().default(1),
    authority: text("authority").notNull(),
    title: text("title").notNull(),
    rationale: text("rationale").notNull(),
    impactedTaskIdsJson: text("impacted_task_ids_json").notNull(),
    proposedBy: text("proposed_by").notNull(),
    approvedBy: text("approved_by"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_team_decisions_run").on(table.runId, table.createdAt)]
);

export const teamIssuesTable = sqliteTable(
  "team_issues",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    taskId: text("task_id"),
    severity: text("severity").notNull(),
    foundBy: text("found_by").notNull(),
    snapshotRef: text("snapshot_ref"),
    criterion: text("criterion").notNull(),
    expected: text("expected").notNull(),
    actual: text("actual").notNull(),
    evidenceArtifactId: text("evidence_artifact_id"),
    suspectedOwnerMemberId: text("suspected_owner_member_id"),
    state: text("state").notNull().default("open"),
    dedupeKey: text("dedupe_key"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_team_issues_run").on(table.runId, table.state)]
);

export const teamVerificationsTable = sqliteTable(
  "team_verifications",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    taskId: text("task_id"),
    executor: text("executor").notNull(),
    verifierMemberId: text("verifier_member_id"),
    snapshotRef: text("snapshot_ref").notNull(),
    goalVersion: integer("goal_version").notNull().default(1),
    criteriaVersion: integer("criteria_version").notNull().default(1),
    verificationConfigDigest: text("verification_config_digest")
      .notNull()
      .default("default"),
    verdict: text("verdict").notNull(),
    command: text("command"),
    exitCode: integer("exit_code"),
    summary: text("summary").notNull(),
    artifactId: text("artifact_id"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_team_verifications_run").on(table.runId, table.createdAt),
  ]
);

export const teamOutboxTable = sqliteTable(
  "team_outbox",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => teamRunsTable.id, { onDelete: "cascade" }),
    actionType: text("action_type").notNull(),
    payloadJson: text("payload_json").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: text("created_at").notNull(),
    processedAt: text("processed_at"),
  },
  (table) => [index("idx_team_outbox_status").on(table.status, table.createdAt)]
);
