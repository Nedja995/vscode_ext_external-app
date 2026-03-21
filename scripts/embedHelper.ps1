# ─────────────────────────────────────────────────────────────────────────────
# embedHelper.ps1
# Win32 SetParent host – launched by the VSCode "External App" extension.
# Creates a WinForms chrome-stripped container, reparents the target HWND,
# resizes it to fill the panel, and restores everything on close/detach.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File embedHelper.ps1 `
#       -TargetPid 1234 -X 100 -Y 100 -Width 1280 -Height 800 -AppTitle "My App"
# ─────────────────────────────────────────────────────────────────────────────
param(
    [Parameter(Mandatory=$true)]
    [int]$TargetPid,

    [int]$X      = 100,
    [int]$Y      = 100,
    [int]$Width  = 1280,
    [int]$Height = 800,

    [string]$AppTitle = "Embedded App"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ── Load WinForms ─────────────────────────────────────────────────────────────
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# ── P/Invoke declarations ─────────────────────────────────────────────────────
Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class Win32 {
    // Reparent a window
    [DllImport("user32.dll", SetLastError=true)]
    public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);

    // Read / write window style flags
    [DllImport("user32.dll", SetLastError=true)]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", SetLastError=true)]
    public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    // Force style recalc + repaint
    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter,
        int X, int Y, int cx, int cy, uint uFlags);

    // Resize / reposition
    [DllImport("user32.dll")]
    public static extern bool MoveWindow(IntPtr hWnd, int X, int Y,
        int nWidth, int nHeight, bool bRepaint);

    // Show / restore
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    // Validate HWND
    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    // ── Style constants ───────────────────────────────────────────────────────
    public const int  GWL_STYLE        = -16;
    public const int  GWL_EXSTYLE      = -20;

    public const int  WS_CAPTION       = 0x00C00000;  // title bar
    public const int  WS_THICKFRAME    = 0x00040000;  // resize border
    public const int  WS_SYSMENU       = 0x00080000;  // system menu
    public const int  WS_MINIMIZEBOX   = 0x00020000;
    public const int  WS_MAXIMIZEBOX   = 0x00010000;

    public const uint SWP_NOZORDER     = 0x0004;
    public const uint SWP_NOACTIVATE   = 0x0010;
    public const uint SWP_SHOWWINDOW   = 0x0040;
    public const uint SWP_FRAMECHANGED = 0x0020;      // forces style recalc

    public const int  SW_RESTORE       = 9;
    public const int  SW_SHOWNORMAL    = 1;
}
"@

# ── 1. Wait for the target process to have a visible window ───────────────────
Write-Host "[EmbedHelper] Searching for window on PID=$TargetPid ..."

$targetHwnd  = [IntPtr]::Zero
$maxRetries  = 30        # 30 × 500 ms = 15 s max wait
$retryDelay  = 500

for ($i = 0; $i -lt $maxRetries; $i++) {
    try {
        $proc = Get-Process -Id $TargetPid -ErrorAction Stop
        if ($proc.MainWindowHandle -ne [IntPtr]::Zero) {
            $targetHwnd = $proc.MainWindowHandle
            Write-Host "[EmbedHelper] Found HWND=0x$($targetHwnd.ToString('X'))  Title='$($proc.MainWindowTitle)'"
            break
        }
    } catch {
        Write-Host "[EmbedHelper] Process not ready yet ($($i+1)/$maxRetries) ..."
    }
    Start-Sleep -Milliseconds $retryDelay
}

if ($targetHwnd -eq [IntPtr]::Zero) {
    Write-Error "[EmbedHelper] No visible window found for PID=$TargetPid after $($maxRetries * $retryDelay / 1000)s."
    exit 1
}


# ── 2. Build the WinForms host ────────────────────────────────────────────────
$TOOLBAR_H = 30    # px — dark toolbar strip at top

$form                   = New-Object System.Windows.Forms.Form
$form.Text              = "Embedded: $AppTitle  [PID $TargetPid]"
$form.StartPosition     = [System.Windows.Forms.FormStartPosition]::Manual
$form.Location          = New-Object System.Drawing.Point($X, $Y)
$form.Size              = New-Object System.Drawing.Size($Width, $Height)
$form.FormBorderStyle   = [System.Windows.Forms.FormBorderStyle]::SizableToolWindow
$form.BackColor         = [System.Drawing.Color]::FromArgb(30, 30, 30)
$form.MinimumSize       = New-Object System.Drawing.Size(400, 300)

# ── Toolbar ───────────────────────────────────────────────────────────────────
$toolbar            = New-Object System.Windows.Forms.Panel
$toolbar.Dock       = [System.Windows.Forms.DockStyle]::Top
$toolbar.Height     = $TOOLBAR_H
$toolbar.BackColor  = [System.Drawing.Color]::FromArgb(45, 45, 48)

$lblInfo            = New-Object System.Windows.Forms.Label
$lblInfo.Text       = "  $AppTitle  (PID: $TargetPid)"
$lblInfo.ForeColor  = [System.Drawing.Color]::FromArgb(220, 220, 220)
$lblInfo.Font       = New-Object System.Drawing.Font("Segoe UI", 9)
$lblInfo.AutoSize   = $false
$lblInfo.TextAlign  = [System.Drawing.ContentAlignment]::MiddleLeft
$lblInfo.Dock       = [System.Windows.Forms.DockStyle]::Fill
$toolbar.Controls.Add($lblInfo)

$btnDetach           = New-Object System.Windows.Forms.Button
$btnDetach.Text      = "Detach ✕"
$btnDetach.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnDetach.ForeColor = [System.Drawing.Color]::FromArgb(240, 240, 240)
$btnDetach.BackColor = [System.Drawing.Color]::FromArgb(90, 40, 40)
$btnDetach.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(120, 50, 50)
$btnDetach.Size      = New-Object System.Drawing.Size(80, 24)
$btnDetach.Anchor    = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Right
$btnDetach.Location  = New-Object System.Drawing.Point(($Width - 88), 3)
$toolbar.Controls.Add($btnDetach)

# ── Container (the actual Win32 parent) ───────────────────────────────────────
$container          = New-Object System.Windows.Forms.Panel
$container.Dock     = [System.Windows.Forms.DockStyle]::Fill
$container.BackColor= [System.Drawing.Color]::FromArgb(20, 20, 20)

$form.Controls.Add($container)   # Fill
$form.Controls.Add($toolbar)     # Top (added second so DockStyle stacks correctly)


# ── Helper: strip chrome from target and fill container ───────────────────────
function Invoke-EmbedTarget {
    param([IntPtr]$TargetHwnd, [IntPtr]$ParentHwnd, [System.Windows.Forms.Panel]$Container)

    # Restore if minimised
    [Win32]::ShowWindow($TargetHwnd, [Win32]::SW_RESTORE) | Out-Null

    # Remove WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MIN/MAXIMIZEBOX
    $style = [Win32]::GetWindowLong($TargetHwnd, [Win32]::GWL_STYLE)
    $strip = [Win32]::WS_CAPTION -bor [Win32]::WS_THICKFRAME -bor
             [Win32]::WS_SYSMENU -bor [Win32]::WS_MINIMIZEBOX -bor [Win32]::WS_MAXIMIZEBOX
    $style = $style -band (-bnot $strip)
    [Win32]::SetWindowLong($TargetHwnd, [Win32]::GWL_STYLE, $style) | Out-Null

    # Reparent
    [Win32]::SetParent($TargetHwnd, $ParentHwnd) | Out-Null

    # Fill container
    $cw = $Container.ClientSize.Width
    $ch = $Container.ClientSize.Height
    [Win32]::MoveWindow($TargetHwnd, 0, 0, $cw, $ch, $true) | Out-Null
    [Win32]::SetWindowPos(
        $TargetHwnd, [IntPtr]::Zero,
        0, 0, $cw, $ch,
        [Win32]::SWP_NOZORDER -bor [Win32]::SWP_SHOWWINDOW -bor [Win32]::SWP_FRAMECHANGED
    ) | Out-Null

    Write-Host "[EmbedHelper] Embedded — container ${cw}x${ch}"
}

# ── Helper: restore chrome and un-parent ──────────────────────────────────────
function Invoke-DetachTarget {
    param([IntPtr]$TargetHwnd)
    if (-not [Win32]::IsWindow($TargetHwnd)) { return }

    [Win32]::SetParent($TargetHwnd, [IntPtr]::Zero) | Out-Null

    $style = [Win32]::GetWindowLong($TargetHwnd, [Win32]::GWL_STYLE)
    $style = $style -bor [Win32]::WS_CAPTION -bor [Win32]::WS_THICKFRAME -bor [Win32]::WS_SYSMENU
    [Win32]::SetWindowLong($TargetHwnd, [Win32]::GWL_STYLE, $style) | Out-Null
    [Win32]::SetWindowPos(
        $TargetHwnd, [IntPtr]::Zero,
        200, 200, 900, 700,
        [Win32]::SWP_NOZORDER -bor [Win32]::SWP_SHOWWINDOW -bor [Win32]::SWP_FRAMECHANGED
    ) | Out-Null
    [Win32]::ShowWindow($TargetHwnd, [Win32]::SW_SHOWNORMAL) | Out-Null

    Write-Host "[EmbedHelper] Target window detached and restored."
}


# ── 3. Event wiring ───────────────────────────────────────────────────────────

# Shown: do the actual embed once the handle exists
$form.Add_Shown({
    $parentHwnd = $container.Handle
    Write-Host "[EmbedHelper] Host container HWND=0x$($parentHwnd.ToString('X'))"
    Invoke-EmbedTarget -TargetHwnd $targetHwnd -ParentHwnd $parentHwnd -Container $container
})

# Resize: keep embedded window filling container
$form.Add_Resize({
    if ([Win32]::IsWindow($targetHwnd)) {
        $cw = $container.ClientSize.Width
        $ch = $container.ClientSize.Height
        [Win32]::MoveWindow($targetHwnd, 0, 0, $cw, $ch, $true) | Out-Null
    }
})

# Detach button
$btnDetach.Add_Click({
    Invoke-DetachTarget -TargetHwnd $targetHwnd
    $form.Close()
})

# Form closing: always restore if still embedded
$form.Add_FormClosing({
    if ([Win32]::IsWindow($targetHwnd)) {
        Invoke-DetachTarget -TargetHwnd $targetHwnd
    }
})

# ── 4. Run message loop ───────────────────────────────────────────────────────
Write-Host "[EmbedHelper] Message loop started. Close the host window to detach."
[System.Windows.Forms.Application]::Run($form)
Write-Host "[EmbedHelper] Host closed. Exiting."
