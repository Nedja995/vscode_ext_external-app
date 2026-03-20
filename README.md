# vscode-ext-external-app

A Windows-focused VSCode extension for monitoring and managing running system processes directly from the editor.

## Features

| Command | Description |
|---|---|
| `External App: List Running Processes` | QuickPick list of all processes — pick one to copy PID |
| `External App: Kill Process by PID` | Type a PID, confirm, and terminate the process |
| `External App: Launch External Application` | Launch any .exe or command, detached |
| `External App: Open Process Monitor Panel` | Live HTML panel with search, auto-refresh, kill buttons |

- **Explorer side-bar tree view** — live process list, auto-refreshes every 5 s
- **Process data**: name, PID, CPU %, Working Set MB, executable path

## Requirements

- **Windows 10/11** — uses PowerShell `Get-Process`
- Node.js ≥ 18, VSCode ≥ 1.90

## Getting Started

```bash
npm install
npm run compile
# Press F5 in VSCode to launch the Extension Development Host
```

## Architecture

```
src/
├── extension.ts              # Activation, command registration
├── processManager.ts         # PowerShell → ProcessInfo[]  (core)
├── processMonitorProvider.ts # TreeDataProvider for sidebar
├── appLauncher.ts            # Detached child_process spawn
└── processPanelWebview.ts    # Interactive HTML panel
```

## Security Note

This extension is **intentionally unsecured / inhouse use only**. It can terminate any process the VSCode host user has permission to kill. Do not publish to the marketplace without adding proper guardrails.

## License

MIT
