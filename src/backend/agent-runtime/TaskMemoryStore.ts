import crypto from "crypto";
import fs from "fs";
import { createRequire } from "module";
import path from "path";
import type {
  AutonomousTask,
  ErrorCategory,
  KnownErrorEntry,
  RecoveryDecision,
  TaskStatus,
  ToolExecutionRecord
} from "./types.js";

const RESUMABLE_STATUSES = new Set<TaskStatus>([
  "PENDING",
  "PLANNING",
  "EXECUTING",
  "VERIFYING",
  "RETRYING"
]);

interface SqliteDbLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    run: (...params: unknown[]) => unknown;
    get: (...params: unknown[]) => Record<string, unknown> | undefined;
    all: (...params: unknown[]) => Array<Record<string, unknown>>;
  };
  close?: () => void;
}

interface StoreSnapshot {
  tasks: Record<string, AutonomousTask>;
  knownErrors: KnownErrorEntry[];
}

export function computeActionHash(toolName: string, args: Record<string, unknown>): string {
  const normalized = JSON.stringify(
    Object.keys(args)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = args[k];
        return acc;
      }, {})
  );
  return crypto.createHash("sha256").update(`${toolName}:${normalized}`).digest("hex").slice(0, 24);
}

/**
 * Persistent storage for autonomous tasks, checkpoints, tool execution history,
 * known errors, and recovery decisions. Uses Node's built-in SQLite when available
 * with an atomic JSON file fallback for full Electron/Node compatibility.
 */
export class TaskMemoryStore {
  private readonly jsonPath: string;
  private readonly sqlitePath: string;
  private db: SqliteDbLike | null = null;
  private snapshot: StoreSnapshot = { tasks: {}, knownErrors: [] };

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.jsonPath = path.join(userDataDir, "autonomous-tasks.json");
    this.sqlitePath = path.join(userDataDir, "autonomous-tasks.sqlite");
    this.initStorage();
  }

  private initStorage(): void {
    try {
      const req = createRequire(import.meta.url);
      const sqliteMod = req("node:sqlite") as { DatabaseSync?: new (p: string) => SqliteDbLike };
      if (sqliteMod?.DatabaseSync) {
        const db = new sqliteMod.DatabaseSync(this.sqlitePath);
        db.exec(`
          CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            payload TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS tool_history (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            action_hash TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            ok INTEGER NOT NULL,
            timestamp TEXT NOT NULL,
            payload TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS known_errors (
            pattern TEXT PRIMARY KEY,
            error_category TEXT NOT NULL,
            resolution TEXT NOT NULL,
            occurrences INTEGER NOT NULL,
            last_seen_at TEXT NOT NULL
          );
        `);
        this.db = db;
        return;
      }
    } catch {
      // Fallback to atomic JSON store when node:sqlite is unavailable
    }

    if (fs.existsSync(this.jsonPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.jsonPath, "utf-8")) as Partial<StoreSnapshot>;
        this.snapshot = {
          tasks: raw.tasks ?? {},
          knownErrors: Array.isArray(raw.knownErrors) ? raw.knownErrors : []
        };
      } catch {
        this.snapshot = { tasks: {}, knownErrors: [] };
      }
    }
  }

  private flushJson(): void {
    const tmp = `${this.jsonPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.snapshot, null, 2), "utf-8");
    fs.renameSync(tmp, this.jsonPath);
  }

  saveTask(task: AutonomousTask): void {
    task.updatedAt = new Date().toISOString();
    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO tasks (id, status, updated_at, payload)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at, payload=excluded.payload`
        )
        .run(task.id, task.status, task.updatedAt, JSON.stringify(task));
      return;
    }
    this.snapshot.tasks[task.id] = structuredClone(task);
    this.flushJson();
  }

  getTask(taskId: string): AutonomousTask | null {
    if (this.db) {
      const row = this.db.prepare("SELECT payload FROM tasks WHERE id = ?").get(taskId);
      if (!row?.payload) return null;
      return JSON.parse(String(row.payload)) as AutonomousTask;
    }
    const found = this.snapshot.tasks[taskId];
    return found ? structuredClone(found) : null;
  }

  listTasks(statusFilter?: TaskStatus): AutonomousTask[] {
    if (this.db) {
      const rows = statusFilter
        ? this.db
            .prepare("SELECT payload FROM tasks WHERE status = ? ORDER BY updated_at DESC")
            .all(statusFilter)
        : this.db.prepare("SELECT payload FROM tasks ORDER BY updated_at DESC").all();
      return rows.map((r) => JSON.parse(String(r.payload)) as AutonomousTask);
    }
    const all = Object.values(this.snapshot.tasks)
      .filter((t) => !statusFilter || t.status === statusFilter)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return structuredClone(all);
  }

  getResumableTasks(): AutonomousTask[] {
    return this.listTasks().filter((t) => RESUMABLE_STATUSES.has(t.status));
  }

  recordToolExecution(task: AutonomousTask, record: ToolExecutionRecord): void {
    task.toolCallsLog.push(record);
    if (this.db) {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO tool_history (id, task_id, action_hash, tool_name, ok, timestamp, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          record.taskId,
          record.actionHash,
          record.toolName,
          record.ok ? 1 : 0,
          record.timestamp,
          JSON.stringify(record)
        );
    }
    this.saveTask(task);
  }

  hasSuccessfulAction(taskId: string, actionHash: string): ToolExecutionRecord | null {
    const task = this.getTask(taskId);
    if (!task) return null;
    const match = task.toolCallsLog.find((t) => t.actionHash === actionHash && t.ok);
    return match ?? null;
  }

  recordRecovery(task: AutonomousTask, decision: RecoveryDecision): void {
    task.recoveryDecisions.push(decision);
    const patternKey = `${decision.errorCategory}:${decision.errorMessage.slice(0, 80)}`;
    if (this.db) {
      const existing = this.db
        .prepare("SELECT occurrences FROM known_errors WHERE pattern = ?")
        .get(patternKey);
      const count = Number(existing?.occurrences ?? 0) + 1;
      this.db
        .prepare(
          `INSERT INTO known_errors (pattern, error_category, resolution, occurrences, last_seen_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(pattern) DO UPDATE SET resolution=excluded.resolution, occurrences=excluded.occurrences, last_seen_at=excluded.last_seen_at`
        )
        .run(patternKey, decision.errorCategory, decision.reason, count, decision.timestamp);
    } else {
      const existing = this.snapshot.knownErrors.find((e) => e.pattern === patternKey);
      if (existing) {
        existing.occurrences += 1;
        existing.resolution = decision.reason;
        existing.lastSeenAt = decision.timestamp;
      } else {
        this.snapshot.knownErrors.push({
          errorCategory: decision.errorCategory,
          pattern: patternKey,
          resolution: decision.reason,
          occurrences: 1,
          lastSeenAt: decision.timestamp
        });
      }
    }
    this.saveTask(task);
  }

  getKnownErrors(category?: ErrorCategory): KnownErrorEntry[] {
    if (this.db) {
      const rows = category
        ? this.db
            .prepare("SELECT * FROM known_errors WHERE error_category = ? ORDER BY last_seen_at DESC")
            .all(category)
        : this.db.prepare("SELECT * FROM known_errors ORDER BY last_seen_at DESC").all();
      return rows.map((r) => ({
        errorCategory: r.error_category as ErrorCategory,
        pattern: String(r.pattern),
        resolution: String(r.resolution),
        occurrences: Number(r.occurrences),
        lastSeenAt: String(r.last_seen_at)
      }));
    }
    return this.snapshot.knownErrors.filter((e) => !category || e.errorCategory === category);
  }

  close(): void {
    this.db?.close?.();
    this.db = null;
  }
}
