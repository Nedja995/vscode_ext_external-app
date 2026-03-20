/**
 * processManager.ts
 * Windows-only: queries running processes via PowerShell Get-Process.
 * Returns structured data usable by TreeView and WebviewPanel.
 */
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface ProcessInfo {
  pid: number;
  name: string;
  cpu: string;   // % rounded to 1 decimal
  mem: string;   // Working Set in MB, rounded to 1 decimal
  path?: string;
}

const PS_SCRIPT = `
Get-Process | Select-Object Id, Name,
  @{N='CPU';E={[math]::Round($_.CPU,1)}},
  @{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}},
  @{N='Path';E={try{$_.MainModule.FileName}catch{''}}} |
  ConvertTo-Json -Compress
`.trim();

export async function listProcesses(): Promise<ProcessInfo[]> {
  try {
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT,
    ], { timeout: 10_000 });

    const raw: Array<{
      Id: number; Name: string; CPU: number | null;
      MemMB: number | null; Path: string | null;
    }> = JSON.parse(stdout.trim());

    return raw.map(p => ({
      pid:  p.Id,
      name: p.Name,
      cpu:  String(p.CPU ?? 0),
      mem:  String(p.MemMB ?? 0),
      path: p.Path ?? undefined,
    })).sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    console.error('[ExternalApp] listProcesses error:', err);
    return [];
  }
}
export async function killProcess(pid: number): Promise<void> {
  try {
    await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Stop-Process -Id ${pid} -Force`,
    ], { timeout: 8_000 });
  } catch (err) {
    console.error(`[ExternalApp] killProcess(${pid}) error:`, err);
    throw err;
  }
}
