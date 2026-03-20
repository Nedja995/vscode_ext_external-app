/**
 * appLauncher.ts
 * Detaches an external process so it outlives the extension host.
 */
import { spawn } from 'child_process';
import * as vscode from 'vscode';

export async function launchExternalApp(exe: string): Promise<void> {
  try {
    const child = spawn(exe, [], {
      detached: true,
      shell: true,
      stdio: 'ignore',
    });
    child.unref();
    vscode.window.showInformationMessage(`Launched: ${exe}  (PID ${child.pid})`);
  } catch (err) {
    vscode.window.showErrorMessage(`Failed to launch "${exe}": ${String(err)}`);
  }
}
