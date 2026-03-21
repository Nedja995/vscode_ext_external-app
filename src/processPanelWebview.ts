/**
 * processPanelWebview.ts
 * Interactive HTML panel: live process table with search, kill, embed, refresh.
 * The "Embed" button triggers Win32 SetParent via windowEmbedder / embedHelper.ps1.
 */
import * as vscode from 'vscode';
import { listProcesses, ProcessInfo } from './processManager';
import { embedWindow, detachWindow, isEmbedded, getEmbeddedPids } from './windowEmbedder';

export class ProcessPanelWebview {
    static currentPanel?: ProcessPanelWebview;
    private readonly _panel:        vscode.WebviewPanel;
    private readonly _extensionUri: vscode.Uri;
    private _refreshTimer?:         NodeJS.Timeout;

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
        ProcessPanelWebview.currentPanel =
            new ProcessPanelWebview(panel, extensionUri);
    }

    private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
        this._panel        = panel;
        this._extensionUri = extensionUri;

        this._update();
        this._refreshTimer = setInterval(() => this._update(), 5000);

        panel.onDidDispose(() => {
            clearInterval(this._refreshTimer);
            ProcessPanelWebview.currentPanel = undefined;
        });

        panel.webview.onDidReceiveMessage(async (msg) => {
            switch (msg.command) {

                case 'refresh':
                    await this._update();
                    break;

                case 'kill': {
                    const { execFile } = await import('child_process');
                    const { promisify } = await import('util');
                    await promisify(execFile)('powershell.exe', [
                        '-NoProfile', '-Command',
                        `Stop-Process -Id ${msg.pid} -Force`,
                    ]);
                    await this._update();
                    break;
                }

                case 'embed': {
                    const pid  = msg.pid  as number;
                    const name = msg.name as string;
                    embedWindow(this._extensionUri, pid, name);
                    vscode.window.showInformationMessage(
                        `Embedding window of "${name}" (PID ${pid})…`
                    );
                    // Refresh so the row reflects the new embedded state
                    await this._update();
                    break;
                }

                case 'detach': {
                    const pid = msg.pid as number;
                    detachWindow(pid);
                    vscode.window.showInformationMessage(
                        `Detached window for PID ${pid}.`
                    );
                    await this._update();
                    break;
                }
            }
        });
    }

    private async _update(): Promise<void> {
        const procs       = await listProcesses();
        const embeddedSet = new Set(getEmbeddedPids());
        this._panel.webview.html = buildHtml(procs, embeddedSet);
    }
}


// ── HTML builder ──────────────────────────────────────────────────────────────
function buildHtml(procs: ProcessInfo[], embedded: Set<number>): string {
    const rows = procs.map(p => {
        const isEmb = embedded.has(p.pid);
        const embedBtn = isEmb
            ? `<button class="btn-detach" onclick="detach(${p.pid})">⬡ Detach</button>`
            : `<button class="btn-embed"  onclick="embed(${p.pid},'${esc(p.name)}')">⬢ Embed</button>`;
        const statusDot = isEmb ? `<span class="dot-embedded" title="Embedded">●</span>` : '';
        return `
    <tr class="${isEmb ? 'row-embedded' : ''}">
      <td>${statusDot}${esc(p.name)}</td>
      <td>${p.pid}</td>
      <td>${p.cpu}</td>
      <td>${p.mem}</td>
      <td class="path">${esc(p.path ?? '')}</td>
      <td class="actions">
        ${embedBtn}
        <button class="btn-kill" onclick="kill(${p.pid})">✕ Kill</button>
      </td>
    </tr>`;
    }).join('');

    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  :root {
    --bg:      var(--vscode-editor-background);
    --fg:      var(--vscode-foreground);
    --border:  var(--vscode-editorGroup-border);
    --header:  var(--vscode-editorGroupHeader-tabsBackground);
    --input-bg:var(--vscode-input-background);
    --input-fg:var(--vscode-input-foreground);
    --input-br:var(--vscode-input-border);
    --btn-bg:  var(--vscode-button-background);
    --btn-fg:  var(--vscode-button-foreground);
    --btn-ho:  var(--vscode-button-hoverBackground);
    --desc:    var(--vscode-descriptionForeground);
    --emb-bg:  rgba(0,120,60,0.12);
    --emb-btn: #2a7a45;
    --emb-btn-ho: #35994f;
    --kill-btn: #7a2a2a;
    --kill-btn-ho: #9c3535;
  }
  * { box-sizing: border-box; }
  body { font-family: var(--vscode-font-family); font-size: 13px;
         color: var(--fg); background: var(--bg); padding: 8px; margin: 0; }
  #toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
  #search  { flex: 1; padding: 4px 8px;
             background: var(--input-bg); color: var(--input-fg);
             border: 1px solid var(--input-br); }
  #count   { font-size: 11px; color: var(--desc); white-space: nowrap; }
  table    { width: 100%; border-collapse: collapse; }
  th { text-align: left; padding: 5px 8px;
       background: var(--header); position: sticky; top: 0; z-index: 1; }
  td { padding: 3px 8px; border-bottom: 1px solid var(--border); vertical-align: middle; }
  td.path    { font-size: 11px; color: var(--desc); max-width: 200px;
               overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  td.actions { white-space: nowrap; }
  tr.row-embedded { background: var(--emb-bg); }
  .dot-embedded   { color: #3cb371; margin-right: 5px; font-size: 10px; }
  button { border: none; padding: 2px 9px; cursor: pointer; border-radius: 2px;
           font-size: 12px; margin-right: 3px; }
  .btn-embed  { background: var(--emb-btn);  color: #fff; }
  .btn-embed:hover  { background: var(--emb-btn-ho); }
  .btn-detach { background: #2a5a7a; color: #fff; }
  .btn-detach:hover { background: #357090; }
  .btn-kill   { background: var(--kill-btn); color: #fff; }
  .btn-kill:hover   { background: var(--kill-btn-ho); }
  .btn-refresh{ background: var(--btn-bg); color: var(--btn-fg); }
  .btn-refresh:hover{ background: var(--btn-ho); }
</style></head><body>
<div id="toolbar">
  <input id="search" type="text" placeholder="Filter by name or PID …" oninput="filterTable()">
  <button class="btn-refresh" onclick="refresh()" title="Refresh">↻ Refresh</button>
  <span id="count">${procs.length} processes  ·  ${embedded.size} embedded</span>
</div>
<table>
  <thead><tr>
    <th>Name</th><th>PID</th><th>CPU%</th><th>MEM MB</th><th>Path</th><th>Actions</th>
  </tr></thead>
  <tbody id="tbody">${rows}</tbody>
</table>
<script>
  const vscode = acquireVsCodeApi();
  function refresh(){ vscode.postMessage({command:'refresh'}); }
  function kill(pid){
    if(!confirm('Kill PID ' + pid + '?')) return;
    vscode.postMessage({command:'kill', pid});
  }
  function embed(pid, name){
    vscode.postMessage({command:'embed', pid, name});
  }
  function detach(pid){
    vscode.postMessage({command:'detach', pid});
  }
  function filterTable(){
    const q = document.getElementById('search').value.toLowerCase();
    let n = 0;
    document.querySelectorAll('#tbody tr').forEach(r => {
      const show = r.textContent.toLowerCase().includes(q);
      r.style.display = show ? '' : 'none';
      if(show) n++;
    });
    document.getElementById('count').textContent =
      n + ' processes shown';
  }
</script></body></html>`;
}

function esc(s: string): string {
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
            .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
