import { z } from "zod";

// ============================================================================
// Team Collaboration Module v1.0 — Domain Contracts & Schemas
// ============================================================================

export const TeamPolicySchema = z.object({
  maxParallelTasks: z.number().int().min(1).max(16).default(3),
  maxAttemptsPerTask: z.number().int().min(1).max(5).default(2),
  maxPlanRevisions: z.number().int().min(1).max(10).default(3),
  maxTotalTasks: z.number().int().min(1).max(64).default(24),
  maxTurns: z.number().int().min(1).max(200).default(60),
  maxConsultRounds: z.number().int().min(1).max(20).default(6),
  deadlineMs: z.number().int().positive().optional(),
  fallback: z.enum(["never", "approved_candidates"]).default("never"),
  approval: z
    .enum(["supervised", "autonomous_within_scope"])
    .default("supervised"),
  independentReview: z.boolean().default(true),
});
export type TeamPolicy = z.infer<typeof TeamPolicySchema>;

export const TeamMemberIdentitySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  agentRef: z.string().min(1),
  role: z.string().min(1), // leader | writer | developer | verifier | reviewer | researcher | custom
  instructions: z.string().default(""),
  skills: z.array(z.string()).default([]),
  permission: z.enum(["write", "readonly"]).default("write"),
  maxConcurrency: z.number().int().min(1).max(4).default(1),
});
export type TeamMemberIdentity = z.infer<typeof TeamMemberIdentitySchema>;

export const TeamSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  members: z.array(TeamMemberIdentitySchema),
  leaderMemberId: z.string().optional(),
  policy: TeamPolicySchema,
});
export type TeamSnapshot = z.infer<typeof TeamSnapshotSchema>;

// ----------------------------------------------------------------------------
// Intent Router
// ----------------------------------------------------------------------------

export const CollaborationIntentKindSchema = z.enum([
  "ask",
  "task",
  "mission",
  "control",
]);
export type CollaborationIntentKind = z.infer<
  typeof CollaborationIntentKindSchema
>;

export const CollaborationStrategySchema = z.enum([
  "direct",
  "fanout",
  "chain",
  "review",
  "team",
]);
export type CollaborationStrategy = z.infer<typeof CollaborationStrategySchema>;

export const MemberConstraintSchema = z.object({
  agentRef: z.string().min(1),
  memberId: z.string().optional(),
  roleHint: z.string().optional(),
  binding: z.enum(["required", "preferred", "auto"]).default("required"),
  permission: z.enum(["write", "readonly"]).default("write"),
  taskSummary: z.string().optional(),
});
export type MemberConstraint = z.infer<typeof MemberConstraintSchema>;

export const ControlActionKindSchema = z.enum([
  "pause",
  "resume",
  "cancel",
  "reassign",
  "update_goal",
  "takeover",
  "approve",
]);
export type ControlActionKind = z.infer<typeof ControlActionKindSchema>;

export const CollaborationIntentSchema = z.object({
  kind: CollaborationIntentKindSchema,
  objective: z.string().min(1),
  strategy: CollaborationStrategySchema,
  memberConstraints: z.array(MemberConstraintSchema).default([]),
  requiredOrder: z.array(z.tuple([z.string(), z.string()])).default([]),
  allowedEffects: z.array(z.string()).default(["read"]),
  needsPlanning: z.boolean().default(false),
  needsApproval: z.boolean().default(false),
  relatedRunId: z.string().optional(),
  controlAction: ControlActionKindSchema.optional(),
  controlTargetAgentRef: z.string().optional(),
  unavailableRequiredAgents: z.array(z.string()).default([]),
  ambiguousNote: z.string().optional(),
});
export type CollaborationIntent = z.infer<typeof CollaborationIntentSchema>;

export const ExecutionPreviewTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  role: z.string().min(1),
  executorKind: z.enum(["agent", "system"]).default("agent"),
  memberId: z.string().optional(),
  agentRef: z.string().optional(),
  binding: z.enum(["required", "preferred", "auto"]).default("required"),
  dependencies: z.array(z.string()).default([]),
  permission: z.enum(["write", "readonly"]).default("write"),
  writeScope: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
});
export type ExecutionPreviewTask = z.infer<typeof ExecutionPreviewTaskSchema>;

export const ExecutionPreviewSchema = z.object({
  intent: CollaborationIntentSchema,
  teamName: z.string().min(1),
  summary: z.string().min(1),
  tasks: z.array(ExecutionPreviewTaskSchema),
  requiresConfirmation: z.boolean(),
  warnings: z.array(z.string()).default([]),
  estimatedWriteScope: z.array(z.string()).default([]),
});
export type ExecutionPreview = z.infer<typeof ExecutionPreviewSchema>;

export const RouteDecisionSchema = z.object({
  mode: z.enum(["direct_existing", "team_runtime", "control_existing", "blocked"]),
  intent: CollaborationIntentSchema,
  directAgentId: z.string().optional(),
  preview: ExecutionPreviewSchema.optional(),
  reason: z.string(),
});
export type RouteDecision = z.infer<typeof RouteDecisionSchema>;

// ----------------------------------------------------------------------------
// Goal Contract, Plans, Tasks & Attempts
// ----------------------------------------------------------------------------

export const GoalCriterionSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  evidenceRequired: z.array(z.string()).default([]),
  verificationMethod: z.string().default("review"),
  mandatory: z.boolean().default(true),
});
export type GoalCriterion = z.infer<typeof GoalCriterionSchema>;

export const GoalContractSchema = z.object({
  version: z.number().int().min(1).default(1),
  objective: z.string().min(1),
  successCriteria: z.array(GoalCriterionSchema).default([]),
  constraints: z.array(z.string()).default([]),
  nonGoals: z.array(z.string()).default([]),
});
export type GoalContract = z.infer<typeof GoalContractSchema>;

export const TeamArtifactRefSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().min(1),
  digest: z.string().min(1),
});
export type TeamArtifactRef = z.infer<typeof TeamArtifactRefSchema>;

export const TeamArtifactKindSchema = z.enum([
  "answer",
  "document",
  "contract",
  "patch",
  "commit",
  "test-report",
  "review-report",
  "decision",
  "checkpoint",
]);
export type TeamArtifactKind = z.infer<typeof TeamArtifactKindSchema>;

export const TeamArtifactSchema = z.object({
  ref: TeamArtifactRefSchema,
  runId: z.string().min(1),
  taskId: z.string().min(1),
  attemptId: z.string().min(1),
  producerMemberId: z.string().min(1),
  kind: TeamArtifactKindSchema,
  location: z.string(),
  inputRefs: z.array(TeamArtifactRefSchema).default([]),
  snapshotRef: z.string().optional(),
  summary: z.string(),
  contentText: z.string().optional(),
  createdAt: z.string(),
});
export type TeamArtifact = z.infer<typeof TeamArtifactSchema>;

export const OutputContractSchema = z.object({
  artifactId: z.string().min(1),
  kind: TeamArtifactKindSchema,
  description: z.string().default(""),
  required: z.boolean().default(true),
  pathHint: z.string().optional(),
});
export type OutputContract = z.infer<typeof OutputContractSchema>;

export const TeamTaskStateSchema = z.enum([
  "pending",
  "ready",
  "running",
  "submitted",
  "verifying",
  "succeeded",
  "needs_revision",
  "blocked",
  "retry_wait",
  "failed",
  "cancelling",
  "cancelled",
  "superseded",
]);
export type TeamTaskState = z.infer<typeof TeamTaskStateSchema>;

export const TeamFailureClassSchema = z.enum([
  "transient",
  "auth",
  "quota",
  "invalid_output",
  "permission_denied",
  "verification_failed",
  "conflict",
  "cancelled",
  "unknown",
]);
export type TeamFailureClass = z.infer<typeof TeamFailureClassSchema>;

export const TeamTaskAssignmentSchema = z.object({
  memberId: z.string().optional(),
  candidateMemberIds: z.array(z.string()).optional(),
  binding: z.enum(["required", "preferred", "auto"]).default("auto"),
});
export type TeamTaskAssignment = z.infer<typeof TeamTaskAssignmentSchema>;

export const TeamTaskSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  revision: z.number().int().min(1).default(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  role: z.string().min(1),
  executorKind: z.enum(["agent", "system"]).default("agent"),
  assignment: TeamTaskAssignmentSchema,
  dependencies: z.array(z.string()).default([]),
  inputs: z.array(TeamArtifactRefSchema).default([]),
  consumesArtifactIds: z.array(z.string()).default([]),
  outputContracts: z.array(OutputContractSchema).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
  readScope: z.array(z.string()).default(["*"]),
  writeScope: z.array(z.string()).default([]),
  permission: z.enum(["write", "readonly"]).default("write"),
  verificationCommand: z.string().optional(),
  state: TeamTaskStateSchema,
  fencingToken: z.number().int().min(0).default(0),
  maxAttempts: z.number().int().min(1).default(2),
  attemptCount: z.number().int().min(0).default(0),
  reworkCount: z.number().int().min(0).default(0),
  maxRework: z.number().int().min(0).default(2),
  priority: z.number().int().default(0),
  blockedReason: z.string().optional(),
  waitingQuestionId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TeamTask = z.infer<typeof TeamTaskSchema>;

export const TeamAttemptStateSchema = z.enum([
  "claimed",
  "running",
  "submitted",
  "suspended",
  "succeeded",
  "failed",
  "cancelled",
  "stale_rejected",
]);
export type TeamAttemptState = z.infer<typeof TeamAttemptStateSchema>;

export const TeamAttemptSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  taskId: z.string().min(1),
  taskRevision: z.number().int().min(1),
  attemptNumber: z.number().int().min(1),
  memberId: z.string().min(1),
  agentId: z.string().min(1),
  sessionRef: z.string().optional(),
  contextPacketRef: z.string().optional(),
  workspaceRef: z.string().optional(),
  fencingToken: z.number().int().min(1),
  leaseUntil: z.number().int().optional(),
  state: TeamAttemptStateSchema,
  failureClass: TeamFailureClassSchema.optional(),
  stopReason: z.string().optional(),
  errorMessage: z.string().optional(),
  outputSummary: z.string().optional(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
});
export type TeamAttempt = z.infer<typeof TeamAttemptSchema>;

export const TeamRunStateSchema = z.enum([
  "planning",
  "running",
  "waiting_for_input",
  "pausing",
  "paused",
  "cancelling",
  "verifying",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
]);
export type TeamRunState = z.infer<typeof TeamRunStateSchema>;

export const PlanTaskProposalSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  role: z.string().min(1),
  executorKind: z.enum(["agent", "system"]).default("agent"),
  memberId: z.string().optional(),
  candidateMemberIds: z.array(z.string()).optional(),
  binding: z.enum(["required", "preferred", "auto"]).default("auto"),
  dependsOn: z.array(z.string()).default([]),
  consumes: z.array(z.string()).default([]),
  produces: z.array(OutputContractSchema).default([]),
  acceptance: z.array(z.string()).default([]),
  readScope: z.array(z.string()).default(["*"]),
  writeScope: z.array(z.string()).default([]),
  permission: z.enum(["write", "readonly"]).default("write"),
  verificationCommand: z.string().optional(),
  priority: z.number().int().default(0),
});
export type PlanTaskProposal = z.infer<typeof PlanTaskProposalSchema>;

export const PlanProposalSchema = z.object({
  objective: z.string().min(1),
  planVersion: z.number().int().min(1),
  goalContract: GoalContractSchema.optional(),
  tasks: z.array(PlanTaskProposalSchema).min(1),
});
export type PlanProposal = z.infer<typeof PlanProposalSchema>;

export const PlanPatchSchema = z.object({
  expectedPlanVersion: z.number().int().min(1),
  reason: z.string().min(1),
  addTasks: z.array(PlanTaskProposalSchema).default([]),
  cancelTaskIds: z.array(z.string()).default([]),
  supersedeTaskIds: z.array(z.string()).default([]),
  updateGoalContract: GoalContractSchema.optional(),
  requiresUserApproval: z.boolean().default(false),
});
export type PlanPatch = z.infer<typeof PlanPatchSchema>;

// ----------------------------------------------------------------------------
// TeamBus: Mailbox, Decisions, Issues & Verification
// ----------------------------------------------------------------------------

export const TeamBusMessageKindSchema = z.enum([
  "message",
  "question",
  "answer",
  "blocker",
  "decision_proposed",
  "decision_recorded",
  "review_request",
  "issue",
  "delegation_request",
]);
export type TeamBusMessageKind = z.infer<typeof TeamBusMessageKindSchema>;

export const TeamBusMessageSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  fromMemberId: z.string().min(1),
  to: z.object({
    memberId: z.string().optional(),
    role: z.string().optional(),
    channel: z.literal("team").optional(),
  }),
  taskId: z.string().optional(),
  kind: TeamBusMessageKindSchema,
  body: z.string().min(1),
  artifactRefs: z.array(TeamArtifactRefSchema).default([]),
  correlationId: z.string().optional(),
  replyTo: z.string().optional(),
  deliveryState: z
    .enum(["unread", "read", "answered", "timed_out", "expired"])
    .default("unread"),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TeamBusMessage = z.infer<typeof TeamBusMessageSchema>;

export const TeamDecisionSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  version: z.number().int().min(1),
  authority: z.enum(["user", "goal", "leader", "member"]),
  title: z.string().min(1),
  rationale: z.string(),
  impactedTaskIds: z.array(z.string()).default([]),
  proposedBy: z.string().min(1),
  approvedBy: z.string().optional(),
  createdAt: z.string(),
});
export type TeamDecision = z.infer<typeof TeamDecisionSchema>;

export const TeamIssueSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  taskId: z.string().optional(),
  severity: z.enum(["blocker", "high", "medium", "low"]).default("high"),
  foundBy: z.string().min(1),
  snapshotRef: z.string().optional(),
  criterion: z.string().default(""),
  expected: z.string().default(""),
  actual: z.string().default(""),
  evidenceArtifactId: z.string().optional(),
  suspectedOwnerMemberId: z.string().optional(),
  state: z.enum(["open", "assigned", "resolved", "wontfix"]).default("open"),
  dedupeKey: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TeamIssue = z.infer<typeof TeamIssueSchema>;

export const TeamVerificationRecordSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  taskId: z.string().optional(),
  executor: z.enum(["system_runner", "agent_reviewer"]),
  verifierMemberId: z.string().optional(),
  snapshotRef: z.string().min(1),
  goalVersion: z.number().int().min(1).default(1),
  criteriaVersion: z.number().int().min(1).default(1),
  verificationConfigDigest: z.string().default("default"),
  verdict: z.enum(["pass", "fail", "unverified"]),
  command: z.string().optional(),
  exitCode: z.number().int().optional(),
  summary: z.string(),
  artifactId: z.string().optional(),
  createdAt: z.string(),
});
export type TeamVerificationRecord = z.infer<
  typeof TeamVerificationRecordSchema
>;

export const AgentExecutionCapabilitySchema = z.object({
  agentId: z.string().min(1),
  agentName: z.string().min(1),
  ready: z.boolean(),
  supportsSessionLoad: z.boolean(),
  supportsMcpInjection: z.boolean(),
  supportsStructuredOutput: z.boolean(),
  maxConcurrency: z.number().int().min(1),
  probedAt: z.string(),
  notes: z.string().optional(),
});
export type AgentExecutionCapability = z.infer<
  typeof AgentExecutionCapabilitySchema
>;

export const TeamRunUsageSchema = z.object({
  totalTurns: z.number().int().min(0).default(0),
  totalTasks: z.number().int().min(0).default(0),
  planRevisions: z.number().int().min(0).default(0),
  consultRounds: z.number().int().min(0).default(0),
  reworkCount: z.number().int().min(0).default(0),
});
export type TeamRunUsage = z.infer<typeof TeamRunUsageSchema>;

export const TeamRunSnapshotSchema = z.object({
  id: z.string().min(1),
  conversationId: z.string().min(1),
  projectId: z.string().min(1),
  workflowId: z.string().optional(),
  teamSnapshot: TeamSnapshotSchema,
  objective: z.string(),
  intent: CollaborationIntentSchema,
  goalContract: GoalContractSchema.optional(),
  workingStateVersion: z.number().int().nonnegative().optional(),
  contextMessageSeq: z.number().int().nonnegative().optional(),
  planVersion: z.number().int().min(1),
  state: TeamRunStateSchema,
  authorizedScope: z.object({
    allowWrite: z.boolean(),
    allowedWritePaths: z.array(z.string()).default(["*"]),
    allowExternalCommands: z.boolean().default(false),
    userTakeoverActive: z.boolean().default(false),
  }),
  baselineSnapshotRef: z.string().optional(),
  candidateSnapshotRef: z.string().optional(),
  retainedWorktrees: z.array(z.object({ taskId: z.string(), path: z.string() })).optional(),
  usage: TeamRunUsageSchema,
  pauseRequested: z.boolean().default(false),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  deliverySummary: z.string().optional(),
  tasks: z.array(TeamTaskSchema),
  attempts: z.array(TeamAttemptSchema),
  artifacts: z.array(TeamArtifactSchema),
  messages: z.array(TeamBusMessageSchema),
  decisions: z.array(TeamDecisionSchema),
  issues: z.array(TeamIssueSchema),
  verifications: z.array(TeamVerificationRecordSchema),
  milestones: z.object({
    total: z.number().int(),
    succeeded: z.number().int(),
    running: z.number().int(),
    verifying: z.number().int(),
    blocked: z.number().int(),
    failed: z.number().int(),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().optional(),
});
export type TeamRunSnapshot = z.infer<typeof TeamRunSnapshotSchema>;
