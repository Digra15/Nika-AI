# NIKA Autonomous Agent Architecture

NIKA combines its existing VTuber persona, 2D/3D avatar, voice sidecar, and 9Router integration with a persistent **Autonomous Agent Runtime** (`src/backend/agent-runtime/`).

## Core Components
- **`AutonomousRuntime`** (`src/backend/agent-runtime/AutonomousRuntime.ts`): Persistent execution loop (`PLANNING -> EXECUTING -> VERIFYING -> RETRYING -> COMPLETED/BLOCKED/FAILED/CANCELLED`) with subtask dependency resolution, permission gating, duplicate-action hashing, checkpoints, cancellation, and multi-agent role delegation (`research`, `coding`, `browser`, `computer_use`, `verification`).
- **`TaskMemoryStore`** (`src/backend/agent-runtime/TaskMemoryStore.ts`): Persistent task, checkpoint, tool execution history, and known-error/recovery storage in Electron `userData` (`autonomous-tasks.sqlite` via `node:sqlite` when available, with atomic `autonomous-tasks.json` fallback).
- **`VerificationEngine`** (`src/backend/agent-runtime/VerificationEngine.ts`): Evidence-based verification (`file_exists`, `http_check`, `browser_inspect`, `tool_output`) that never trusts LLM self-reports without concrete evidence.
- **`ErrorRecoveryEngine`** (`src/backend/agent-runtime/ErrorRecoveryEngine.ts`): Error classification (`TRANSIENT_NETWORK`, `RATE_LIMIT`, `TOOL_TIMEOUT`, `FOCUS_MISMATCH`, `PERMISSION_DENIED`, `NOT_FOUND`, `INVALID_ARGS`, `PERMANENT`), exponential backoff retries, alternative tool fallback, replanning, and irreversible-action protection.
- **`registerAutonomousTools`** (`src/backend/agent-runtime/registerAutonomousTools.ts`): Exposes `agent_task_create`, `agent_task_status`, `agent_task_cancel`, `agent_verify`, and `agent_delegate`.
- **`ScreenControlBridge` & `screen-control`** (`src/backend/agent-skills/ScreenControlBridge.ts`, `screen-control/server.py`): Local Windows computer-use server (`http://127.0.0.1:8745`) with `.token` auth and `expect_hwnd` focus guard.
- **`DesktopControlService`** (`src/backend/agent-skills/DesktopControlService.ts`): DPI-aware smooth human-like cursor movement, scroll, drag, hotkey combos, per-keystroke typing, and Windows UI Automation (`list_ui_elements`, `click_element`).
- **`NineRouterClient`** (`src/backend/ai/router/NineRouterClient.ts`): Expanded to `16` tool steps with `sanitizeHistory()` for `call_id` integrity and duplicate-tool-call loop guarding.

## Environment Variables
- `NIKA_NINEROUTER_URL`: 9Router / OpenAI-compatible base URL (default `http://127.0.0.1:20128/v1`)
- `NIKA_NINEROUTER_KEY`: API key for 9Router
- `NIKA_MODEL`: Active model ID (`auto` resolves dynamically)
- `AGENT_BROWSER_EXECUTABLE_PATH`: Optional custom Chrome/Edge path for `agent-browser`
- `NIKA_ALWAYS_ON_TOP`, `NIKA_LANGUAGE`, `NIKA_VAD_*`, `NIKA_TTS_*`: Existing UI & voice configuration

## Installation & Startup Commands
```bash
npm install
npm run typecheck
npm run build
npm test
npm run dev
```

Python dependencies for `screen-control`:
```bash
./voice-engine/.venv/Scripts/pip.exe install -r screen-control/requirements.txt
```

## MCP Configuration (`screen-control`)
Start the local REST server first (`screen-control/start-server.bat` or `python screen-control/server.py`, auto-managed by `ScreenControlBridge`), then connect MCP clients via:
```json
{
  "mcpServers": {
    "screen-control": {
      "command": "D:\\Project\\Nika-AI\\voice-engine\\.venv\\Scripts\\python.exe",
      "args": ["D:\\Project\\Nika-AI\\screen-control\\mcp_server.py"]
    }
  }
}
```

## Remaining Limitations
1. **Cross-Restart Active Coroutine Resume**: `TaskMemoryStore` persists all pending/executing subtasks and checkpoints across restarts so `agent_task_status` / `AutonomousRuntime.runTask` can resume from the last incomplete subtask, but long-running external child processes (e.g. a dev server spawned before a crash) are not automatically re-attached.
2. **Optional OCR (`rapidocr-onnxruntime`)**: Not pre-installed in `voice-engine/.venv` to avoid a ~200MB download; `vision_frame` + NIKA's multimodal vision model handle screen reading by default.
3. **Subagent Context**: `agent_delegate` runs focused single-turn specialist calls rather than spawning independent OS processes.
