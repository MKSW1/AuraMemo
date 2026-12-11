param(
  [ValidateSet('focus', 'session', 'server', 'port')]
  [string]$Mode = 'focus',
  [int]$TargetPid = 0,
  [int]$Port = 0,
  [int]$LocalPort = 0,
  [int]$RemotePort = 0
)

$ErrorActionPreference = 'SilentlyContinue'

function Get-WindowTextValue([IntPtr]$Handle) {
  $sb = New-Object System.Text.StringBuilder 512
  [void][AuraWin]::GetWindowText($Handle, $sb, $sb.Capacity)
  return $sb.ToString()
}

function Find-QQWindow([int]$ProcessId) {
  $sessionId = (Get-Process -Id $PID).SessionId
  if ($ProcessId -gt 0) {
    $p = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($p -and $p.MainWindowHandle -ne 0) {
      return [pscustomobject]@{ Handle = [Int64]$p.MainWindowHandle; ProcessId = $p.Id; Title = $p.MainWindowTitle }
    }
  }
  $candidates = Get-Process -Name chrome, msedge -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.SessionId -eq $sessionId -and $_.MainWindowTitle -match 'QQ|y\.qq\.com' } |
    Sort-Object StartTime -Descending
  $p = $candidates | Select-Object -First 1
  if ($p) {
    return [pscustomobject]@{ Handle = [Int64]$p.MainWindowHandle; ProcessId = $p.Id; Title = $p.MainWindowTitle }
  }
  return $null
}

if ($Mode -eq 'server') {
  $p = Get-Process -Id $PID
  [pscustomobject]@{
    ok = $true
    sessionId = $p.SessionId
    sessionName = $env:SESSIONNAME
    pid = $PID
  } | ConvertTo-Json -Compress
  exit 0
}

if ($Mode -eq 'session') {
  if ($LocalPort -le 0 -or $RemotePort -le 0) {
    [pscustomobject]@{ ok = $false; reason = 'ports-required' } | ConvertTo-Json -Compress
    exit 0
  }
  # Get-NetTCPConnection 在这台机器上枚举一次要 20 秒以上，不能放在
  # 每次状态轮询里；netstat 是原生命令，通常几十毫秒。
  $procId = 0
  $pattern = "^\s*TCP\s+\S+:$LocalPort\s+\S+:$RemotePort\s+ESTABLISHED\s+(\d+)\s*$"
  foreach ($line in (& netstat -ano -p tcp 2>$null)) {
    if ($line -match $pattern) { $procId = [int]$Matches[1]; break }
  }
  if ($procId -le 0) {
    [pscustomobject]@{ ok = $false; reason = 'connection-not-found' } | ConvertTo-Json -Compress
    exit 0
  }
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if (-not $p) {
    [pscustomobject]@{ ok = $false; reason = 'process-not-found'; clientPort = $LocalPort; pid = $procId } | ConvertTo-Json -Compress
    exit 0
  }
  [pscustomobject]@{
    ok = $true
    pid = $p.Id
    processName = $p.ProcessName
    sessionId = $p.SessionId
    clientPort = $LocalPort
  } | ConvertTo-Json -Compress
  exit 0
}

if ($Mode -eq 'port') {
  if ($Port -le 0) {
    [pscustomobject]@{ ok = $false; reason = 'port-required' } | ConvertTo-Json -Compress
    exit 0
  }
  $procId = 0
  $pattern = "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+(\d+)\s*$"
  foreach ($line in (& netstat -ano -p tcp 2>$null)) {
    if ($line -match $pattern) { $procId = [int]$Matches[1]; break }
  }
  if ($procId -le 0) {
    [pscustomobject]@{ ok = $false; reason = 'listener-not-found' } | ConvertTo-Json -Compress
    exit 0
  }
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  [pscustomobject]@{
    ok = [bool]$p
    pid = if ($p) { $p.Id } else { 0 }
    sessionId = if ($p) { $p.SessionId } else { 0 }
  } | ConvertTo-Json -Compress
  exit 0
}

Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class AuraWin {
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public struct POINT { public int X; public int Y; }
  public struct WINDOWPLACEMENT {
    public int length; public int flags; public int showCmd;
    public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition;
  }
}
"@

$found = Find-QQWindow -ProcessId $TargetPid
if (-not $found) {
  [pscustomobject]@{ ok = $false; reason = 'window-not-found'; sessionId = (Get-Process -Id $PID).SessionId } | ConvertTo-Json -Compress
  exit 0
}

$hwnd = [IntPtr]$found.Handle
$wasMinimized = [AuraWin]::IsIconic($hwnd)
[void][AuraWin]::ShowWindowAsync($hwnd, 9)
Start-Sleep -Milliseconds 120

$rect = New-Object AuraWin+RECT
[void][AuraWin]::GetWindowRect($hwnd, [ref]$rect)
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
$offscreen = ($rect.Left + 80 -lt $screen.Left) -or ($rect.Top + 40 -lt $screen.Top) -or ($rect.Left -gt $screen.Right - 120) -or ($rect.Top -gt $screen.Bottom - 80)
$resize = $wasMinimized -or $width -lt 720 -or $height -lt 620 -or $width -gt 1400 -or $height -gt 1050 -or $offscreen
if ($resize) {
  $left = [Math]::Max($screen.Left + 40, [Math]::Min($rect.Left, $screen.Right - 1100))
  $top = [Math]::Max($screen.Top + 30, [Math]::Min($rect.Top, $screen.Bottom - 940))
  if ($offscreen -or $wasMinimized -or $width -lt 720 -or $height -lt 620) {
    $left = $screen.Left + [Math]::Round(($screen.Width - 1060) / 2)
    $top = $screen.Top + [Math]::Round(($screen.Height - 900) / 2)
  }
  [void][AuraWin]::SetWindowPos($hwnd, [IntPtr]::Zero, $left, $top, 1060, 900, 0x0040)
}

[void][AuraWin]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040)
[void][AuraWin]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040)

$foreground = [AuraWin]::GetForegroundWindow()
$fgPid = 0
$fgThread = [AuraWin]::GetWindowThreadProcessId($foreground, [ref]$fgPid)
$currentThread = [AuraWin]::GetCurrentThreadId()
$attached = $false
if ($fgThread -ne 0 -and $fgThread -ne $currentThread) {
  $attached = [AuraWin]::AttachThreadInput($currentThread, $fgThread, $true)
}
[void][AuraWin]::BringWindowToTop($hwnd)
[void][AuraWin]::SetForegroundWindow($hwnd)
[void][AuraWin]::SetFocus($hwnd)
Start-Sleep -Milliseconds 120
if ($attached) {
  [void][AuraWin]::AttachThreadInput($currentThread, $fgThread, $false)
}

$visible = [AuraWin]::IsWindowVisible($hwnd)
$isForeground = ([AuraWin]::GetForegroundWindow() -eq $hwnd)
$rect2 = New-Object AuraWin+RECT
[void][AuraWin]::GetWindowRect($hwnd, [ref]$rect2)
$foundSession = (Get-Process -Id $found.ProcessId -ErrorAction SilentlyContinue).SessionId
if (-not $foundSession) { $foundSession = (Get-Process -Id $PID).SessionId }
[pscustomobject]@{
  ok = $true
  pid = $found.ProcessId
  hwnd = $found.Handle
  title = (Get-WindowTextValue $hwnd)
  sessionId = $foundSession
  visible = $visible
  foreground = $isForeground
  minimized = [AuraWin]::IsIconic($hwnd)
  left = $rect2.Left
  top = $rect2.Top
  width = ($rect2.Right - $rect2.Left)
  height = ($rect2.Bottom - $rect2.Top)
} | ConvertTo-Json -Compress
