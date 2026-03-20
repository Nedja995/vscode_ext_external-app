/**
 * External App – VSCode Extension entry point
 * Windows-only / unsecured: uses PowerShell Get-Process + child_process
 */
import * as vscode from 'vscode';
import { ProcessMonitorProvider } from './processMonitorProvider';
import { listProcesses, killProcess } from './processManager';
import { launchExternalApp } from './appLauncher';
import { ProcessPanelWebview } from './processPanelWebview';

export function activate(context: vscode.ExtensionContext): void {
  // ── Tree view ──────────────────────────────────────────────────────────
  const treeProvider = new ProcessMonitorProvider();
  const treeView = vscode.window.createTreeView('externalAppProcesses', {
    treeDataProvider: treeProvider,
    showCollapseAll: false,
  });
  context.subscriptions.push(treeView);

  // Auto-refresh tree every 5 s
  const refreshTimer = setInterval(() => treeProvider.refresh(), 5000);
  context.subscriptions.push({ dispose: () => clearInterval(refreshTimer) });

  // ── Commands ───────────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('externalApp.listProcesses', async () => {
      const procs = await listProcesses();
      const items = procs.map(p => ({
        label: `$(gear) ${p.name}`,
        description: `PID ${p.pid}  CPU ${p.cpu}%  MEM ${p.mem} MB`,
        detail: p.path ?? '',
      }));
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Running processes – pick one to copy PID',
        matchOnDescription: true,
      });
      if (picked) {
        const pid = picked.description?.match(/PID (\d+)/)?.[1] ?? '';
        await vscode.env.clipboard.writeText(pid);
        vscode.window.showInformationMessage(`PID ${pid} copied to clipboard.`);
      }
    }),

    vscode.commands.registerCommand('externalApp.killProcess', async () => {
      const pidStr = await vscode.window.showInputBox({
        prompt: 'Enter PID to kill',
        validateInput: v => (/^\d+$/.test(v) ? null : 'Must be a number'),
      });
      if (!pidStr) { return; }
      const pid = parseInt(pidStr, 10);
      const confirm = await vscode.window.showWarningMessage(
        `Kill process ${pid}?`, { modal: true }, 'Kill'
      );
      if (confirm === 'Kill') {
        await killProcess(pid);
        treeProvider.refresh();
        vscode.window.showInformationMessage(`Process ${pid} terminated.`);
      }
    }),

    vscode.commands.registerCommand('externalApp.launchApp', async () => {
      const exe = await vscode.window.showInputBox({
        prompt: 'Path or command to launch (e.g. notepad.exe)',
      });
      if (exe) {
        await launchExternalApp(exe);
      }
    }),

    vscode.commands.registerCommand('externalApp.openPanel', () => {
      ProcessPanelWebview.createOrShow(context.extensionUri);
    }),
  );

  vscode.window.showInformationMessage('External App extension active (Windows).');
}

export function deactivate(): void { /* nothing to clean up */ }
