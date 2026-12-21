import { stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import type { CiscoStatus } from '../shared/contracts';
import { runCommand } from './vpn-backends';
import { powerShellArgs } from './vpn-killswitch';

// Never take an executable path or command line from the renderer or the subscription.
export async function findCiscoClient(env = process.env): Promise<string | undefined> {
  return findCiscoFile(['Cisco Secure Client/UI/csc_ui.exe', 'Cisco AnyConnect Secure Mobility Client/vpnui.exe'], env);
}

async function findCiscoFile(files: string[], env: NodeJS.ProcessEnv) {
  const roots = new Set([env['ProgramFiles(x86)'], env.ProgramFiles]);
  for (const relative of files) {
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

// vpncli accepts a gateway and an optional group. Never pass a command line, URL credentials or CLI flags.
export function ciscoGateway(host?: string): string {
  const gateway = typeof host === 'string' ? host.trim().replace(/^https:\/\//i, '') : '';
  const match = /^([a-z0-9.-]{1,253})(?::([0-9]{1,5}))?(?:\/([a-z0-9_-][a-z0-9._-]{0,127})?)?$/i.exec(gateway);
  if (
    !match ||
    match[1].split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
    (/^[\d.]+$/.test(match[1]) && !isIP(match[1])) ||
    (match[2] && (+match[2] < 1 || +match[2] > 65535))
  )
    throw new Error('Укажите адрес сервера Cisco, например vpn.example.com:443/group.');
  return gateway.replace(/\/$/, '');
}

// No redirected stdin for login. Cisco's own console handles passwords, certificates and MFA.
const command = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$cli = $env:FKB_CISCO
$sig = Get-AuthenticodeSignature -LiteralPath $cli
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -notin @('Cisco Systems, Inc.', 'Cisco Systems, Inc')) { exit 10 }
if ($env:FKB_CISCO_ACTION -eq 'connect') {
  Start-Process -FilePath $cli -WorkingDirectory (Split-Path -Parent $cli) -ArgumentList @('connect', $env:FKB_CISCO_GATEWAY) -WindowStyle Normal
  exit 0
}
if ($env:FKB_CISCO_ACTION -eq 'disconnect') {
  & $cli disconnect | Out-Null
  if ($LASTEXITCODE -ne 0) { exit 11 }
}
$adapters = @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
  $_.OperationalStatus -eq 'Up' -and $_.Description -match '^Cisco (AnyConnect|Secure Client).*Virtual (Miniport )?Adapter\b'
})
if ($adapters.Count -ne 1) { exit 0 }
$states = @(& $cli state | Where-Object { $_ -match '^\s*(>>\s*)?state:' })
if ($LASTEXITCODE -ne 0) { exit 12 }
if (!$states.Count -or $states[-1] -notmatch 'state:\s*Connected\s*$') { exit 0 }
$ips = @($adapters[0].GetIPProperties().UnicastAddresses | Where-Object { $_.DuplicateAddressDetectionState -eq 'Preferred' } | ForEach-Object { $_.Address.ToString() })
$result=@{adapter=$adapters[0].Name; addresses=$ips}
if ($env:FKB_CISCO_POLICY -eq 'yes') {
  & $cli stats | ForEach-Object {
    if ($_ -match '^\s*Tunnel Mode \(IPv([46])\):\s*([a-zA-Z ]{1,40})\s*$') {
      $result['ipv'+$Matches[1]+'Mode']=$Matches[2].Trim()
    }
  }
}
$result | ConvertTo-Json -Compress
`;

const offline = (message: string, installed = true): CiscoStatus => ({
  installed,
  connected: false,
  addresses: [],
  message,
});

export function ciscoResult(code: number | null, output: string): CiscoStatus {
  if (code === 10) return offline('Не удалось подтвердить подпись Cisco vpncli.exe.', false);
  if (code === 11) return offline('Cisco не подтвердил отключение. Проверьте состояние в клиенте Cisco.');
  if (code !== 0) return offline('Не удалось выполнить команду Cisco.');
  if (!output) return offline('Нет активного туннеля Cisco.');
  try {
    const { adapter, addresses, ipv4Mode, ipv6Mode } = JSON.parse(output);
    const usable = addresses.filter(
      (ip: string) => isIP(ip) && !/^(?:0\.|127\.|169\.254\.|::(?:1)?$|fe[89ab]|ff|::ffff:)/i.test(ip),
    );
    if (typeof adapter === 'string' && adapter && usable.length)
      return { installed: true, connected: true, adapter, addresses: usable, ipv4Mode, ipv6Mode };
  } catch {
    return offline('Не удалось прочитать состояние Cisco.');
  }
  return offline('Адаптер Cisco не получил IP-адрес.');
}

async function runCisco(
  action: 'state' | 'connect' | 'disconnect',
  gateway = '',
  policy = false,
): Promise<CiscoStatus> {
  const cli = await findCiscoFile(
    ['Cisco Secure Client/vpncli.exe', 'Cisco AnyConnect Secure Mobility Client/vpncli.exe'],
    process.env,
  );
  if (!cli || !process.env.SystemRoot) return offline('Установите Cisco Secure Client с модулем VPN.', false);
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { code, output } = await runCommand(powershell, powerShellArgs(command), 15000, {
    FKB_CISCO: cli,
    FKB_CISCO_ACTION: action,
    FKB_CISCO_POLICY: policy ? 'yes' : 'no',
    FKB_CISCO_GATEWAY: gateway,
  });
  if (action === 'connect' && code === 0) return offline('Завершите вход в окне Cisco.');
  return ciscoResult(code, output);
}

export async function ciscoStatus(policy = false): Promise<CiscoStatus> {
  return runCisco('state', '', policy);
}

export async function ciscoAction(action: 'connect' | 'disconnect', host?: string): Promise<CiscoStatus> {
  if (action === 'connect') return runCisco(action, ciscoGateway(host));
  if (action === 'disconnect') return runCisco(action);
  throw new Error('Неизвестная команда Cisco.');
}
