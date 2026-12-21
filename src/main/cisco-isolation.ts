import { spawn } from 'node:child_process';
import path from 'node:path';
import type { CiscoIsolationState, CiscoStatus } from '../shared/contracts';
import { powerShellArgs } from './vpn-killswitch';
import { filterSource } from './cisco-filter';

export const helperScript = String.raw`
$ErrorActionPreference='Stop'
$env:PSModulePath="$PSHOME\Modules"
Add-Type -TypeDefinition @'
${filterSource}
'@
$inputData=[Console]::ReadLine() | ConvertFrom-Json
[CiscoFilter]::Run($inputData.adapter,[string[]]$inputData.files,$false,$false)
`;

interface Session {
  stop(): void;
  alive(): boolean;
}
function launch(adapter: string, files: readonly string[]): Promise<Session> {
  return new Promise((resolve, reject) => {
    const exe = path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(exe, powerShellArgs(helperScript), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let alive = true;
    const stop = () => {
      alive = false;
      child.stdin.end();
      child.kill();
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error('timeout'));
    }, 15000);
    const failed = () => {
      clearTimeout(timer);
      alive = false;
      reject(new Error('WFP unavailable'));
    };
    child.once('error', failed);
    child.once('exit', failed);
    child.stdin.on('error', failed);
    let reply = '';
    child.stdout.on('data', (data) => {
      reply += String(data);
      if (reply.trim() === 'ready') {
        clearTimeout(timer);
        resolve({ stop, alive: () => alive });
      }
    });
    child.stdin.write(
      JSON.stringify({ adapter, files }).replace(
        /[\u0080-\uffff]/g,
        (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
      ) + '\n',
    );
  });
}

// Calls are serialized by VpnManager. Replace filters only after a successful transaction.
export class CiscoIsolation {
  private session?: Session;
  private key = '';
  private message?: string;
  constructor(private start = launch) {}
  state(): CiscoIsolationState {
    const active = !!this.session?.alive() && !this.message;
    return {
      enabled: !!this.session,
      active,
      message: this.message ?? (this.session && !active ? 'Фильтр Cisco остановлен. Повторите проверку.' : undefined),
    };
  }
  stop() {
    this.session?.stop();
    this.session = undefined;
    this.key = '';
    this.message = undefined;
    return this.state();
  }
  async apply(status: CiscoStatus, files: readonly string[]): Promise<CiscoIsolationState> {
    if (!files.length) return this.stop();
    if (!status.connected || !status.adapter) {
      this.message = 'Нет подтверждённого подключения Cisco.';
      return this.state();
    }
    const key = JSON.stringify([status.adapter, status.addresses, files]);
    if (key !== this.key || !this.session?.alive() || this.message) {
      try {
        const next = await this.start(status.adapter, files);
        this.session?.stop();
        this.session = next;
        this.key = key;
      } catch {
        this.message =
          'Не удалось установить фильтр Windows. Проверьте права администратора и пути программ. Изоляция не подтверждена.';
        return this.state();
      }
    }
    this.message = undefined;
    return this.state();
  }
}
