import type { ErrorCategory, RecoveryDecision } from "./types.js";

const ALTERNATIVE_TOOLS: Record<string, string[]> = {
  computer_use: ["screen_control", "playwright_automate"],
  screen_control: ["computer_use", "screen_understand"],
  web_browse: ["web_research", "playwright_automate"],
  web_search: ["web_research", "web_news"],
  playwright_automate: ["web_browse", "computer_use"],
  file_read: ["document_read"]
};

const IRREVERSIBLE_TOOLS = new Set(["file_delete", "file_write", "terminal_run"]);

export class ErrorRecoveryEngine {
  classifyError(message: string): ErrorCategory {
    const lower = message.toLowerCase();
    if (/429|rate.?limit|too many requests|quota/.test(lower)) return "RATE_LIMIT";
    if (/409|focus_mismatch/.test(lower)) return "FOCUS_MISMATCH";
    if (/timeout|timed out|aborted|etimedout/.test(lower)) return "TOOL_TIMEOUT";
    if (/econnrefused|econnreset|network|fetch failed|enotfound|502|503|504/.test(lower)) {
      return "TRANSIENT_NETWORK";
    }
    if (/permission|denied|eacces|403|blocked/.test(lower)) return "PERMISSION_DENIED";
    if (/not found|enoent|no such file|404|not registered/.test(lower)) return "NOT_FOUND";
    if (/invalid|required|wajib|syntax|json/.test(lower)) return "INVALID_ARGS";
    return "PERMANENT";
  }

  isIrreversibleTool(toolName: string): boolean {
    return IRREVERSIBLE_TOOLS.has(toolName);
  }

  decideRecovery(params: {
    taskId: string;
    subtaskId: string;
    toolName?: string;
    errorMessage: string;
    attempt: number;
    maxAttempts: number;
    baseBackoffMs?: number;
  }): RecoveryDecision {
    const {
      taskId,
      subtaskId,
      toolName,
      errorMessage,
      attempt,
      maxAttempts,
      baseBackoffMs = 300
    } = params;
    const category = this.classifyError(errorMessage);
    const now = new Date().toISOString();
    const id = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    if (category === "PERMISSION_DENIED") {
      return {
        id,
        taskId,
        subtaskId,
        errorCategory: category,
        errorMessage,
        action: "block",
        reason: "Action blocked by permission policy or OS access control.",
        attempt,
        backoffMs: 0,
        timestamp: now
      };
    }

    const retryable =
      category === "TRANSIENT_NETWORK" ||
      category === "RATE_LIMIT" ||
      category === "TOOL_TIMEOUT" ||
      category === "FOCUS_MISMATCH";

    if (retryable && attempt < maxAttempts) {
      const backoffMs = Math.min(8000, baseBackoffMs * Math.pow(2, Math.max(0, attempt - 1)));
      return {
        id,
        taskId,
        subtaskId,
        errorCategory: category,
        errorMessage,
        action: "retry_backoff",
        reason: `Transient ${category}; retrying attempt ${attempt + 1}/${maxAttempts} after ${backoffMs}ms.`,
        attempt,
        backoffMs,
        timestamp: now
      };
    }

    const alternatives = toolName ? ALTERNATIVE_TOOLS[toolName] : undefined;
    if (alternatives && alternatives.length > 0 && attempt <= maxAttempts) {
      return {
        id,
        taskId,
        subtaskId,
        errorCategory: category,
        errorMessage,
        action: "alternative_tool",
        alternativeTool: alternatives[0],
        reason: `Switching from ${toolName} to alternative tool ${alternatives[0]}.`,
        attempt,
        backoffMs: 150,
        timestamp: now
      };
    }

    if (attempt < maxAttempts) {
      return {
        id,
        taskId,
        subtaskId,
        errorCategory: category,
        errorMessage,
        action: "replan",
        reason: `Replanning subtask after ${category}: ${errorMessage.slice(0, 120)}`,
        attempt,
        backoffMs: 100,
        timestamp: now
      };
    }

    return {
      id,
      taskId,
      subtaskId,
      errorCategory: category,
      errorMessage,
      action: "abort",
      reason: `Exceeded maxAttempts (${maxAttempts}) for ${category}.`,
      attempt,
      backoffMs: 0,
      timestamp: now
    };
  }
}
