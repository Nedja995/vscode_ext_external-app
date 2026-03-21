<#
.SYNOPSIS
    Win32 SetParent window embedder helper for the VSCode ExternalApp extension.

.DESCRIPTION
    1. Finds the main visible window (HWND) of -TargetPid.
    2. Creates a borderless, WS_EX_TOPMOST container window.
    3. Strips title-bar decorations from the target window.
    4. Calls SetParent(targetHWND, containerHWND) to reparent it.
    5. Communicates with the extension host via stdin/stdout JSON messages.

    stdin commands (JSON lines):
        {"cmd":"detach"}              — restore and release the window, exit
        {"cmd":"resize","w":N,"h":N} — resize container + child
        {"cmd":"move","x":N,"y":N,"w":N,"h":N} — move + resize container
        {"cmd":"focus"}               — bring container to foreground

    stdout messages (JSON lines):
        {"type":"ready","hwnd":N,"containerHwnd":N}
        {"type":"error","message":"..."}
        {"type":"detached"}
        {"type":"closed"}

.NOTES
    Windows-only.  Requires PowerShell 5+ and .NET 4+.
#>
param(
    [Parameter(Mandatory=$true)]
    [int]$TargetPid
)

# ── Win32 P/Invoke ─────────────────────────────────────────────────────────────
Add-Type -Language CSharp @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class Win32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet=CharSet.Auto)]
    public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")]
    public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW")]
    public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr newLong);
    [DllImport("user32.dll")]
    public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);
    [DllImport("user32.dll")]
    public static extern IntPtr GetParent(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter,
        int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")]
    public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nW, int nH, bool repaint);
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmd);
    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll", CharSet=CharSet.Auto)]
    public static extern IntPtr CreateWindowEx(uint exStyle, string cls, string title,
        uint style, int x, int y, int w, int h,
        IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")]
    public static extern bool DestroyWindow(IntPtr hWnd);
    [DllImport("kernel32.dll", CharSet=CharSet.Auto)]
    public static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    public const int GWL_STYLE   = -16;
    public const int GWL_EXSTYLE = -20;
    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public const uint SWP_SHOWWINDOW  = 0x0040;
    public const uint SWP_FRAMECHANGED = 0x0020;
    public const uint SWP_NOZORDER    = 0x0004;
    public const long WS_CAPTION      = 0x00C00000L;
    public const long WS_SYSMENU      = 0x00080000L;
    public const long WS_THICKFRAME   = 0x00040000L;
    public const long WS_MINIMIZEBOX  = 0x00020000L;
    public const long WS_MAXIMIZEBOX  = 0x00010000L;
    public const long WS_BORDER       = 0x00800000L;
    public const long WS_CHILD        = 0x40000000L;
    public const long WS_POPUP        = unchecked((long)0x80000000L);
    public const long WS_VISIBLE      = 0x10000000L;
    public const long WS_CLIPSIBLINGS = 0x04000000L;
    public const long WS_CLIPCHILDREN = 0x02000000L;
    public const long WS_EX_TOPMOST   = 0x00000008L;
    public const long WS_EX_TOOLWINDOW= 0x00000080L;
    public const int  SW_SHOW         = 5;
    public const int  SW_RESTORE      = 9;

    public static List<IntPtr> GetProcessWindows(int pid) {
        var result = new List<IntPtr>();
        EnumWindows((hWnd, lp) => {
            uint wndPid;
            GetWindowThreadProcessId(hWnd, out wndPid);
            if ((int)wndPid == pid && IsWindowVisible(hWnd) && GetWindowTextLength(hWnd) > 0)
                result.Add(hWnd);
            return true;
        }, IntPtr.Zero);
        return result;
    }
}
'@

# ── Utilities ─────────────────────────────────────────────────────────────────

function Write-Json {
    param([hashtable]$obj)
    $json = $obj | ConvertTo-Json -Compress -Depth 5
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

function Find-MainWindow {
    param([int]$ProcessId, [int]$retries = 12, [int]$delayMs = 500)
    for ($i = 0; $i -lt $retries; $i++) {
        $wins = [Win32]::GetProcessWindows($ProcessId)
        if ($wins.Count -gt 0) { return $wins[0] }
        Start-Sleep -Milliseconds $delayMs
    }
    return [IntPtr]::Zero
}

function Get-StyleLong { param([IntPtr]$hwnd) [Win32]::GetWindowLongPtr($hwnd, [Win32]::GWL_STYLE).ToInt64() }
function Get-ExStyleLong { param([IntPtr]$hwnd) [Win32]::GetWindowLongPtr($hwnd, [Win32]::GWL_EXSTYLE).ToInt64() }

function Set-StyleLong {
    param([IntPtr]$hwnd, [long]$style)
    [Win32]::SetWindowLongPtr($hwnd, [Win32]::GWL_STYLE, [IntPtr]::new($style)) | Out-Null
    # Force the frame to redraw
    [Win32]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, 0, 0,
        [Win32]::SWP_NOZORDER -bor [Win32]::SWP_FRAMECHANGED -bor 0x0003) | Out-Null  # 0x0003 = NOMOVE|NOSIZE
}

# ── 1. Locate the target window ───────────────────────────────────────────────

$targetHwnd = Find-MainWindow -ProcessId $TargetPid
if ($targetHwnd -eq [IntPtr]::Zero) {
    Write-Json @{ type='error'; message="No visible window found for PID $TargetPid after retries." }
    exit 1
}

# ── 2. Save original state (needed to restore on detach) ─────────────────────

$origStyle   = Get-StyleLong   $targetHwnd
$origExStyle = Get-ExStyleLong $targetHwnd
$origParent  = [Win32]::GetParent($targetHwnd)

# ── 3. Create borderless container window (always-on-top) ────────────────────
#  Style:    WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN
#  ExStyle:  WS_EX_TOPMOST | WS_EX_TOOLWINDOW  (toolwindow = no taskbar entry)

$cStyle = [Win32]::WS_POPUP -bor [Win32]::WS_VISIBLE `
         -bor [Win32]::WS_CLIPSIBLINGS -bor [Win32]::WS_CLIPCHILDREN

$cExStyle = [Win32]::WS_EX_TOPMOST -bor [Win32]::WS_EX_TOOLWINDOW

$container = [Win32]::CreateWindowEx(
    [UInt32][Win32]::WS_EX_TOPMOST -bor [UInt32][Win32]::WS_EX_TOOLWINDOW,
    "STATIC",                      # window class (simple, always registered)
    "VSCode_EmbedContainer",       # title (invisible since borderless)
    [UInt32]$cStyle,
    100, 100, 900, 650,            # initial position/size (extension will resize)
    [IntPtr]::Zero,                # no parent (top-level)
    [IntPtr]::Zero,
    [Win32]::GetModuleHandle($null),
    [IntPtr]::Zero
)

if ($container -eq [IntPtr]::Zero) {
    Write-Json @{ type='error'; message="CreateWindowEx failed - cannot create container window." }
    exit 1
}

# ── 4. Strip decorations from target, add WS_CHILD ───────────────────────────
#  Remove: WS_CAPTION, WS_SYSMENU, WS_THICKFRAME, WS_BORDER,
#          WS_MINIMIZEBOX, WS_MAXIMIZEBOX
#  Add:    WS_CHILD (required for SetParent into non-desktop parent)

$decorMask = [Win32]::WS_CAPTION -bor [Win32]::WS_SYSMENU `
           -bor [Win32]::WS_THICKFRAME -bor [Win32]::WS_BORDER `
           -bor [Win32]::WS_MINIMIZEBOX -bor [Win32]::WS_MAXIMIZEBOX

$newStyle = ($origStyle -band (-bnot $decorMask)) -bor [Win32]::WS_CHILD
Set-StyleLong $targetHwnd $newStyle

# ── 5. Reparent target into container ────────────────────────────────────────

[Win32]::SetParent($targetHwnd, $container) | Out-Null

# Fill container
[Win32]::MoveWindow($container,    100, 100, 900, 650, $true) | Out-Null
[Win32]::MoveWindow($targetHwnd,     0,   0, 900, 650, $true) | Out-Null
[Win32]::ShowWindow($targetHwnd, [Win32]::SW_SHOW) | Out-Null

Write-Json @{
    type         = 'ready'
    hwnd         = $targetHwnd.ToInt64()
    containerHwnd= $container.ToInt64()
}

# ── 6. Command loop (read JSON from stdin) ────────────────────────────────────

while ($true) {

    # If the target window was closed externally, notify and exit
    if (-not [Win32]::IsWindow($targetHwnd)) {
        Write-Json @{ type='closed' }
        break
    }

    # Non-blocking stdin read — check if data is available
    if ([Console]::In.Peek() -ge 0) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { break }   # stdin closed (extension host exited)

        try { $cmd = $line | ConvertFrom-Json }
        catch { continue }

        switch ($cmd.cmd) {

            'detach' {
                # ── Restore original style ────────────────────────────────
                Set-StyleLong $targetHwnd $origStyle

                # ── Reparent back to original parent (or desktop) ─────────
                $restoreParent = if ($origParent -ne [IntPtr]::Zero) { $origParent }
                                 else { [IntPtr]::Zero }
                [Win32]::SetParent($targetHwnd, $restoreParent) | Out-Null

                # ── Place at a visible position and restore ────────────────
                [Win32]::SetWindowPos(
                    $targetHwnd, [Win32]::HWND_TOPMOST,
                    200, 200, 900, 650,
                    [Win32]::SWP_SHOWWINDOW
                ) | Out-Null
                [Win32]::ShowWindow($targetHwnd, [Win32]::SW_RESTORE) | Out-Null

                # ── Destroy our container ─────────────────────────────────
                [Win32]::DestroyWindow($container) | Out-Null

                Write-Json @{ type='detached' }
                exit 0
            }

            'resize' {
                $w = [int]$cmd.w
                $h = [int]$cmd.h
                if ($w -gt 0 -and $h -gt 0) {
                    [Win32]::MoveWindow($container,   0, 0, $w, $h, $true) | Out-Null
                    [Win32]::MoveWindow($targetHwnd,  0, 0, $w, $h, $true) | Out-Null
                }
            }

            'move' {
                $x = [int]$cmd.x; $y = [int]$cmd.y
                $w = [int]$cmd.w; $h = [int]$cmd.h
                [Win32]::MoveWindow($container,   $x, $y, $w, $h, $true) | Out-Null
                [Win32]::MoveWindow($targetHwnd,   0,  0, $w, $h, $true) | Out-Null
            }

            'focus' {
                [Win32]::BringWindowToTop($container)    | Out-Null
                [Win32]::SetForegroundWindow($targetHwnd) | Out-Null
            }
        }
    }
    else {
        # Yield CPU while waiting for stdin commands
        Start-Sleep -Milliseconds 150
    }
}

# ── Fallback cleanup if loop exits without explicit 'detach' ──────────────────
try {
    Set-StyleLong $targetHwnd $origStyle
    [Win32]::SetParent($targetHwnd, [IntPtr]::Zero)    | Out-Null
    [Win32]::ShowWindow($targetHwnd, [Win32]::SW_RESTORE) | Out-Null
    [Win32]::DestroyWindow($container)                 | Out-Null
} catch { }
