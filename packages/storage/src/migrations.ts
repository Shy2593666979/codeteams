import type { Database } from "bun:sqlite";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "0001_initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        canonical_path TEXT NOT NULL UNIQUE,
        git_root TEXT,
        created_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL,
        archived_at TEXT
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        vendor TEXT NOT NULL,
        official_url TEXT NOT NULL,
        logo_asset_id TEXT,
        source TEXT NOT NULL,
        registry_id TEXT,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL,
        env_refs_json TEXT NOT NULL,
        pinned_version TEXT,
        installed_version TEXT,
        verification TEXT NOT NULL,
        automation_policy TEXT NOT NULL,
        automation_note TEXT,
        description TEXT,
        install_command_hint TEXT,
        detect_binary TEXT,
        capabilities_json TEXT,
        last_tested_at TEXT,
        last_error TEXT,
        is_custom INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        current_version INTEGER NOT NULL DEFAULT 1,
        latest_version_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_versions (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        definition_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_versions_wf_ver
        ON workflow_versions(workflow_id, version);

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        mode TEXT NOT NULL,
        agent_id TEXT,
        workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_project
        ON conversations(project_id);

      CREATE TABLE IF NOT EXISTS workflow_runs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
        workflow_version_id TEXT REFERENCES workflow_versions(id) ON DELETE SET NULL,
        workflow_snapshot_json TEXT NOT NULL,
        objective TEXT NOT NULL,
        state TEXT NOT NULL,
        pause_requested INTEGER NOT NULL DEFAULT 0,
        workspace_baseline_head TEXT,
        error_code TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_conv ON workflow_runs(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_proj ON workflow_runs(project_id);
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_state ON workflow_runs(state);

      CREATE TABLE IF NOT EXISTS node_runs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        step_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1,
        state TEXT NOT NULL,
        stop_reason TEXT,
        error_code TEXT,
        error_message TEXT,
        started_at TEXT,
        finished_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_node_runs_unique_attempt
        ON node_runs(run_id, step_id, attempt);
      CREATE INDEX IF NOT EXISTS idx_node_runs_run_ord
        ON node_runs(run_id, ordinal);

      CREATE TABLE IF NOT EXISTS agent_sessions (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        node_run_id TEXT REFERENCES node_runs(id) ON DELETE SET NULL,
        agent_id TEXT NOT NULL,
        provider_session_id TEXT,
        cwd TEXT NOT NULL,
        runtime_version TEXT,
        can_load_session INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_sessions_conv ON agent_sessions(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_agent_sessions_node_run ON agent_sessions(node_run_id);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        node_run_id TEXT REFERENCES node_runs(id) ON DELETE SET NULL,
        agent_id TEXT,
        role TEXT NOT NULL,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata_json TEXT,
        replayed INTEGER NOT NULL DEFAULT 0,
        dedupe_key TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_conv_seq ON messages(conversation_id, seq);
      CREATE INDEX IF NOT EXISTS idx_messages_dedupe ON messages(conversation_id, dedupe_key);

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        conversation_id TEXT,
        run_id TEXT,
        node_run_id TEXT,
        session_id TEXT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, seq);
      CREATE INDEX IF NOT EXISTS idx_events_conv ON events(conversation_id, seq);

      CREATE TABLE IF NOT EXISTS run_checkpoints (
        run_id TEXT PRIMARY KEY REFERENCES workflow_runs(id) ON DELETE CASCADE,
        last_completed_step_id TEXT,
        last_completed_ordinal INTEGER NOT NULL DEFAULT -1,
        active_node_run_id TEXT,
        workspace_baseline TEXT,
        recovery_mode TEXT NOT NULL DEFAULT 'none',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS context_handoffs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        source_node_run_id TEXT NOT NULL REFERENCES node_runs(id) ON DELETE CASCADE,
        source_agent_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        source_event_start INTEGER NOT NULL,
        source_event_end INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_handoffs_run ON context_handoffs(run_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_handoffs_node_run ON context_handoffs(source_node_run_id);

      CREATE TABLE IF NOT EXISTS project_memories (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'user',
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        node_run_id TEXT NOT NULL REFERENCES node_runs(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        kind TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);

      CREATE TABLE IF NOT EXISTS permissions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        conversation_id TEXT,
        run_id TEXT,
        node_run_id TEXT,
        agent_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        tool_title TEXT NOT NULL,
        tool_kind TEXT,
        locations_json TEXT,
        raw_input_json TEXT,
        options_json TEXT NOT NULL,
        decision TEXT,
        selected_option_id TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_permissions_pending ON permissions(decision, run_id);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: "0002_team_collaboration_runtime",
    sql: `
      CREATE TABLE IF NOT EXISTS team_runs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
        team_snapshot_json TEXT NOT NULL,
        objective TEXT NOT NULL,
        intent_json TEXT NOT NULL,
        goal_contract_json TEXT,
        plan_version INTEGER NOT NULL DEFAULT 1,
        state TEXT NOT NULL,
        authorized_scope_json TEXT NOT NULL,
        baseline_snapshot_ref TEXT,
        candidate_snapshot_ref TEXT,
        usage_json TEXT NOT NULL,
        pause_requested INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT,
        delivery_summary TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_team_runs_conv ON team_runs(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_team_runs_proj ON team_runs(project_id);
      CREATE INDEX IF NOT EXISTS idx_team_runs_state ON team_runs(state);

      CREATE TABLE IF NOT EXISTS team_tasks (
        id TEXT NOT NULL,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 1,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        role TEXT NOT NULL,
        executor_kind TEXT NOT NULL DEFAULT 'agent',
        assignment_json TEXT NOT NULL,
        dependencies_json TEXT NOT NULL,
        inputs_json TEXT NOT NULL,
        consumes_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        output_contracts_json TEXT NOT NULL,
        acceptance_criteria_json TEXT NOT NULL,
        read_scope_json TEXT NOT NULL,
        write_scope_json TEXT NOT NULL,
        permission TEXT NOT NULL DEFAULT 'write',
        verification_command TEXT,
        state TEXT NOT NULL,
        fencing_token INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 2,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        rework_count INTEGER NOT NULL DEFAULT 0,
        max_rework INTEGER NOT NULL DEFAULT 2,
        priority INTEGER NOT NULL DEFAULT 0,
        blocked_reason TEXT,
        waiting_question_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_team_tasks_run_state ON team_tasks(run_id, state);

      CREATE TABLE IF NOT EXISTS team_attempts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        task_revision INTEGER NOT NULL,
        attempt_number INTEGER NOT NULL,
        member_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        session_ref TEXT,
        workspace_ref TEXT,
        fencing_token INTEGER NOT NULL,
        lease_until INTEGER,
        state TEXT NOT NULL,
        failure_class TEXT,
        stop_reason TEXT,
        error_message TEXT,
        output_summary TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_team_attempts_run_task ON team_attempts(run_id, task_id);

      CREATE TABLE IF NOT EXISTS team_artifacts (
        id TEXT NOT NULL,
        version INTEGER NOT NULL,
        digest TEXT NOT NULL,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        producer_member_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        location TEXT NOT NULL,
        input_refs_json TEXT NOT NULL,
        snapshot_ref TEXT,
        summary TEXT NOT NULL,
        content_text TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_team_artifacts_run ON team_artifacts(run_id, created_at);

      CREATE TABLE IF NOT EXISTS team_messages (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        from_member_id TEXT NOT NULL,
        to_json TEXT NOT NULL,
        task_id TEXT,
        kind TEXT NOT NULL,
        body TEXT NOT NULL,
        artifact_refs_json TEXT NOT NULL,
        correlation_id TEXT,
        reply_to TEXT,
        delivery_state TEXT NOT NULL DEFAULT 'unread',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_team_messages_run ON team_messages(run_id, created_at);

      CREATE TABLE IF NOT EXISTS team_decisions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 1,
        authority TEXT NOT NULL,
        title TEXT NOT NULL,
        rationale TEXT NOT NULL,
        impacted_task_ids_json TEXT NOT NULL,
        proposed_by TEXT NOT NULL,
        approved_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_team_decisions_run ON team_decisions(run_id, created_at);

      CREATE TABLE IF NOT EXISTS team_issues (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        task_id TEXT,
        severity TEXT NOT NULL,
        found_by TEXT NOT NULL,
        snapshot_ref TEXT,
        criterion TEXT NOT NULL,
        expected TEXT NOT NULL,
        actual TEXT NOT NULL,
        evidence_artifact_id TEXT,
        suspected_owner_member_id TEXT,
        state TEXT NOT NULL DEFAULT 'open',
        dedupe_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_team_issues_run ON team_issues(run_id, state);

      CREATE TABLE IF NOT EXISTS team_verifications (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        task_id TEXT,
        executor TEXT NOT NULL,
        verifier_member_id TEXT,
        snapshot_ref TEXT NOT NULL,
        goal_version INTEGER NOT NULL DEFAULT 1,
        criteria_version INTEGER NOT NULL DEFAULT 1,
        verification_config_digest TEXT NOT NULL DEFAULT 'default',
        verdict TEXT NOT NULL,
        command TEXT,
        exit_code INTEGER,
        summary TEXT NOT NULL,
        artifact_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_team_verifications_run ON team_verifications(run_id, created_at);

      CREATE TABLE IF NOT EXISTS team_outbox (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        processed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_team_outbox_status ON team_outbox(status, created_at);
    `,
  },
  {
    version: 3,
    name: "execution_context_delivery",
    sql: `
      ALTER TABLE agent_sessions ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE agent_sessions ADD COLUMN config_digest TEXT;
      ALTER TABLE agent_sessions ADD COLUMN recovery_mode TEXT NOT NULL DEFAULT 'unknown';
      CREATE TABLE context_packets (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        request_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_context_packets_conversation ON context_packets(conversation_id, created_at);
      CREATE INDEX idx_context_packets_session ON context_packets(session_id);
      CREATE TABLE context_deliveries (
        packet_id TEXT PRIMARY KEY REFERENCES context_packets(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('prepared','sent','completed','uncertain')),
        result_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    name: "conversation_working_state",
    sql: `
      CREATE TABLE conversation_state_versions (
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        source_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY(conversation_id, version),
        UNIQUE(conversation_id, source_message_id)
      );
    `,
  },
  {
    version: 5,
    name: "unified_team_execution_context",
    sql: `
      ALTER TABLE agent_sessions ADD COLUMN execution_kind TEXT NOT NULL DEFAULT 'single';
      ALTER TABLE agent_sessions ADD COLUMN participant_id TEXT;
      ALTER TABLE team_attempts ADD COLUMN context_packet_ref TEXT;
      ALTER TABLE team_runs ADD COLUMN working_state_version INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE team_runs ADD COLUMN context_message_seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE context_packets ADD COLUMN request_ref TEXT;
      CREATE TABLE context_packets_next (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        request_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        request_ref TEXT
      );
      INSERT INTO context_packets_next SELECT * FROM context_packets;
      CREATE TABLE context_deliveries_next (
        packet_id TEXT PRIMARY KEY REFERENCES context_packets_next(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('prepared','sent','completed','uncertain')),
        result_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO context_deliveries_next SELECT * FROM context_deliveries;
      DROP TABLE context_deliveries;
      DROP TABLE context_packets;
      ALTER TABLE context_packets_next RENAME TO context_packets;
      ALTER TABLE context_deliveries_next RENAME TO context_deliveries;
      CREATE INDEX idx_context_packets_conversation ON context_packets(conversation_id, created_at);
      CREATE INDEX idx_context_packets_session ON context_packets(session_id);
    `,
  },
  {
    version: 6,
    name: "team_workspace_recovery",
    sql: `
      CREATE TABLE team_workspace_baselines (
        run_id TEXT PRIMARY KEY REFERENCES team_runs(id) ON DELETE CASCADE,
        manifest_json TEXT NOT NULL
      );
      CREATE TABLE team_workspaces (
        worktree_path TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        git_root TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        write_scope_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'retained'
      );
      CREATE INDEX idx_team_workspaces_run ON team_workspaces(run_id);
    `,
  },
  {
    version: 7,
    name: "cli_history_imports",
    sql: `
      CREATE TABLE cli_history_imports (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('background','native')),
        source_label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(project_id, agent_id, fingerprint, mode)
      );
    `,
  },
];

export function runMigrations(sqlite: Database): number[] {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = sqlite
    .query<{ version: number }, []>("SELECT version FROM schema_migrations")
    .all();
  const appliedSet = new Set(appliedRows.map((r) => r.version));
  const newlyApplied: number[] = [];

  for (const migration of MIGRATIONS) {
    if (appliedSet.has(migration.version)) continue;

    const tx = sqlite.transaction(() => {
      sqlite.exec(migration.sql);
      sqlite
        .query(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)"
        )
        .run(migration.version, migration.name, new Date().toISOString());
    });

    tx();
    newlyApplied.push(migration.version);
  }

  return newlyApplied;
}
