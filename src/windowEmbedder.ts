/**
 * windowEmbedder.ts
 * Win32 SetParent-based window embedder for the ExternalApp VSCode extension.
 *
 * Architecture:
 *   Extension (TypeScript) ──stdin/stdout JSON──▶ embedHelper.ps1 (PowerShell)
 *                                                      │
 *                                                Win32 user32.dll
 *                                                      │
 *                                            ┌─────────────────────┐
 *                                            │  Container HWND     │  ← new top-level window
 *                                            │  (borderless,       │
 *                                            │   WS_EX_TOPMOST)    │
 *                                            │  ┌───────────────┐  │
 *                                            │  │  Target HWND  │  │  ← external app reparented
 *                                            │  └───────────────┘  │
 *                                            └─────────────────────┘
 *
 * Windows-only / unsecured.  Marked explicitly in all exposed APIs.
 */
import * as vscode from 'vscode';
import * as path   from 'path';
import { spawn, ChildProcess } from 'child_process';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface EmbedState {
  pid:           number;
  name:          string;
  hwnd?:         number;   // target window HWND (decimal)
  containerHwnd?: number;  // container window HWND (decimal)
  helper:        ChildProcess;
  panel:         vscode.WebviewPanel;
}

// ── State store ──────────────────────────────────────────────────────────────

const _embedded = new Map<number, EmbedState>();

export function isEmbedded(pid: number): boolean {
  return _embedded.has(pid);
}

export function getEmbeddedPids(): number[] {
  return [..._embedded.keys()];
}

export function getEmbedState(pid: number): EmbedState | undefined {
  return _embedded.get(pid);
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Embed the main window of `pid` into a Win32 container and open a VSCode
 * WebviewPanel as an information/control surface.
 * Windows-only.
 */
export function embedWindow(
  extensionUri: vscode.Uri,
  pid:          number,
  name:         string,
): void {
  if (_embedded.has(pid)) {
    // Already embedded — just reveal its panel
    _embedded.get(pid)!.panel.reveal();
    return;
  }

  // ── Create info panel ───────────────────────────────────────────────────
  const panel = vscode.window.createWebviewPanel(
    `embeddedApp_${pid}`,
    `⬢ ${name}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  panel.webview.html = buildLoadingHtml(name, pid);

  // ── Spawn PowerShell helper ─────────────────────────────────────────────
  const helperPath = path.join(extensionUri.fsPath, 'media', 'embedHelper.ps1');
  const helper = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', helperPath,
    '-TargetPid', String(pid),
  ], { stdio: ['pipe', 'pipe', 'pipe'] });

  const state: EmbedState = { pid, name, helper, panel };
  _embedded.set(pid, state);

  // ── Handle helper stdout ────────────────────────────────────────────────
  let buffer = '';
  helper.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';       // keep last incomplete line
    for (const line of lines) {
      _handleHelperMessage(state, line.trim());
    }
  });

  helper.stderr?.on('data', (chunk: Buffer) => {
    console.error(`[embedHelper PID ${pid}]`, chunk.toString().trim());
  });

  helper.on('exit', (code) => {
    console.log(`[embedHelper PID ${pid}] exited with code ${code}`);
    _cleanupEmbed(pid);
  });

  // ── Handle webview → extension messages ────────────────────────────────
  panel.webview.onDidReceiveMessage((msg: { command: string; w?: number; h?: number }) => {
    switch (msg.command) {
      case 'detach': detachWindow(pid); break;
      case 'focus':  _sendToHelper(state, { cmd: 'focus' }); break;
      case 'resize':
        if (msg.w && msg.h) { _sendToHelper(state, { cmd: 'resize', w: msg.w, h: msg.h }); }
        break;
    }
  });

  panel.onDidDispose(() => {
    // Panel closed by user — detach cleanly
    detachWindow(pid);
  });
}

/**
 * Restore the external window and clean up the container.
 * Windows-only.
 */
export function detachWindow(pid: number): void {
  const state = _embedded.get(pid);
  if (!state) { return; }

  // Ask helper to restore styles and reparent back, then it will exit
  _sendToHelper(state, { cmd: 'detach' });

  // Give helper 600 ms to clean up gracefully before forcing kill
  setTimeout(() => {
    try { state.helper.kill(); } catch { /* already dead */ }
  }, 600);

  try { state.panel.dispose(); } catch { /* already disposed */ }
  _embedded.delete(pid);
}

/**
 * Detach all currently embedded windows (called on extension deactivate).
 */
export function detachAll(): void {
  for (const pid of [..._embedded.keys()]) {
    detachWindow(pid);
  }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function _sendToHelper(state: EmbedState, msg: object): void {
  try {
    state.helper.stdin?.write(JSON.stringify(msg) + '\n');
  } catch (e) {
    console.error('[windowEmbedder] stdin write error:', e);
  }
}

function _handleHelperMessage(state: EmbedState, line: string): void {
  if (!line) { return; }
  let msg: { type: string; hwnd?: number; containerHwnd?: number; message?: string };
  try {
    msg = JSON.parse(line);
  } catch {
    console.log(`[embedHelper stdout] ${line}`);
    return;
  }

  switch (msg.type) {
    case 'ready': {
      state.hwnd          = msg.hwnd;
      state.containerHwnd = msg.containerHwnd;
      state.panel.webview.html = buildActiveHtml(state.name, state.pid, msg.hwnd!, msg.containerHwnd!);
      vscode.window.showInformationMessage(
        `⬢ Embedded "${state.name}" — HWND 0x${msg.hwnd!.toString(16).toUpperCase()}`,
      );
      break;
    }
    case 'detached': {
      // Helper completed clean detach — just delete from map
      _embedded.delete(state.pid);
      break;
    }
    case 'error': {
      state.panel.webview.html = buildErrorHtml(state.name, state.pid, msg.message ?? 'Unknown error');
      vscode.window.showWarningMessage(`⚠️ Embed failed for "${state.name}": ${msg.message}`);
      _embedded.delete(state.pid);
      break;
    }
    case 'closed': {
      // Target process closed its window
      vscode.window.showInformationMessage(`"${state.name}" window was closed.`);
      _cleanupEmbed(state.pid);
      break;
    }
  }
}

function _cleanupEmbed(pid: number): void {
  const state = _embedded.get(pid);
  if (!state) { return; }
  try { state.helper.kill(); }   catch { /* ignore */ }
  try { state.panel.dispose(); } catch { /* ignore */ }
  _embedded.delete(pid);
}

// ── HTML builders ─────────────────────────────────────────────────────────────

function buildLoadingHtml(name: string, pid: number): string {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<style>
  body{display:flex;flex-direction:column;align-items:center;justify-content:center;
       height:100vh;margin:0;font-family:var(--vscode-font-family);
       color:var(--vscode-foreground);background:var(--vscode-editor-background);}
  .spinner{width:36px;height:36px;border:3px solid rgba(255,255,255,.1);
           border-top-color:var(--vscode-button-background);border-radius:50%;
           animation:spin .8s linear infinite;}
  @keyframes spin{to{transform:rotate(360deg)}}
  p{margin:12px 0 4px;font-size:14px;}
  small{opacity:.5;font-size:11px;}
</style></head><body>
<div class="spinner"></div>
<p>Embedding <strong>${h(name)}</strong></p>
<small>PID ${pid} · Searching for window handle…</small>
</body></html>`;
}

export function buildActiveHtml(
  name: string, pid: number, hwnd: number, containerHwnd: number,
): string {
  const hwndHex      = '0x' + hwnd.toString(16).toUpperCase();
  const cHwndHex     = '0x' + containerHwnd.toString(16).toUpperCase();
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';">
<style>
  *{box-sizing:border-box}
  body{display:flex;flex-direction:column;height:100vh;margin:0;
       font-family:var(--vscode-font-family);color:var(--vscode-foreground);
       background:var(--vscode-editor-background);}
  .toolbar{display:flex;gap:8px;padding:5px 10px;align-items:center;
            background:var(--vscode-editorGroupHeader-tabsBackground);
            border-bottom:1px solid var(--vscode-editorGroup-border);flex-shrink:0;}
  .label{flex:1;font-size:12px;}
  .mono{font-family:monospace;font-size:10px;opacity:.5;margin-left:4px;}
  button{padding:2px 10px;border:none;border-radius:2px;cursor:pointer;font-size:12px;
         background:var(--vscode-button-background);color:var(--vscode-button-foreground);}
  button:hover{background:var(--vscode-button-hoverBackground);}
  .btn-detach{background:#7a2a2a;}
  .btn-detach:hover{background:#9c3535;}
  .content{flex:1;display:flex;flex-direction:column;align-items:center;
            justify-content:center;gap:10px;padding:24px;text-align:center;opacity:.75;}
  .icon{font-size:44px;line-height:1;}
  h3{margin:0;font-size:15px;font-weight:600;}
  .info-grid{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;
             font-size:11px;text-align:left;opacity:.7;margin-top:6px;}
  .info-grid b{opacity:.5;text-align:right;}
  .hint{font-size:11px;opacity:.45;margin-top:8px;line-height:1.6;}
</style></head><body>
<div class="toolbar">
  <span class="label">⬢ <strong>${h(name)}</strong> is embedded</span>
  <button onclick="focusApp()">⌖ Focus</button>
  <button class="btn-detach" onclick="detachApp()">⬡ Detach</button>
</div>
<div class="content">
  <div class="icon">✅</div>
  <h3>${h(name)}</h3>
  <div class="info-grid">
    <b>PID</b>       <span>${pid}</span>
    <b>Target HWND</b>    <span class="mono">${hwndHex}</span>
    <b>Container HWND</b> <span class="mono">${cHwndHex}</span>
  </div>
  <p class="hint">
    The window is embedded in a borderless companion overlay.<br>
    It stays on top of VSCode. Use <strong>Focus</strong> to bring it forward,<br>
    or <strong>Detach</strong> to restore it as a standalone window.
  </p>
</div>
<script>
  const vscode = acquireVsCodeApi();
  function detachApp(){ vscode.postMessage({command:'detach'}); }
  function focusApp() { vscode.postMessage({command:'focus'}); }
  window.addEventListener('resize', () => {
    vscode.postMessage({command:'resize', w:window.innerWidth, h:window.innerHeight});
  });
</script></body></html>`;
}

function buildErrorHtml(name: string, pid: number, message: string): string {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<style>
  body{display:flex;flex-direction:column;align-items:center;justify-content:center;
       height:100vh;margin:0;font-family:var(--vscode-font-family);
       color:var(--vscode-foreground);background:var(--vscode-editor-background);}
  .icon{font-size:44px;}
  .err{color:#cc4444;margin:10px 0 4px;font-weight:600;}
  p{opacity:.6;font-size:12px;text-align:center;max-width:320px;line-height:1.5;}
</style></head><body>
<div class="icon">⚠️</div>
<div class="err">Embedding failed</div>
<p><strong>${h(name)}</strong> (PID ${pid})</p>
<p>${h(message)}</p>
<p style="opacity:.4;font-size:11px;">
  Ensure the app has a visible, non-minimised window.<br>
  Minimised or hidden windows cannot be reparented.
</p>
</body></html>`;
}

function h(s: string | undefined): string {
  return (s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
