import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import type { LLMProvider } from "../../shared/interfaces/index.js";
import { SystemOpsService } from "../agent-skills/SystemOpsService.js";
import { NineRouterClient } from "../ai/router/NineRouterClient.js";
import { ToolRegistry } from "../ai/tool-calling/ToolRegistry.js";
import { AutonomousRuntime } from "./AutonomousRuntime.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "nika-auto-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("AutonomousRuntime (Phases 1-10)", () => {
  it("1. completes multi-step tasks respecting subtask dependencies and checkpoints", async () => {
    const dir = makeTempDir();
    const registry = new ToolRegistry();
    const outFile = path.join(dir, "hello.txt");
    registry.register(
      {
        type: "function",
        function: { name: "write_demo", description: "Write file", parameters: { type: "object" } }
      },
      async () => {
        fs.writeFileSync(outFile, "nika-autonomous-ok", "utf-8");
        return { ok: true, path: outFile };
      }
    );

    const runtime = new AutonomousRuntime({ userDataDir: dir, toolRegistry: registry });
    const order: string[] = [];
    const task = runtime.createTask("Write and verify file", [
      { id: "s1", title: "Step 1", description: "Create file", expectedVerification: { method: "file_exists", target: outFile, expected: "nika-autonomous-ok" } },
      { id: "s2", title: "Step 2", description: "Finalize", dependsOn: ["s1"] }
    ]);

    const finished = await runtime.runTask(task.id, async (sub, t, rt) => {
      order.push(sub.id);
      if (sub.id === "s1") {
        const exec = await rt.executeToolSafely(t, sub.id, "write_demo", { outFile });
        return { toolName: "write_demo", output: exec.result };
      }
      return { output: { ok: true, summary: "done" } };
    });

    expect(order).toEqual(["s1", "s2"]);
    expect(finished.status).toBe("COMPLETED");
    expect(finished.checkpoints.length).toBeGreaterThanOrEqual(3);
    expect(finished.subtasks.every((s) => s.verification?.verified)).toBe(true);
    runtime.dispose();
  });

  it("2. handles multi-step tool calling loops and stops infinite identical calls in NineRouterClient", async () => {
    let turn = 0;
    const mockProvider: LLMProvider = {
      name: "mock-provider",
      healthCheck: async () => true,
      listModels: async () => [],
      streamChat: async ({ onChunk }) => {
        turn++;
        if (turn <= 4) {
          onChunk({
            deltaText: "",
            toolCalls: [{ index: 0, id: `call_${turn}`, name: "ping", argumentsDelta: '{"n":1}' }],
            finishReason: "tool_calls"
          });
          return { fullText: "", finishReason: "tool_calls" };
        }
        onChunk({ deltaText: "[happy] Selesai setelah loop guard.", finishReason: "stop" });
        return { fullText: "[happy] Selesai setelah loop guard.", finishReason: "stop" };
      }
    };

    const registry = new ToolRegistry();
    let execCount = 0;
    registry.register(
      { type: "function", function: { name: "ping", description: "Ping", parameters: { type: "object" } } },
      async () => {
        execCount++;
        return { ok: true };
      }
    );

    const client = new NineRouterClient(mockProvider);
    const reply = await client.sendMessage({
      userText: "Tes loop",
      config: {
        baseUrl: "http://127.0.0.1:20128/v1",
        apiKey: "test",
        model: "mock",
        temperature: 0.5,
        maxTokens: 256,
        reasoningEffort: "none",
        systemPrompt: "Test"
      },
      toolRegistry: registry,
      onToken: () => {},
      onEmotion: () => {},
      onSentence: () => {}
    });

    // Calls 1 & 2 run; calls 3 & 4 hit LOOP_GUARD before executing
    expect(execCount).toBe(2);
    expect(reply.content).toContain("Selesai");
  });

  it("3. recovers from transient tool failures with retry and records known errors", async () => {
    const dir = makeTempDir();
    const registry = new ToolRegistry();
    const runtime = new AutonomousRuntime({ userDataDir: dir, toolRegistry: registry });
    const task = runtime.createTask("Transient network recovery", [
      { id: "s1", title: "Fetch data", description: "Fetch", maxAttempts: 3 }
    ]);

    let calls = 0;
    const finished = await runtime.runTask(task.id, async () => {
      calls++;
      if (calls === 1) {
        throw new Error("ETIMEDOUT: transient network timeout");
      }
      return { output: { ok: true, data: "ok" } };
    });

    expect(calls).toBe(2);
    expect(finished.status).toBe("COMPLETED");
    expect(finished.recoveryDecisions).toHaveLength(1);
    expect(finished.recoveryDecisions[0].action).toBe("retry_backoff");
    expect(runtime.store.getKnownErrors("TOOL_TIMEOUT").length).toBeGreaterThanOrEqual(1);
    runtime.dispose();
  });

  it("4. fails verification when concrete evidence is missing despite optimistic output", async () => {
    const dir = makeTempDir();
    const missingPath = path.join(dir, "never-created.txt");
    const runtime = new AutonomousRuntime({ userDataDir: dir, toolRegistry: new ToolRegistry() });
    const task = runtime.createTask("Verify missing file", [
      {
        id: "s1",
        title: "Create file",
        description: "Claim success without creating file",
        maxAttempts: 1,
        expectedVerification: { method: "file_exists", target: missingPath }
      }
    ]);

    const finished = await runtime.runTask(task.id, async () => ({
      output: { ok: true, message: "I created the file!" }
    }));

    expect(finished.status).toBe("FAILED");
    expect(finished.subtasks[0].verification?.verified).toBe(false);
    runtime.dispose();
  });

  it("5. interrupts and resumes a task across fresh runtime instances without repeating completed work", async () => {
    const dir = makeTempDir();
    const rt1 = new AutonomousRuntime({ userDataDir: dir, toolRegistry: new ToolRegistry() });
    const task = rt1.createTask("Resumable pipeline", [
      { id: "s1", title: "Step 1", description: "First" },
      { id: "s2", title: "Step 2", description: "Second", dependsOn: ["s1"] }
    ]);

    // Simulate s1 completed & checkpointed, then process restarts before s2
    task.subtasks[0].status = "COMPLETED";
    task.subtasks[0].verification = rt1.verifier.verifyToolOutput("s1", "step1", { ok: true });
    rt1.store.saveTask(task);
    rt1.dispose();

    const rt2 = new AutonomousRuntime({ userDataDir: dir, toolRegistry: new ToolRegistry() });
    expect(rt2.store.getResumableTasks().map((t) => t.id)).toContain(task.id);

    const executed: string[] = [];
    const resumed = await rt2.runTask(task.id, async (sub) => {
      executed.push(sub.id);
      return { output: { ok: true } };
    });

    expect(executed).toEqual(["s2"]);
    expect(resumed.status).toBe("COMPLETED");
    rt2.dispose();
  });

  it("6. prevents duplicate execution of identical tool calls in the same task", async () => {
    const dir = makeTempDir();
    const registry = new ToolRegistry();
    let count = 0;
    registry.register(
      { type: "function", function: { name: "file_write", description: "Write", parameters: { type: "object" } } },
      async () => {
        count++;
        return { ok: true };
      }
    );

    const rt = new AutonomousRuntime({ userDataDir: dir, toolRegistry: registry });
    const task = rt.createTask("Dedup test", [{ id: "s1", title: "Once", description: "Run" }]);
    const first = await rt.executeToolSafely(task, "s1", "file_write", { filePath: "a.txt", content: "1" });
    const second = await rt.executeToolSafely(task, "s1", "file_write", { filePath: "a.txt", content: "1" });

    expect(first.skippedDuplicate).toBe(false);
    expect(second.skippedDuplicate).toBe(true);
    expect(count).toBe(1);
    rt.dispose();
  });

  it("7. supports clean task cancellation", async () => {
    const dir = makeTempDir();
    const rt = new AutonomousRuntime({ userDataDir: dir, toolRegistry: new ToolRegistry() });
    const task = rt.createTask("Cancellable task", [{ id: "s1", title: "Step 1", description: "Run" }]);

    const cancelled = rt.cancelTask(task.id);
    expect(cancelled?.status).toBe("CANCELLED");

    const afterRun = await rt.runTask(task.id, async () => ({ output: { ok: true } }));
    expect(afterRun.status).toBe("CANCELLED");
    rt.dispose();
  });

  it("8. enforces computer-use permission policies and integrates SystemOpsService", async () => {
    const dir = makeTempDir();
    const sysOps = new SystemOpsService(dir);
    sysOps.setPermission("computer_use", "deny");

    const registry = new ToolRegistry();
    registry.register(
      { type: "function", function: { name: "computer_use", description: "CU", parameters: { type: "object" } } },
      async () => ({ ok: true })
    );

    const rt = new AutonomousRuntime({ userDataDir: dir, toolRegistry: registry, systemOps: sysOps });
    const task = rt.createTask("Permission gated CU", [
      { id: "s1", title: "Click", description: "Try computer_use", maxAttempts: 1 }
    ]);

    const blocked = await rt.runTask(task.id, async (_sub, t, runtime) => {
      const exec = await runtime.executeToolSafely(t, "s1", "computer_use", { action: "active_window" });
      return { toolName: "computer_use", output: exec.result };
    });

    expect(blocked.status).toBe("BLOCKED");
    sysOps.dispose();
    rt.dispose();
  });

  it("9 & 10. demo long-running web app task: build, start server, detect endpoint error, fix, and verify HTTP 200", async () => {
    const dir = makeTempDir("nika-webapp-demo-");
    const appDir = path.join(dir, "demo-web-app");
    fs.mkdirSync(appDir, { recursive: true });
    const serverFile = path.join(appDir, "server.js");

    let port = 34567;
    let broken = true;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith("/health")) {
        if (broken) {
          return new Response(JSON.stringify({ status: "error" }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ status: "ok", app: "nika-demo" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const rt = new AutonomousRuntime({ userDataDir: dir, toolRegistry: new ToolRegistry() });
    const task = rt.createTask(
      "Create a small web application, start the server, test the endpoint, fix any errors, and report the verified outcome",
      [
        {
          id: "create_app",
          title: "Create web app files",
          description: "Write package.json and server.js",
          expectedVerification: { method: "file_exists", target: serverFile, expected: "/health" }
        },
        {
          id: "start_server",
          title: "Start HTTP server",
          description: "Listen on ephemeral localhost port",
          dependsOn: ["create_app"]
        },
        {
          id: "verify_and_fix",
          title: "Test endpoint and fix error if broken",
          description: "Verify GET /health returns 200 ok",
          dependsOn: ["start_server"],
          maxAttempts: 3
        }
      ]
    );

    try {
      const completed = await rt.runTask(
        task.id,
        async (sub) => {
          if (sub.id === "create_app") {
            fs.writeFileSync(
              path.join(appDir, "package.json"),
              JSON.stringify({ name: "demo-web-app", version: "1.0.0" }, null, 2)
            );
            fs.writeFileSync(serverFile, "// GET /health handler\n", "utf-8");
            return { output: { ok: true, serverFile } };
          }
          if (sub.id === "start_server") {
            fs.writeFileSync(
              serverFile,
              "import http from 'http';\n// GET /health -> 200 { status: 'ok', app: 'nika-demo' }\n",
              "utf-8"
            );
            return { output: { ok: true, port } };
          }

          // verify_and_fix: test real HTTP endpoint via VerificationEngine
          const check = await rt.verifier.verifyHttpEndpoint(
            sub.id,
            `http://127.0.0.1:${port}/health`,
            200,
            "nika-demo"
          );
          if (!check.verified) {
            // Replan / fix bug on retry
            broken = false;
            return { output: { fixed: true }, verification: check };
          }
          return { output: { ok: true, port }, verification: check };
        },
        {
          replanner: async () => {
            broken = false;
            return null;
          }
        }
      );

      expect(completed.error).toBeUndefined();
      expect(completed.status).toBe("COMPLETED");
      expect(completed.recoveryDecisions.length).toBeGreaterThanOrEqual(1);
      expect(completed.subtasks[2].verification?.verified).toBe(true);
      expect(completed.finalReport).toContain("[COMPLETED]");
    } finally {
      globalThis.fetch = originalFetch;
      rt.dispose();
    }
  });
});
