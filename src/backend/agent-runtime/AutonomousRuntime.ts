import type { LLMProvider } from "../../shared/interfaces/index.js";
import type { AIConfig } from "../../shared/types/index.js";
import type { PermissionScope, SystemOpsService } from "../agent-skills/SystemOpsService.js";
import type { ToolRegistry } from "../ai/tool-calling/ToolRegistry.js";
import type { AgentBrowserService } from "../browser/AgentBrowserService.js";
import { ErrorRecoveryEngine } from "./ErrorRecoveryEngine.js";
import { computeActionHash, TaskMemoryStore } from "./TaskMemoryStore.js";
import { VerificationEngine } from "./VerificationEngine.js";
import type {
  AgentRole,
  AutonomousTask,
  SubtaskRecord,
  VerificationRecord,
  VerificationSpec
} from "./types.js";

export interface SubtaskDefinitionInput {
  id?: string;
  title: string;
  description: string;
  dependsOn?: string[];
  assignedRole?: AgentRole;
  expectedVerification?: VerificationSpec;
  maxAttempts?: number;
}

export interface SubtaskExecutionOutcome {
  toolName?: string;
  args?: Record<string, unknown>;
  output: unknown;
  verification?: VerificationRecord;
}

export type SubtaskExecutor = (
  subtask: SubtaskRecord,
  task: AutonomousTask,
  runtime: AutonomousRuntime
) => Promise<SubtaskExecutionOutcome>;

const TOOL_PERMISSION_SCOPE: Record<string, PermissionScope> = {
  terminal_run: "terminal",
  file_write: "file_write",
  file_delete: "file_delete",
  computer_use: "computer_use",
  screen_control: "computer_use",
  game_control: "game_control",
  playwright_automate: "browser_automation",
  web_interact: "browser_automation"
};

const ROLE_INSTRUCTIONS: Record<AgentRole, string> = {
  research: "You are NIKA's Research Agent. Gather verified facts, URLs, and concise summaries.",
  coding: "You are NIKA's Coding Agent. Inspect code, write clean fixes, and verify builds/tests.",
  browser: "You are NIKA's Browser Agent. Navigate, interact, and inspect live web state.",
  computer_use: "You are NIKA's Computer Use Agent. Follow perceive -> act -> verify on Windows.",
  verification: "You are NIKA's Verification Agent. Never trust claims without concrete evidence."
};

export class AutonomousRuntime {
  readonly store: TaskMemoryStore;
  readonly verifier: VerificationEngine;
  readonly recovery: ErrorRecoveryEngine;
  private readonly cancelledTasks = new Set<string>();
  private readonly maxLoopIterations = 40;

  constructor(
    private readonly deps: {
      userDataDir: string;
      toolRegistry: ToolRegistry;
      provider?: LLMProvider;
      systemOps?: SystemOpsService;
      browserService?: AgentBrowserService;
      onTaskEvent?: (task: AutonomousTask) => void;
    }
  ) {
    this.store = new TaskMemoryStore(deps.userDataDir);
    this.verifier = new VerificationEngine();
    this.recovery = new ErrorRecoveryEngine();
  }

  createTask(objective: string, subtasks?: SubtaskDefinitionInput[]): AutonomousTask {
    const now = new Date().toISOString();
    const id = `atask_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const normalizedSubtasks: SubtaskRecord[] = (subtasks ?? []).map((s, idx) => ({
      id: s.id ?? `sub_${idx + 1}`,
      title: s.title.trim(),
      description: s.description.trim(),
      dependsOn: s.dependsOn ?? [],
      status: "PENDING",
      assignedRole: s.assignedRole,
      expectedVerification: s.expectedVerification,
      attempts: 0,
      maxAttempts: s.maxAttempts ?? 3
    }));

    const task: AutonomousTask = {
      id,
      objective: objective.trim(),
      status: normalizedSubtasks.length > 0 ? "EXECUTING" : "PLANNING",
      subtasks: normalizedSubtasks,
      checkpoints: [
        {
          id: `cp_${Date.now()}`,
          status: normalizedSubtasks.length > 0 ? "EXECUTING" : "PLANNING",
          summary: `Task created with ${normalizedSubtasks.length} subtask(s).`,
          timestamp: now
        }
      ],
      executionHistory: [
        {
          step: 0,
          phase: "PLANNING",
          message: `Objective received: ${objective.trim()}`,
          timestamp: now
        }
      ],
      toolCallsLog: [],
      recoveryDecisions: [],
      createdAt: now,
      updatedAt: now
    };

    this.store.saveTask(task);
    this.deps.onTaskEvent?.(task);
    return task;
  }

  cancelTask(taskId: string): AutonomousTask | null {
    this.cancelledTasks.add(taskId);
    const task = this.store.getTask(taskId);
    if (!task) return null;
    if (task.status === "COMPLETED" || task.status === "FAILED" || task.status === "CANCELLED") {
      return task;
    }
    const now = new Date().toISOString();
    task.status = "CANCELLED";
    task.cancelledAt = now;
    for (const sub of task.subtasks) {
      if (sub.status === "PENDING" || sub.status === "EXECUTING" || sub.status === "RETRYING") {
        sub.status = "CANCELLED";
      }
    }
    task.executionHistory.push({
      step: task.executionHistory.length,
      phase: "CANCELLED",
      message: "Task cancelled by user/caller.",
      timestamp: now
    });
    task.checkpoints.push({
      id: `cp_${Date.now()}`,
      status: "CANCELLED",
      summary: "Task cancelled cleanly.",
      timestamp: now
    });
    this.store.saveTask(task);
    this.deps.onTaskEvent?.(task);
    return task;
  }

  /**
   * Executes a registered tool with permission checks, duplicate-action prevention,
   * and persistent tool-history logging.
   */
  async executeToolSafely(
    task: AutonomousTask,
    subtaskId: string,
    toolName: string,
    args: Record<string, unknown>,
    opts?: { allowDuplicate?: boolean }
  ): Promise<{ skippedDuplicate: boolean; result: unknown }> {
    const scope = TOOL_PERMISSION_SCOPE[toolName];
    if (scope && this.deps.systemOps) {
      const perm = this.deps.systemOps.checkPermission(scope);
      if (perm.mode === "deny") {
        throw new Error(`PERMISSION_DENIED: Tool "${toolName}" is denied by policy (${scope}).`);
      }
    }

    const actionHash = computeActionHash(toolName, args);
    const irreversible = this.recovery.isIrreversibleTool(toolName);
    if (!opts?.allowDuplicate) {
      const prev = this.store.hasSuccessfulAction(task.id, actionHash);
      if (prev) {
        return {
          skippedDuplicate: true,
          result: {
            skippedDuplicate: true,
            reason: `Identical ${toolName} action (${actionHash}) already succeeded at ${prev.timestamp}.`,
            previousSummary: prev.outputSummary
          }
        };
      }
    }

    const result = await this.deps.toolRegistry.execute(toolName, args);
    const serialized = typeof result === "string" ? result : JSON.stringify(result ?? {});
    const obj = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : null;
    const ok = !(Boolean(obj?.error) || obj?.ok === false || (typeof obj?.exitCode === "number" && obj.exitCode !== 0));

    this.store.recordToolExecution(task, {
      id: `texec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      taskId: task.id,
      subtaskId,
      toolName,
      argsJson: JSON.stringify(args),
      actionHash,
      ok,
      outputSummary: serialized.slice(0, 400),
      irreversible,
      timestamp: new Date().toISOString()
    });

    if (!ok) {
      throw new Error(String(obj?.error || obj?.stderr || `Tool ${toolName} returned failure`));
    }

    return { skippedDuplicate: false, result };
  }

  async verifySubtask(
    subtask: SubtaskRecord,
    outcome: SubtaskExecutionOutcome
  ): Promise<VerificationRecord> {
    if (outcome.verification) {
      return outcome.verification;
    }
    const spec = subtask.expectedVerification;
    if (!spec) {
      return this.verifier.verifyToolOutput(
        subtask.id,
        outcome.toolName ?? "subtask",
        outcome.output
      );
    }

    switch (spec.method) {
      case "file_exists":
        return this.verifier.verifyFileExists(subtask.id, spec.target ?? "", spec.expected);
      case "http_check":
        return this.verifier.verifyHttpEndpoint(subtask.id, spec.target ?? "", 200, spec.expected);
      case "browser_inspect":
        if (!this.deps.browserService) {
          return this.verifier.verifyToolOutput(subtask.id, "browser", outcome.output, spec.expected);
        }
        return this.verifier.verifyBrowserState(subtask.id, this.deps.browserService, spec.expected ?? "");
      default:
        return this.verifier.verifyToolOutput(
          subtask.id,
          outcome.toolName ?? "subtask",
          outcome.output,
          spec.expected
        );
    }
  }

  private getNextReadySubtask(task: AutonomousTask): SubtaskRecord | undefined {
    const completedIds = new Set(
      task.subtasks.filter((s) => s.status === "COMPLETED").map((s) => s.id)
    );
    return task.subtasks.find(
      (s) =>
        (s.status === "PENDING" || s.status === "RETRYING") &&
        s.dependsOn.every((dep) => completedIds.has(dep))
    );
  }

  async runTask(
    taskId: string,
    executor: SubtaskExecutor,
    opts?: { replanner?: (task: AutonomousTask, failedSubtask: SubtaskRecord) => Promise<SubtaskRecord[] | null> }
  ): Promise<AutonomousTask> {
    let task = this.store.getTask(taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }

    if (task.status === "CANCELLED" || this.cancelledTasks.has(taskId)) {
      return this.cancelTask(taskId) ?? task;
    }

    task.status = "EXECUTING";
    this.store.saveTask(task);

    let loopCount = 0;
    while (loopCount < this.maxLoopIterations) {
      loopCount++;
      if (this.cancelledTasks.has(taskId)) {
        return this.cancelTask(taskId) ?? task;
      }

      const fresh = this.store.getTask(taskId);
      if (fresh) task = fresh;
      if (task.status === "CANCELLED") return task;

      const allCompleted = task.subtasks.length > 0 && task.subtasks.every((s) => s.status === "COMPLETED");
      if (allCompleted) {
        task.status = "COMPLETED";
        task.finalReport = task.subtasks
          .map((s) => `- [${s.status}] ${s.title}: ${s.verification?.actualResult ?? "verified"}`)
          .join("\n");
        task.checkpoints.push({
          id: `cp_${Date.now()}`,
          status: "COMPLETED",
          summary: "All subtasks completed and verified.",
          timestamp: new Date().toISOString()
        });
        this.store.saveTask(task);
        this.deps.onTaskEvent?.(task);
        return task;
      }

      const nextSub = this.getNextReadySubtask(task);
      if (!nextSub) {
        const hasBlocked = task.subtasks.some((s) => s.status === "BLOCKED");
        task.status = hasBlocked ? "BLOCKED" : "FAILED";
        task.error = hasBlocked
          ? "Task blocked by permission or unrecoverable dependency."
          : "No runnable subtasks remaining (dependency deadlock or failure).";
        this.store.saveTask(task);
        this.deps.onTaskEvent?.(task);
        return task;
      }

      nextSub.status = "EXECUTING";
      nextSub.attempts += 1;
      task.executionHistory.push({
        step: task.executionHistory.length,
        subtaskId: nextSub.id,
        phase: "EXECUTING",
        message: `Executing "${nextSub.title}" (attempt ${nextSub.attempts}/${nextSub.maxAttempts})`,
        timestamp: new Date().toISOString()
      });
      this.store.saveTask(task);
      this.deps.onTaskEvent?.(task);

      try {
        const outcome = await executor(nextSub, task, this);
        if (this.cancelledTasks.has(taskId)) {
          return this.cancelTask(taskId) ?? task;
        }

        nextSub.status = "VERIFYING";
        task.status = "VERIFYING";
        this.store.saveTask(task);

        const verification = await this.verifySubtask(nextSub, outcome);
        nextSub.verification = verification;
        nextSub.result = outcome.output;

        if (!verification.verified) {
          throw new Error(
            `VERIFICATION_FAILED: ${verification.actualResult} (expected: ${verification.expectedResult})`
          );
        }

        nextSub.status = "COMPLETED";
        nextSub.error = undefined;
        task.status = "EXECUTING";
        task.checkpoints.push({
          id: `cp_${Date.now()}`,
          subtaskId: nextSub.id,
          status: "COMPLETED",
          summary: `Verified "${nextSub.title}": ${verification.actualResult}`,
          timestamp: new Date().toISOString()
        });
        task.executionHistory.push({
          step: task.executionHistory.length,
          subtaskId: nextSub.id,
          phase: "COMPLETED",
          message: `Completed & verified "${nextSub.title}" via ${verification.method}`,
          timestamp: new Date().toISOString()
        });
        this.store.saveTask(task);
        this.deps.onTaskEvent?.(task);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        nextSub.error = errMsg;
        const decision = this.recovery.decideRecovery({
          taskId: task.id,
          subtaskId: nextSub.id,
          errorMessage: errMsg,
          attempt: nextSub.attempts,
          maxAttempts: nextSub.maxAttempts,
          baseBackoffMs: 50
        });
        this.store.recordRecovery(task, decision);

        if (decision.action === "block") {
          nextSub.status = "BLOCKED";
          task.status = "BLOCKED";
          task.error = errMsg;
          this.store.saveTask(task);
          this.deps.onTaskEvent?.(task);
          return task;
        }

        if (decision.action === "retry_backoff" || decision.action === "alternative_tool") {
          nextSub.status = "RETRYING";
          task.status = "RETRYING";
          this.store.saveTask(task);
          if (decision.backoffMs > 0) {
            await new Promise((r) => setTimeout(r, decision.backoffMs));
          }
          continue;
        }

        if (decision.action === "replan") {
          if (opts?.replanner) {
            const replacement = await opts.replanner(task, nextSub);
            if (replacement && replacement.length > 0) {
              const idx = task.subtasks.findIndex((s) => s.id === nextSub.id);
              if (idx >= 0) {
                task.subtasks.splice(idx, 1, ...replacement);
              }
              task.status = "EXECUTING";
              this.store.saveTask(task);
              continue;
            }
          }
          nextSub.status = "RETRYING";
          task.status = "RETRYING";
          this.store.saveTask(task);
          continue;
        }

        nextSub.status = "FAILED";
        task.status = "FAILED";
        task.error = errMsg;
        task.executionHistory.push({
          step: task.executionHistory.length,
          subtaskId: nextSub.id,
          phase: "FAILED",
          message: `Subtask "${nextSub.title}" failed: ${errMsg}`,
          timestamp: new Date().toISOString()
        });
        this.store.saveTask(task);
        this.deps.onTaskEvent?.(task);
        return task;
      }
    }

    task.status = "FAILED";
    task.error = `Infinite loop guard triggered after ${this.maxLoopIterations} iterations.`;
    this.store.saveTask(task);
    return task;
  }

  async delegateToRole(
    role: AgentRole,
    taskPrompt: string,
    config: AIConfig
  ): Promise<{ role: AgentRole; output: string }> {
    if (!this.deps.provider) {
      throw new Error("LLMProvider not configured for subagent delegation.");
    }
    const { fullText } = await this.deps.provider.streamChat({
      config: { ...config, temperature: 0.3, maxTokens: 700 },
      messages: [
        { id: "sys", role: "system", content: ROLE_INSTRUCTIONS[role], timestamp: 0 },
        { id: "usr", role: "user", content: taskPrompt, timestamp: Date.now() }
      ],
      onChunk: () => {}
    });
    return { role, output: fullText.trim() };
  }

  dispose(): void {
    this.store.close();
  }
}
