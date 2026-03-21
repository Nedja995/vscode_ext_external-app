/**
 * External App – VSCode Extension entry point
 * Windows-only / unsecured: uses PowerShell Get-Process + child_process + Win32 SetParent
 */
import * as vscode from 'vscode';
import { ProcessMonitorProvider } from './processMonitorProvider';
import { listProcesses, killProcess } from './processManager';
import { launchExternalApp } from './appLauncher';
import { ProcessPanelWebview } from './processPanelWebview';
import { embedWindow, detachWindow, detachAll, getEmbeddedPids } from './windowEmbedder';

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

    // ── List Processes ───────────────────────────────────────────────────
    vscode.commands.registerCommand('externalApp.listProcesses', async () => {
      const procs = await listProcesses();
      const items = procs.map(p => ({
        label:       `$(gear) ${p.name}`,
        description: `PID ${p.pid}  CPU ${p.cpu}%  MEM ${p.mem} MB`,
        detail:      p.path ?? '',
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

    // ── Kill Process ─────────────────────────────────────────────────────
    vscode.commands.registerCommand('externalApp.killProcess', async () => {
      const pidStr = await vscode.window.showInputBox({
        prompt: 'Enter PID to kill',
        validateInput: v => (/^\d+$/.test(v) ? null : 'Must be a number'),
      });
      if (!pidStr) { return; }
      const pid = parseInt(pidStr, 10);
      const confirm = await vscode.window.showWarningMessage(
        `Kill process ${pid}?`, { modal: true }, 'Kill',
      );
      if (confirm === 'Kill') {
        await killProcess(pid);
        treeProvider.refresh();
        vscode.window.showInformationMessage(`Process ${pid} terminated.`);
      }
    }),

    // ── Launch External App ──────────────────────────────────────────────
    vscode.commands.registerCommand('externalApp.launchApp', async () => {
      const exe = await vscode.window.showInputBox({
        prompt: 'Path or command to launch (e.g. notepad.exe)',
      });
      if (exe) { await launchExternalApp(exe); }
    }),

    // ── Open Process Monitor Panel ───────────────────────────────────────
    vscode.commands.registerCommand('externalApp.openPanel', () => {
      ProcessPanelWebview.createOrShow(context.extensionUri);
    }),

    // ── Embed Window (by PID) ────────────────────────────────────────────
    vscode.commands.registerCommand('externalApp.embedWindow', async () => {
      const procs = await listProcesses();
      const items = procs.map(p => ({
        label:       `$(window) ${p.name}`,
        description: `PID ${p.pid}`,
        detail:      p.path ?? '',
        pid:         p.pid,
        name:        p.name,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select a process window to embed (Win32 SetParent)',
        matchOnDescription: true,
      });
      if (picked) {
        embedWindow(context.extensionUri, picked.pid, picked.name);
      }
    }),

    // ── Detach Window (by PID) ───────────────────────────────────────────
    vscode.commands.registerCommand('externalApp.detachWindow', async () => {
      const embedded = getEmbeddedPids();
      if (embedded.length === 0) {
        vscode.window.showInformationMessage('No windows are currently embedded.');
        return;
      }
      const items = embedded.map(pid => ({
        label:       `$(close) PID ${pid}`,
        description: 'Click to detach',
        pid,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select an embedded process to detach',
      });
      if (picked) { detachWindow(picked.pid); }
    }),

  );

  vscode.window.showInformationMessage('External App extension active (Windows).');
}

export function deactivate(): void {
  // Restore all embedded windows before the extension host shuts down
  detachAll();
}
