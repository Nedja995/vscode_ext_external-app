/**
 * processPanelWebview.ts
 * Interactive HTML panel: live process table with search + kill + refresh.
 */
import * as vscode from 'vscode';
import { listProcesses } from './processManager';

export class ProcessPanelWebview {
  static currentPanel?: ProcessPanelWebview;
  private readonly _panel: vscode.WebviewPanel;
  private _refreshTimer?: NodeJS.Timeout;

  static createOrShow(extensionUri: vscode.Uri): void {
    if (ProcessPanelWebview.currentPanel) {
      ProcessPanelWebview.currentPanel._panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'externalAppPanel', 'Process Monitor',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    ProcessPanelWebview.currentPanel = new ProcessPanelWebview(panel);
  }

  private constructor(panel: vscode.WebviewPanel) {
    this._panel = panel;
    this._update();
    this._refreshTimer = setInterval(() => this._update(), 5000);

    panel.onDidDispose(() => {
      clearInterval(this._refreshTimer);
      ProcessPanelWebview.currentPanel = undefined;
    });

    panel.webview.onDidReceiveMessage(async msg => {
      if (msg.command === 'refresh') { await this._update(); }
      if (msg.command === 'kill') {
        const { execFile } = await import('child_process');
        const { promisify } = await import('util');
        const run = promisify(execFile);
        await run('powershell.exe', ['-NoProfile', '-Command',
          `Stop-Process -Id ${msg.pid} -Force`]);
        await this._update();
      }
    });
  }

  private async _update(): Promise<void> {
    const procs = await listProcesses();
    this._panel.webview.html = buildHtml(procs);
  }
}

import { ProcessInfo } from './processManager';

function buildHtml(procs: ProcessInfo[]): string {
  const rows = procs.map(p => `
    <tr>
      <td>${esc(p.name)}</td>
      <td>${p.pid}</td>
      <td>${p.cpu}</td>
      <td>${p.mem}</td>
      <td class="path">${esc(p.path ?? '')}</td>
      <td><button onclick="kill(${p.pid})">Kill</button></td>
    </tr>`).join('');

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <style>
    body { font-family: var(--vscode-font-family); font-size: 13px;
           color: var(--vscode-foreground); background: var(--vscode-editor-background); padding:8px; }
    input { width:100%; box-sizing:border-box; padding:4px; margin-bottom:8px;
            background:var(--vscode-input-background); color:var(--vscode-input-foreground);
            border:1px solid var(--vscode-input-border); }
    table { width:100%; border-collapse:collapse; }
    th { text-align:left; padding:4px 6px; background:var(--vscode-editorGroupHeader-tabsBackground);
         position:sticky; top:0; }
    td { padding:3px 6px; border-bottom:1px solid var(--vscode-editorGroup-border); }
    td.path { font-size:11px; color:var(--vscode-descriptionForeground); max-width:220px;
              overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    button { background:var(--vscode-button-background); color:var(--vscode-button-foreground);
             border:none; padding:2px 8px; cursor:pointer; border-radius:2px; }
    button:hover { background:var(--vscode-button-hoverBackground); }
    #toolbar { display:flex; gap:8px; align-items:center; margin-bottom:6px; }
    #count { font-size:11px; color:var(--vscode-descriptionForeground); }
  </style></head><body>
  <div id="toolbar">
    <input id="search" placeholder="Filter by name or PID…" oninput="filterTable()">
    <button onclick="refresh()" title="Refresh now">↻ Refresh</button>
    <span id="count">${procs.length} processes</span>
  </div>
  <table><thead><tr>
    <th>Name</th><th>PID</th><th>CPU%</th><th>MEM MB</th><th>Path</th><th></th>
  </tr></thead><tbody id="tbody">${rows}</tbody></table>
  <script>
    const vscode = acquireVsCodeApi();
    function refresh(){ vscode.postMessage({command:'refresh'}); }
    function kill(pid){
      if(!confirm('Kill PID '+pid+'?')) return;
      vscode.postMessage({command:'kill', pid});
    }
    function filterTable(){
      const q = document.getElementById('search').value.toLowerCase();
      let n=0;
      document.querySelectorAll('#tbody tr').forEach(r=>{
        const show = r.textContent.toLowerCase().includes(q);
        r.style.display = show ? '' : 'none';
        if(show) n++;
      });
      document.getElementById('count').textContent = n+' processes';
    }
  </script></body></html>`;
}

function esc(s: string): string {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
