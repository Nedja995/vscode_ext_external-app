/**
 * processMonitorProvider.ts
 * VSCode TreeDataProvider — shows running processes in the Explorer side-bar.
 */
import * as vscode from 'vscode';
import { listProcesses, ProcessInfo } from './processManager';

export class ProcessItem extends vscode.TreeItem {
  constructor(public readonly proc: ProcessInfo) {
    super(proc.name, vscode.TreeItemCollapsibleState.None);
    this.description = `PID ${proc.pid}  ${proc.mem} MB`;
    this.tooltip     = `${proc.name}\nPID: ${proc.pid}\nCPU: ${proc.cpu}%\nMEM: ${proc.mem} MB\n${proc.path ?? ''}`;
    this.iconPath    = new vscode.ThemeIcon('gear');
    this.contextValue = 'processItem';
    this.command = {
      command: 'externalApp.killProcess',
      title: 'Kill Process',
      arguments: [],
    };
  }
}

export class ProcessMonitorProvider
  implements vscode.TreeDataProvider<ProcessItem>
{
  private _onDidChangeTreeData =
    new vscode.EventEmitter<ProcessItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: ProcessItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<ProcessItem[]> {
    const procs = await listProcesses();
    return procs.map(p => new ProcessItem(p));
  }
}
