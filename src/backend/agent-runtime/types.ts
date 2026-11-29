export type TaskStatus =
  | "PENDING"
  | "PLANNING"
  | "EXECUTING"
  | "VERIFYING"
  | "RETRYING"
  | "BLOCKED"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export type VerificationMethod =
  | "file_exists"
  | "http_check"
  | "process_status"
  | "browser_inspect"
  | "screenshot_inspect"
  | "tool_output"
  | "database_query";

export type AgentRole =
  | "research"
  | "coding"
  | "browser"
  | "computer_use"
  | "verification";

export type ErrorCategory =
  | "TRANSIENT_NETWORK"
  | "RATE_LIMIT"
  | "TOOL_TIMEOUT"
  | "FOCUS_MISMATCH"
  | "PERMISSION_DENIED"
  | "INVALID_ARGS"
  | "NOT_FOUND"
  | "PERMANENT";

export interface VerificationSpec {
  method: VerificationMethod;
  target?: string;
  expected?: string;
}

export interface VerificationRecord {
  id: string;
  subtaskId: string;
  method: VerificationMethod;
  expectedResult: string;
  actualResult: string;
  evidence: string;
  verified: boolean;
  timestamp: string;
}

export interface RecoveryDecision {
  id: string;
  taskId: string;
  subtaskId: string;
  errorCategory: ErrorCategory;
  errorMessage: string;
  action: "retry_backoff" | "alternative_tool" | "replan" | "block" | "abort";
  alternativeTool?: string;
  reason: string;
  attempt: number;
  backoffMs: number;
  timestamp: string;
}

export interface SubtaskRecord {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
  status: TaskStatus;
  assignedRole?: AgentRole;
  expectedVerification?: VerificationSpec;
  attempts: number;
  maxAttempts: number;
  result?: unknown;
  verification?: VerificationRecord;
  error?: string;
}

export interface TaskCheckpoint {
  id: string;
  subtaskId?: string;
  status: TaskStatus;
  summary: string;
  timestamp: string;
}

export interface ExecutionHistoryEntry {
  step: number;
  subtaskId?: string;
  phase: TaskStatus;
  message: string;
  timestamp: string;
}

export interface ToolExecutionRecord {
  id: string;
  taskId: string;
  subtaskId?: string;
  toolName: string;
  argsJson: string;
  actionHash: string;
  ok: boolean;
  outputSummary: string;
  irreversible: boolean;
  timestamp: string;
}

export interface AutonomousTask {
  id: string;
  objective: string;
  status: TaskStatus;
  subtasks: SubtaskRecord[];
  checkpoints: TaskCheckpoint[];
  executionHistory: ExecutionHistoryEntry[];
  toolCallsLog: ToolExecutionRecord[];
  recoveryDecisions: RecoveryDecision[];
  finalReport?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string;
}

export interface KnownErrorEntry {
  errorCategory: ErrorCategory;
  pattern: string;
  resolution: string;
  occurrences: number;
  lastSeenAt: string;
}
