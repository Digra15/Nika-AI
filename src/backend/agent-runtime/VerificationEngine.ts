import fs from "fs";
import path from "path";
import type { AgentBrowserService } from "../browser/AgentBrowserService.js";
import type { VerificationMethod, VerificationRecord } from "./types.js";

export class VerificationEngine {
  private makeRecord(params: {
    subtaskId: string;
    method: VerificationMethod;
    expectedResult: string;
    actualResult: string;
    evidence: string;
    verified: boolean;
  }): VerificationRecord {
    return {
      id: `ver_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...params
    };
  }

  verifyFileExists(
    subtaskId: string,
    filePath: string,
    expectedContentSubstring?: string
  ): VerificationRecord {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return this.makeRecord({
        subtaskId,
        method: "file_exists",
        expectedResult: `File exists at ${resolved}`,
        actualResult: "File not found",
        evidence: `fs.existsSync("${resolved}") === false`,
        verified: false
      });
    }
    const stat = fs.statSync(resolved);
    if (expectedContentSubstring) {
      const content = fs.readFileSync(resolved, "utf-8");
      const matched = content.includes(expectedContentSubstring);
      return this.makeRecord({
        subtaskId,
        method: "file_exists",
        expectedResult: `File ${resolved} contains "${expectedContentSubstring}"`,
        actualResult: matched ? `Matched (${stat.size} bytes)` : `Missing substring (${stat.size} bytes)`,
        evidence: `size=${stat.size}B, snippet=${content.slice(0, 120)}`,
        verified: matched
      });
    }
    return this.makeRecord({
      subtaskId,
      method: "file_exists",
      expectedResult: `File exists at ${resolved}`,
      actualResult: `Exists (${stat.size} bytes)`,
      evidence: `path=${resolved}, size=${stat.size}`,
      verified: stat.isFile() ? stat.size >= 0 : true
    });
  }

  async verifyHttpEndpoint(
    subtaskId: string,
    url: string,
    expectedStatus = 200,
    expectedBodySubstring?: string
  ): Promise<VerificationRecord> {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      const text = await res.text();
      const statusOk = res.status === expectedStatus;
      const bodyOk = !expectedBodySubstring || text.includes(expectedBodySubstring);
      const verified = statusOk && bodyOk;
      return this.makeRecord({
        subtaskId,
        method: "http_check",
        expectedResult: `HTTP ${expectedStatus}${expectedBodySubstring ? ` containing "${expectedBodySubstring}"` : ""}`,
        actualResult: `HTTP ${res.status}`,
        evidence: text.slice(0, 240),
        verified
      });
    } catch (err) {
      return this.makeRecord({
        subtaskId,
        method: "http_check",
        expectedResult: `HTTP ${expectedStatus} at ${url}`,
        actualResult: "Request failed",
        evidence: err instanceof Error ? err.message : String(err),
        verified: false
      });
    }
  }

  verifyToolOutput(
    subtaskId: string,
    toolName: string,
    output: unknown,
    expectedPattern?: string
  ): VerificationRecord {
    const serialized = typeof output === "string" ? output : JSON.stringify(output ?? {});
    const obj = typeof output === "object" && output !== null ? (output as Record<string, unknown>) : null;
    const hasExplicitError = Boolean(obj?.error) || obj?.ok === false || obj?.deleted === false;
    const exitFailed = typeof obj?.exitCode === "number" && obj.exitCode !== 0;
    const patternOk =
      !expectedPattern || serialized.toLowerCase().includes(expectedPattern.toLowerCase());
    const verified = !hasExplicitError && !exitFailed && patternOk;

    return this.makeRecord({
      subtaskId,
      method: "tool_output",
      expectedResult: expectedPattern
        ? `Tool ${toolName} succeeds containing "${expectedPattern}"`
        : `Tool ${toolName} succeeds without error`,
      actualResult: verified ? "Tool succeeded" : "Tool returned failure or missing expected pattern",
      evidence: serialized.slice(0, 300),
      verified
    });
  }

  async verifyBrowserState(
    subtaskId: string,
    browserService: AgentBrowserService,
    expectedSubstring: string
  ): Promise<VerificationRecord> {
    try {
      const snap = await browserService.interact({ action: "scroll", target: "up", value: "0" });
      const combined = `${snap.url}\n${snap.text}`;
      const matched = combined.toLowerCase().includes(expectedSubstring.toLowerCase());
      return this.makeRecord({
        subtaskId,
        method: "browser_inspect",
        expectedResult: `Browser page contains "${expectedSubstring}"`,
        actualResult: `URL=${snap.url}`,
        evidence: snap.text.slice(0, 240),
        verified: matched
      });
    } catch (err) {
      return this.makeRecord({
        subtaskId,
        method: "browser_inspect",
        expectedResult: `Browser page contains "${expectedSubstring}"`,
        actualResult: "Browser inspection failed",
        evidence: err instanceof Error ? err.message : String(err),
        verified: false
      });
    }
  }
}
