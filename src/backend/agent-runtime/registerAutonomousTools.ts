import type { AIConfig } from "../../shared/types/index.js";
import type { ToolRegistry } from "../ai/tool-calling/ToolRegistry.js";
import type { AgentBrowserService } from "../browser/AgentBrowserService.js";
import type { AutonomousRuntime } from "./AutonomousRuntime.js";
import type { AgentRole, VerificationMethod } from "./types.js";

export function registerAutonomousTools(params: {
  registry: ToolRegistry;
  runtime: AutonomousRuntime;
  browserService?: AgentBrowserService;
  getAIConfig: () => AIConfig;
}): void {
  const { registry, runtime, browserService, getAIConfig } = params;

  registry.register(
    {
      type: "function",
      function: {
        name: "agent_task_create",
        description:
          "Buat dan simpan task otonom persisten dengan daftar subtask dan verifikasi (persistent-task-memory).",
        parameters: {
          type: "object",
          properties: {
            objective: { type: "string", description: "Tujuan utama task." },
            subtasks: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  description: { type: "string" },
                  dependsOn: { type: "array", items: { type: "string" } }
                },
                required: ["title", "description"]
              }
            }
          },
          required: ["objective", "subtasks"]
        }
      }
    },
    async (args) => {
      const objective = String(args.objective ?? "");
      const subtasks = Array.isArray(args.subtasks)
        ? (args.subtasks as Array<{ title: string; description: string; dependsOn?: string[] }>)
        : [];
      return runtime.createTask(objective, subtasks);
    }
  );

  registry.register(
    {
      type: "function",
      function: {
        name: "agent_task_status",
        description:
          "Cek status task otonom (atau daftar semua task aktif/terhenti yang bisa di-resume).",
        parameters: {
          type: "object",
          properties: {
            taskId: { type: "string", description: "ID task (kosongkan untuk daftar semua task)." }
          }
        }
      }
    },
    async (args) => {
      if (args.taskId) {
        return runtime.store.getTask(String(args.taskId)) ?? { error: "Task tidak ditemukan." };
      }
      return {
        resumable: runtime.store.getResumableTasks().map((t) => ({
          id: t.id,
          objective: t.objective,
          status: t.status,
          updatedAt: t.updatedAt
        })),
        allTasks: runtime.store.listTasks().slice(0, 15).map((t) => ({
          id: t.id,
          objective: t.objective,
          status: t.status,
          subtasksCount: t.subtasks.length,
          updatedAt: t.updatedAt
        }))
      };
    }
  );

  registry.register(
    {
      type: "function",
      function: {
        name: "agent_task_cancel",
        description: "Batalkan task otonom yang sedang berjalan atau tertunda.",
        parameters: {
          type: "object",
          properties: {
            taskId: { type: "string" }
          },
          required: ["taskId"]
        }
      }
    },
    async (args) => {
      const cancelled = runtime.cancelTask(String(args.taskId ?? ""));
      return cancelled ?? { error: "Task tidak ditemukan." };
    }
  );

  registry.register(
    {
      type: "function",
      function: {
        name: "agent_verify",
        description:
          "Verifikasi nyata berbasis bukti (task-verification): cek file_exists, http_check, atau browser_inspect sebelum mengklaim tugas selesai.",
        parameters: {
          type: "object",
          properties: {
            method: {
              type: "string",
              enum: ["file_exists", "http_check", "browser_inspect"]
            },
            target: { type: "string", description: "Path file atau URL endpoint." },
            expected: { type: "string", description: "Teks/isi yang diharapkan ada." }
          },
          required: ["method", "target"]
        }
      }
    },
    async (args) => {
      const method = String(args.method) as VerificationMethod;
      const target = String(args.target ?? "");
      const expected = args.expected ? String(args.expected) : undefined;
      if (method === "file_exists") {
        return runtime.verifier.verifyFileExists("manual", target, expected);
      }
      if (method === "http_check") {
        return runtime.verifier.verifyHttpEndpoint("manual", target, 200, expected);
      }
      if (method === "browser_inspect" && browserService) {
        return runtime.verifier.verifyBrowserState("manual", browserService, expected ?? "");
      }
      return { error: `Verification method "${method}" tidak tersedia.` };
    }
  );

  registry.register(
    {
      type: "function",
      function: {
        name: "agent_delegate",
        description:
          "Delegasikan subtugas ke subagent spesialis (multi-agent-delegation): research, coding, browser, computer_use, atau verification.",
        parameters: {
          type: "object",
          properties: {
            role: {
              type: "string",
              enum: ["research", "coding", "browser", "computer_use", "verification"]
            },
            task: { type: "string", description: "Instruksi jelas untuk subagent." }
          },
          required: ["role", "task"]
        }
      }
    },
    async (args) => {
      const role = (args.role as AgentRole) || "research";
      return runtime.delegateToRole(role, String(args.task ?? ""), getAIConfig());
    }
  );
}
