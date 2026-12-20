import { stat } from 'node:fs/promises';
import path from 'node:path';

// Never take an executable path or command line from the renderer or the subscription.
export async function findCiscoClient(env = process.env): Promise<string | undefined> {
  const roots = new Set([env['ProgramFiles(x86)'], env.ProgramFiles]);
  for (const relative of ['Cisco Secure Client/UI/csc_ui.exe', 'Cisco AnyConnect Secure Mobility Client/vpnui.exe']) {
    for (const root of roots) {
      if (!root || !path.isAbsolute(root)) continue;
      const file = path.join(root, 'Cisco', relative);
      if (
        await stat(file).then(
          (info) => info.isFile(),
          () => false,
        )
      )
        return file;
    }
  }
}
