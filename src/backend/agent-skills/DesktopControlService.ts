import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const BLOCKED_TERMINAL_PATTERNS = [
  /\bformat\s+[a-z]:/i,
  /\bshutdown\b/i,
  /\bdel\s+.*\/s\s+.*\/q\s+[a-z]:\\/i,
  /remove-item\s+.*-recurse.*-force\s+[a-z]:\\$/i,
  /\brd\s+\/s\s+\/q\s+[a-z]:\\/i
];

function isPathAllowed(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  const lower = resolved.toLowerCase();
  const forbiddenRoots = [
    "c:\\windows",
    "c:\\program files",
    "c:\\program files (x86)",
    "c:\\programdata"
  ];
  return !forbiddenRoots.some((root) => lower === root || lower.startsWith(`${root}\\`));
}

export class DesktopControlService {
  private readonly defaultWorkDir: string;

  constructor(projectRoot: string) {
    this.defaultWorkDir = projectRoot || os.homedir();
  }

  private async runPowerShell(script: string, timeoutMs = 15000): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }> {
    try {
      const { stdout, stderr } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          cwd: this.defaultWorkDir,
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024,
          windowsHide: true
        }
      );
      return {
        exitCode: 0,
        stdout: (stdout || "").trim().slice(0, 5000),
        stderr: (stderr || "").trim().slice(0, 2000)
      };
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      return {
        exitCode: typeof e.code === "number" ? e.code : 1,
        stdout: (e.stdout || "").trim().slice(0, 5000),
        stderr: (e.stderr || e.message || String(err)).trim().slice(0, 2000)
      };
    }
  }

  /** terminal-executor */
  async executeTerminal(command: string, cwd?: string): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }> {
    const clean = command.trim();
    if (!clean) {
      return { exitCode: 1, stdout: "", stderr: "Empty command" };
    }
    if (BLOCKED_TERMINAL_PATTERNS.some((pat) => pat.test(clean))) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: "Blocked potentially destructive system command"
      };
    }
    const workDir = cwd && isPathAllowed(cwd) && fs.existsSync(cwd) ? cwd : this.defaultWorkDir;
    try {
      const { stdout, stderr } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", clean],
        {
          cwd: workDir,
          timeout: 20000,
          maxBuffer: 1024 * 1024,
          windowsHide: true
        }
      );
      return {
        exitCode: 0,
        stdout: (stdout || "").trim().slice(0, 5000),
        stderr: (stderr || "").trim().slice(0, 2000)
      };
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      return {
        exitCode: typeof e.code === "number" ? e.code : 1,
        stdout: (e.stdout || "").trim().slice(0, 5000),
        stderr: (e.stderr || e.message || String(err)).trim().slice(0, 2000)
      };
    }
  }

  /** file-manager */
  listFiles(dirPath?: string): { path: string; entries: Array<{ name: string; type: "file" | "dir"; size: number }> } {
    const target = path.resolve(dirPath || this.defaultWorkDir);
    if (!isPathAllowed(target)) {
      throw new Error(`Access denied to system path: ${target}`);
    }
    const items = fs.readdirSync(target, { withFileTypes: true }).slice(0, 80);
    return {
      path: target,
      entries: items.map((d) => {
        let size = 0;
        if (d.isFile()) {
          try {
            size = fs.statSync(path.join(target, d.name)).size;
          } catch {
            size = 0;
          }
        }
        return {
          name: d.name,
          type: d.isDirectory() ? "dir" : "file",
          size
        };
      })
    };
  }

  readFileSafe(filePath: string): { path: string; content: string; truncated: boolean } {
    const target = path.resolve(filePath);
    if (!isPathAllowed(target)) {
      throw new Error(`Access denied to system path: ${target}`);
    }
    const raw = fs.readFileSync(target, "utf-8");
    const maxLen = 6000;
    return {
      path: target,
      content: raw.slice(0, maxLen),
      truncated: raw.length > maxLen
    };
  }

  writeFileSafe(filePath: string, content: string): { path: string; bytesWritten: number } {
    const target = path.resolve(filePath);
    if (!isPathAllowed(target)) {
      throw new Error(`Access denied to system path: ${target}`);
    }
    const dir = path.dirname(target);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(target, content, "utf-8");
    return { path: target, bytesWritten: Buffer.byteLength(content, "utf-8") };
  }

  deleteFileSafe(filePath: string): { deleted: boolean; path: string } {
    const target = path.resolve(filePath);
    if (!isPathAllowed(target)) {
      throw new Error(`Access denied to system path: ${target}`);
    }
    if (!fs.existsSync(target)) {
      return { deleted: false, path: target };
    }
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      fs.rmSync(target, { recursive: true, force: true });
    } else {
      fs.unlinkSync(target);
    }
    return { deleted: true, path: target };
  }

  /** computer-use */
  async computerAction(params: {
    action:
      | "open_app"
      | "open_url"
      | "click_button"
      | "mouse_click"
      | "mouse_move"
      | "type_text"
      | "key_press"
      | "active_window";
    target?: string;
    x?: number;
    y?: number;
    button?: "left" | "right" | "double";
    newTab?: boolean;
  }): Promise<Record<string, unknown>> {
    const { action, target = "", x = 0, y = 0, button = "left", newTab = false } = params;

    if (action === "open_app") {
      const safeTarget = target.replace(/'/g, "''").trim();
      if (!safeTarget) return { ok: false, error: "Target app required" };
      const res = await this.runPowerShell(`Start-Process '${safeTarget}'`);
      return { ok: res.exitCode === 0, action, target, error: res.stderr || undefined };
    }

    if (action === "open_url") {
      const cleanUrl = target.trim();
      if (!cleanUrl) return { ok: false, error: "Target URL required" };
      const normalized = /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `https://${cleanUrl}`;
      const safeUrl = normalized.replace(/'/g, "''");

      if (!newTab) {
        // Reuse an already-open browser window's current tab via Ctrl+L + paste + Enter
        const reuseScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$browser = Get-Process -Name chrome,msedge,brave,firefox,opera -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -ne '' } |
  Select-Object -First 1
if ($browser) {
  [WinFocus]::ShowWindow($browser.MainWindowHandle, 9) | Out-Null
  [WinFocus]::SetForegroundWindow($browser.MainWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 180
  [System.Windows.Forms.Clipboard]::SetText('${safeUrl}')
  [System.Windows.Forms.SendKeys]::SendWait('^l')
  Start-Sleep -Milliseconds 120
  [System.Windows.Forms.SendKeys]::SendWait('^v')
  Start-Sleep -Milliseconds 80
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Write-Output "REUSED:$($browser.ProcessName)"
} else {
  Start-Process '${safeUrl}'
  Write-Output "OPENED_NEW"
}
`;
        const res = await this.runPowerShell(reuseScript);
        return {
          ok: res.exitCode === 0,
          action,
          target: normalized,
          mode: res.stdout.trim() || "REUSED",
          error: res.stderr || undefined
        };
      }

      const res = await this.runPowerShell(`Start-Process '${safeUrl}'`);
      return { ok: res.exitCode === 0, action, target: normalized, mode: "NEW_TAB", error: res.stderr || undefined };
    }

    if (action === "click_button") {
      const query = (target || "Skip").trim();
      const safeQuery = query.replace(/'/g, "''");
      const uiaScript = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinClick {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void mouse_event(int dwFlags, int dx, int dy, int cButtons, int dwExtraInfo);
}
"@
$targetHwnd = [WinClick]::GetForegroundWindow()
$browser = Get-Process -Name chrome,msedge,brave,firefox,opera -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -ne '' } |
  Select-Object -First 1
if ($browser) {
  $targetHwnd = $browser.MainWindowHandle
  [WinClick]::SetForegroundWindow($targetHwnd) | Out-Null
  Start-Sleep -Milliseconds 120
}
$root = [System.Windows.Automation.AutomationElement]::FromHandle($targetHwnd)
$cond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Button
)
$buttons = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
$patterns = @('${safeQuery}', 'Skip Ad', 'Skip Ads', 'Skip', 'Lewati', 'Lewati iklan')
$found = $null
foreach ($p in $patterns) {
  foreach ($b in $buttons) {
    $name = $b.Current.Name
    if ($name -and $name.IndexOf($p, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $found = $b
      break
    }
  }
  if ($found) { break }
}
if (-not $found) {
  Write-Output "NOT_FOUND"
  exit 0
}
$rect = $found.Current.BoundingRectangle
if ($rect.Width -gt 0 -and $rect.Height -gt 0) {
  $cx = [int]($rect.Left + $rect.Width / 2)
  $cy = [int]($rect.Top + $rect.Height / 2)
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($cx, $cy)
  Start-Sleep -Milliseconds 60
  [WinClick]::mouse_event(0x0002, 0, 0, 0, 0)
  [WinClick]::mouse_event(0x0004, 0, 0, 0, 0)
  Write-Output "CLICKED:$($found.Current.Name)@$cx,$cy"
} else {
  $inv = $null
  if ($found.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
    $inv.Invoke()
    Write-Output "INVOKED:$($found.Current.Name)"
  } else {
    Write-Output "NO_BOUNDS:$($found.Current.Name)"
  }
}
`;
      const res = await this.runPowerShell(uiaScript, 15000);
      const out = res.stdout.trim();
      return {
        ok: out.startsWith("CLICKED:") || out.startsWith("INVOKED:"),
        action,
        target: query,
        result: out,
        error: res.stderr || undefined
      };
    }

    if (action === "active_window") {
      const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinInfo {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
$h = [WinInfo]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][WinInfo]::GetWindowText($h, $sb, $sb.Capacity)
$titles = Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 12 -ExpandProperty MainWindowTitle
@{ active = $sb.ToString(); windows = @($titles) } | ConvertTo-Json -Compress
`;
      const res = await this.runPowerShell(script);
      try {
        return JSON.parse(res.stdout) as Record<string, unknown>;
      } catch {
        return { active: res.stdout, error: res.stderr || undefined };
      }
    }

    if (action === "mouse_move" || action === "mouse_click") {
      const ix = Math.round(x);
      const iy = Math.round(y);
      const clickCode =
        action === "mouse_move"
          ? ""
          : button === "right"
            ? "[MouseOps]::mouse_event(0x0008,0,0,0,0); [MouseOps]::mouse_event(0x0010,0,0,0,0);"
            : button === "double"
              ? "[MouseOps]::mouse_event(0x0002,0,0,0,0); [MouseOps]::mouse_event(0x0004,0,0,0,0); Start-Sleep -Milliseconds 60; [MouseOps]::mouse_event(0x0002,0,0,0,0); [MouseOps]::mouse_event(0x0004,0,0,0,0);"
              : "[MouseOps]::mouse_event(0x0002,0,0,0,0); [MouseOps]::mouse_event(0x0004,0,0,0,0);";
      const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System.Runtime.InteropServices;
public class MouseOps {
  [DllImport("user32.dll")] public static extern void mouse_event(int dwFlags, int dx, int dy, int cButtons, int dwExtraInfo);
}
"@
[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${ix}, ${iy})
${clickCode}
`;
      const res = await this.runPowerShell(script);
      return { ok: res.exitCode === 0, action, x: ix, y: iy, button };
    }

    if (action === "type_text" || action === "key_press") {
      const escaped = target.replace(/'/g, "''");
      const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('${escaped}')
`;
      const res = await this.runPowerShell(script);
      return { ok: res.exitCode === 0, action, target };
    }

    return { ok: false, error: `Unknown computer action: ${action}` };
  }
}
