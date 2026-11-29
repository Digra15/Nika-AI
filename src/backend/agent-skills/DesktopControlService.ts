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

/** Escapes a single literal character for Windows Forms SendKeys.SendWait */
export function escapeSendKeysChar(ch: string): string {
  if (ch === "\n" || ch === "\r") return "{ENTER}";
  if (ch === "\t") return "{TAB}";
  if ("+^%~(){}[]".includes(ch)) return `{${ch}}`;
  return ch;
}

/** Converts human-readable hotkey like "ctrl+shift+t" or "alt+tab" to Windows SendKeys format */
export function toSendKeysCombo(combo: string): string {
  const parts = combo
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return "";
  const keyMap: Record<string, string> = {
    enter: "{ENTER}",
    return: "{ENTER}",
    tab: "{TAB}",
    esc: "{ESC}",
    escape: "{ESC}",
    space: " ",
    backspace: "{BACKSPACE}",
    delete: "{DELETE}",
    del: "{DELETE}",
    home: "{HOME}",
    end: "{END}",
    pgup: "{PGUP}",
    pageup: "{PGUP}",
    pgdn: "{PGDN}",
    pagedown: "{PGDN}",
    up: "{UP}",
    down: "{DOWN}",
    left: "{LEFT}",
    right: "{RIGHT}",
    f4: "{F4}",
    f5: "{F5}",
    f11: "{F11}"
  };
  let mods = "";
  let mainKey = "";
  for (const p of parts) {
    if (p === "ctrl" || p === "control") mods += "^";
    else if (p === "alt") mods += "%";
    else if (p === "shift") mods += "+";
    else mainKey = keyMap[p] ?? (p.length === 1 ? p : `{${p.toUpperCase()}}`);
  }
  return `${mods}${mainKey}`;
}

const DPI_AND_CURSOR_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DpiMouseOps {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void mouse_event(int dwFlags, int dx, int dy, int cButtons, int dwExtraInfo);
}
"@
[void][DpiMouseOps]::SetProcessDPIAware()
function Move-HumanCursor([int]$tx, [int]$ty) {
  $pos = [System.Windows.Forms.Cursor]::Position
  $sx = $pos.X; $sy = $pos.Y
  $dx = $tx - $sx; $dy = $ty - $sy
  $dist = [Math]::Sqrt($dx * $dx + $dy * $dy)
  if ($dist -lt 2) {
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($tx, $ty)
    return
  }
  $steps = [Math]::Max(14, [Math]::Min(32, [int]($dist / 28)))
  $arc = [Math]::Min(18.0, $dist * 0.06)
  $nx = -$dy / $dist; $ny = $dx / $dist
  for ($i = 1; $i -le $steps; $i++) {
    $t = $i / [double]$steps
    $ease = $t * $t * (3.0 - 2.0 * $t)
    $curve = [Math]::Sin($t * [Math]::PI) * $arc
    $cx = [int][Math]::Round($sx + $dx * $ease + $nx * $curve)
    $cy = [int][Math]::Round($sy + $dy * $ease + $ny * $curve)
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($cx, $cy)
    Start-Sleep -Milliseconds 12
  }
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($tx, $ty)
}
`;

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
      | "click_element"
      | "list_ui_elements"
      | "mouse_click"
      | "mouse_move"
      | "mouse_scroll"
      | "mouse_drag"
      | "type_text"
      | "key_press"
      | "hotkey"
      | "wait"
      | "active_window";
    target?: string;
    x?: number;
    y?: number;
    toX?: number;
    toY?: number;
    direction?: "up" | "down" | "left" | "right";
    amount?: number;
    button?: "left" | "right" | "double";
    newTab?: boolean;
  }): Promise<Record<string, unknown>> {
    const {
      action,
      target = "",
      x = 0,
      y = 0,
      toX = 0,
      toY = 0,
      direction = "down",
      amount = 5,
      button = "left",
      newTab = false
    } = params;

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

    if (action === "list_ui_elements") {
      const filter = (target || "").trim().replace(/'/g, "''");
      const listScript = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinList {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
$hwnd = [WinList]::GetForegroundWindow()
$browser = Get-Process -Name chrome,msedge,brave,firefox,opera -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -ne '' } |
  Select-Object -First 1
if ($browser) { $hwnd = $browser.MainWindowHandle }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$types = @(
  [System.Windows.Automation.ControlType]::Button,
  [System.Windows.Automation.ControlType]::Hyperlink,
  [System.Windows.Automation.ControlType]::Edit,
  [System.Windows.Automation.ControlType]::ComboBox,
  [System.Windows.Automation.ControlType]::TabItem
)
$conds = $types | ForEach-Object {
  New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $_)
}
$orCond = New-Object System.Windows.Automation.OrCondition($conds)
$els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
$items = @()
$filter = '${filter}'
foreach ($e in $els) {
  $name = $e.Current.Name
  if (-not $name) { continue }
  if ($filter -and $name.IndexOf($filter, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
  $r = $e.Current.BoundingRectangle
  if ($r.Width -le 0 -or $r.Height -le 0) { continue }
  $items += [PSCustomObject]@{
    type = $e.Current.ControlType.ProgrammaticName.Replace('ControlType.', '')
    name = $name.Substring(0, [Math]::Min(80, $name.Length))
    x = [int]($r.Left + $r.Width / 2)
    y = [int]($r.Top + $r.Height / 2)
  }
  if ($items.Count -ge 35) { break }
}
$items | ConvertTo-Json -Compress
`;
      const res = await this.runPowerShell(listScript, 15000);
      try {
        const parsed = res.stdout.trim() ? JSON.parse(res.stdout.trim()) : [];
        return { ok: true, action, elements: Array.isArray(parsed) ? parsed : [parsed] };
      } catch {
        return { ok: false, action, raw: res.stdout, error: res.stderr || undefined };
      }
    }

    if (action === "click_button" || action === "click_element") {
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
$types = @(
  [System.Windows.Automation.ControlType]::Button,
  [System.Windows.Automation.ControlType]::Hyperlink,
  [System.Windows.Automation.ControlType]::Edit,
  [System.Windows.Automation.ControlType]::ComboBox,
  [System.Windows.Automation.ControlType]::MenuItem,
  [System.Windows.Automation.ControlType]::TabItem,
  [System.Windows.Automation.ControlType]::Text
)
$conds = $types | ForEach-Object {
  New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $_)
}
$orCond = New-Object System.Windows.Automation.OrCondition($conds)
$elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
$patterns = if ('${safeQuery}' -match 'skip|lewati') {
  @('${safeQuery}', 'Skip Ad', 'Skip Ads', 'Skip', 'Lewati', 'Lewati iklan')
} else {
  @('${safeQuery}')
}
$found = $null
foreach ($p in $patterns) {
  foreach ($b in $elements) {
    $name = $b.Current.Name
    $r = $b.Current.BoundingRectangle
    if ($name -and $r.Width -gt 0 -and $r.Height -gt 0 -and $name.IndexOf($p, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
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
  ${DPI_AND_CURSOR_PS}
  Move-HumanCursor $cx $cy
  Start-Sleep -Milliseconds 50
  [DpiMouseOps]::mouse_event(0x0002, 0, 0, 0, 0)
  Start-Sleep -Milliseconds 40
  [DpiMouseOps]::mouse_event(0x0004, 0, 0, 0, 0)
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
            ? "Start-Sleep -Milliseconds 45; [DpiMouseOps]::mouse_event(0x0008,0,0,0,0); Start-Sleep -Milliseconds 40; [DpiMouseOps]::mouse_event(0x0010,0,0,0,0);"
            : button === "double"
              ? "Start-Sleep -Milliseconds 45; [DpiMouseOps]::mouse_event(0x0002,0,0,0,0); Start-Sleep -Milliseconds 35; [DpiMouseOps]::mouse_event(0x0004,0,0,0,0); Start-Sleep -Milliseconds 85; [DpiMouseOps]::mouse_event(0x0002,0,0,0,0); Start-Sleep -Milliseconds 35; [DpiMouseOps]::mouse_event(0x0004,0,0,0,0);"
              : "Start-Sleep -Milliseconds 45; [DpiMouseOps]::mouse_event(0x0002,0,0,0,0); Start-Sleep -Milliseconds 40; [DpiMouseOps]::mouse_event(0x0004,0,0,0,0);";
      const script = `
Add-Type -AssemblyName System.Windows.Forms
${DPI_AND_CURSOR_PS}
Move-HumanCursor ${ix} ${iy}
${clickCode}
`;
      const res = await this.runPowerShell(script);
      return { ok: res.exitCode === 0, action, x: ix, y: iy, button };
    }

    if (action === "mouse_scroll") {
      const notches = Math.max(1, Math.min(20, Math.round(amount)));
      const movePart =
        params.x !== undefined && params.y !== undefined
          ? `Move-HumanCursor ${Math.round(x)} ${Math.round(y)}; Start-Sleep -Milliseconds 40;`
          : "";
      const isHoriz = direction === "left" || direction === "right";
      const flag = isHoriz ? "0x1000" : "0x0800";
      const stepDelta = direction === "up" || direction === "right" ? 120 : -120;
      const script = `
Add-Type -AssemblyName System.Windows.Forms
${DPI_AND_CURSOR_PS}
${movePart}
for ($i = 0; $i -lt ${notches}; $i++) {
  [DpiMouseOps]::mouse_event(${flag}, 0, 0, ${stepDelta}, 0)
  Start-Sleep -Milliseconds 45
}
`;
      const res = await this.runPowerShell(script);
      return { ok: res.exitCode === 0, action, direction, amount: notches };
    }

    if (action === "mouse_drag") {
      const sx = Math.round(x);
      const sy = Math.round(y);
      const ex = Math.round(toX);
      const ey = Math.round(toY);
      const script = `
Add-Type -AssemblyName System.Windows.Forms
${DPI_AND_CURSOR_PS}
Move-HumanCursor ${sx} ${sy}
Start-Sleep -Milliseconds 60
[DpiMouseOps]::mouse_event(0x0002, 0, 0, 0, 0)
Start-Sleep -Milliseconds 70
Move-HumanCursor ${ex} ${ey}
Start-Sleep -Milliseconds 60
[DpiMouseOps]::mouse_event(0x0004, 0, 0, 0, 0)
`;
      const res = await this.runPowerShell(script);
      return { ok: res.exitCode === 0, action, x: sx, y: sy, toX: ex, toY: ey };
    }

    if (action === "hotkey") {
      const combo = toSendKeysCombo(target).replace(/'/g, "''");
      if (!combo) return { ok: false, error: "Target hotkey required (e.g. ctrl+l, alt+tab)" };
      const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('${combo}')
`;
      const res = await this.runPowerShell(script);
      return { ok: res.exitCode === 0, action, target, combo };
    }

    if (action === "wait") {
      const ms = Math.max(100, Math.min(10000, Math.round(Number(target || amount || 1500))));
      await new Promise((r) => setTimeout(r, ms));
      return { ok: true, action, waitedMs: ms };
    }

    if (action === "type_text") {
      const tokens = Array.from(target).map((ch) => escapeSendKeysChar(ch).replace(/'/g, "''"));
      const psArray = tokens.map((t) => `'${t}'`).join(",");
      const script = `
Add-Type -AssemblyName System.Windows.Forms
$rng = New-Object System.Random
$keys = @(${psArray})
foreach ($k in $keys) {
  [System.Windows.Forms.SendKeys]::SendWait($k)
  if ($k -eq ' ' -or $k -eq '{ENTER}') {
    Start-Sleep -Milliseconds ($rng.Next(80, 145))
  } else {
    Start-Sleep -Milliseconds ($rng.Next(28, 70))
  }
}
`;
      const res = await this.runPowerShell(script, Math.max(15000, target.length * 160));
      return { ok: res.exitCode === 0, action, target };
    }

    if (action === "key_press") {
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
