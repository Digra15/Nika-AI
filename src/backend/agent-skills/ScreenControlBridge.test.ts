import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { ScreenControlBridge } from "./ScreenControlBridge.js";

const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nika-cufa-test-"));
  fs.mkdirSync(path.join(dir, "screen-control"), { recursive: true });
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

describe("ScreenControlBridge", () => {
  it("reads the dynamic .token file from screen-control directory", () => {
    const dir = makeTempProject();
    fs.writeFileSync(path.join(dir, "screen-control", ".token"), "secret-token-123\n", "utf-8");

    const bridge = new ScreenControlBridge({ projectRoot: dir });
    expect(bridge.readToken()).toBe("secret-token-123");
  });

  it("throws a clear error when .token does not exist", () => {
    const dir = makeTempProject();
    const bridge = new ScreenControlBridge({ projectRoot: dir });
    expect(() => bridge.readToken()).toThrow(/\.token/);
  });
});
