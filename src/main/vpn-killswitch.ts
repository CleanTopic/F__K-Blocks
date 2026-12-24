import { complementRanges, familyOf } from '../vpn/ip-ranges';
import { appKey, normalizeAppPath } from '../shared/vpn';

/** Name of the firewall rule group; every rule of the kill switch belongs to it and nothing else does. */
export const KILLSWITCH_GROUP = 'FKB-VPN-KillSwitch';

/**
 * Where a selected program may still talk without the tunnel: loopback, private and link-local networks, multicast.
 * Everything else is "the internet" and is blocked unless the connection leaves from the tunnel's own address.
 */
const LOCAL_ONLY = {
  4: [
    '127.0.0.0/8',
    '10.0.0.0/8',
    '172.16.0.0/12',
    '192.168.0.0/16',
    '169.254.0.0/16',
    '224.0.0.0/4',
    '255.255.255.255',
  ],
  6: ['::1', 'fc00::/7', 'fe80::/10', 'ff00::/8'],
} as const;

/** Plain DNS and DNS-over-TLS (and QUIC): the ports on which a name leaves the machine in a form the network can read. */
export const DNS_PORTS = ['53', '853'] as const;

export interface KillSwitchPlan {
  group: string;
  programs: string[];
  /**
   * Strict DNS: besides the programs, no program may send a query to a DNS port unless its source address is the
   * tunnel's. The DNS Client service asks on behalf of every program, so a rule per program cannot catch it.
   */
  strictDns: boolean;
  dnsPorts: string[];
  dnsRemote4: string[];
  dnsRemote6: string[];
  /** Block IPv4 connections of the programs whose source address is in `local4` and whose target is in `remote4`. */
  local4: string[];
  remote4: string[];
  local6: string[];
  remote6: string[];
}

/**
 * A program is cut off from the internet unless the connection leaves with the tunnel adapter's own address as its
 * source: that is what the stack picks when the route goes through the tunnel, and it does not depend on which
 * adapters exist, so a network adapter that appears later cannot become a leak. `tunnelAddresses` are the tunnel's
 * own addresses ("172.19.0.1", "10.8.0.2/32"); programs are validated again here because the result goes to PowerShell.
 */
export function buildKillSwitchPlan(
  programs: readonly string[],
  tunnelAddresses: readonly string[],
  strictDns = false,
): KillSwitchPlan {
  const checked = checkedPrograms(programs);
  const own = (family: 4 | 6) =>
    tunnelAddresses.filter((address) => familyOf(address) === family).map((address) => address.split('/')[0]);
  return {
    group: KILLSWITCH_GROUP,
    programs: checked,
    strictDns,
    dnsPorts: [...DNS_PORTS],
    // Everything but loopback: a router at 192.168.0.1 forwards the query to the provider just the same.
    dnsRemote4: complementRanges(['127.0.0.0/8'], 4),
    dnsRemote6: complementRanges(['::1'], 6),
    local4: complementRanges(own(4), 4),
    remote4: complementRanges(LOCAL_ONLY[4], 4),
    local6: complementRanges(own(6), 6),
    remote6: complementRanges(LOCAL_ONLY[6], 6),
  };
}

function checkedPrograms(programs: readonly string[]): string[] {
  const seen = new Set<string>();
  const checked: string[] = [];
  for (const program of programs) {
    const result = normalizeAppPath(program);
    if (!result.ok) throw new TypeError(result.message);
    if (!seen.has(appKey(result.path))) {
      seen.add(appKey(result.path));
      checked.push(result.path);
    }
  }
  if (!checked.length) throw new TypeError('Нет программ для блокировки.');
  return checked;
}

// The scripts are constants: the plan reaches them as JSON in the FKB_KILLSWITCH environment variable, never as text.
// A missing group is normal on first use; access and provider errors must not be mistaken for an empty group.
const READ_RULES = `
$ErrorActionPreference = 'Stop'
function Get-SandboxRules {
  try { Get-NetFirewallRule -Group '${KILLSWITCH_GROUP}' -ErrorAction Stop }
  catch { if ($_.FullyQualifiedErrorId -notlike 'CmdletizationQuery_NotFound_RuleGroup,*') { throw } }
}
`;
// New rules are created before the old ones are removed, so re-applying never opens a gap.
export const APPLY_SCRIPT = `
${READ_RULES}
$c = $env:FKB_KILLSWITCH | ConvertFrom-Json
$profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
if (!$profiles.Count -or ($profiles | Where-Object { $_.Enabled -eq 'False' })) { Write-Output 'firewall-off'; exit 3 }
if ($profiles | Where-Object { $_.AllowLocalFirewallRules -eq 'False' }) { Write-Output 'policy-blocked'; exit 4 }
$old = @(Get-SandboxRules)
$prefix = 'FKB-' + [guid]::NewGuid().ToString()
$i = 0
try {
  foreach ($p in $c.programs) {
    $i++
    $n = Split-Path -Leaf $p
    New-NetFirewallRule -Name "$prefix-$i-v4" -DisplayName "F__K Blocks VPN kill switch (IPv4): $n" -Group $c.group -Direction Outbound -Action Block -Program $p -Profile Any -LocalAddress $c.local4 -RemoteAddress $c.remote4 | Out-Null
    New-NetFirewallRule -Name "$prefix-$i-v6" -DisplayName "F__K Blocks VPN kill switch (IPv6): $n" -Group $c.group -Direction Outbound -Action Block -Program $p -Profile Any -LocalAddress $c.local6 -RemoteAddress $c.remote6 | Out-Null
  }
  $expected = 2 * $i
  if ($c.strictDns) {
    foreach ($proto in 'UDP', 'TCP') {
      New-NetFirewallRule -Name "$prefix-dns-$proto-v4" -DisplayName "F__K Blocks VPN kill switch (DNS $proto, IPv4)" -Group $c.group -Direction Outbound -Action Block -Protocol $proto -RemotePort $c.dnsPorts -Profile Any -LocalAddress $c.local4 -RemoteAddress $c.dnsRemote4 | Out-Null
      New-NetFirewallRule -Name "$prefix-dns-$proto-v6" -DisplayName "F__K Blocks VPN kill switch (DNS $proto, IPv6)" -Group $c.group -Direction Outbound -Action Block -Protocol $proto -RemotePort $c.dnsPorts -Profile Any -LocalAddress $c.local6 -RemoteAddress $c.dnsRemote6 | Out-Null
      $expected += 2
    }
  }
  $active = @(Get-NetFirewallRule -PolicyStore ActiveStore -Group $c.group | Where-Object {
    $_.Name -like "$prefix-*" -and $_.Enabled -eq 'True' -and $_.Direction -eq 'Outbound' -and $_.Action -eq 'Block'
  })
  if ($active.Count -ne $expected) { throw 'incomplete rules' }
} catch {
  Get-SandboxRules | Where-Object { $_.Name -like "$prefix-*" } | Remove-NetFirewallRule
  throw
}
if ($old.Count) { $old | Remove-NetFirewallRule }
`;
export const CLEAR_SCRIPT = `
${READ_RULES}
Get-SandboxRules | Remove-NetFirewallRule
`;
// Keep both per-program blocks, including when a previous run left several generations of rules.
export const CLEAR_DNS_SCRIPT = String.raw`
${READ_RULES}
function Get-SandboxDnsRules {
  Get-SandboxRules | Where-Object { $_.Name -match '^FKB-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-dns-(UDP|TCP)-v[46]$' }
}
$dns = @(Get-SandboxDnsRules)
if ($dns.Count) {
  $dns | Remove-NetFirewallRule -ErrorAction Stop
  if (Get-SandboxDnsRules) { throw 'DNS rules remain' }
}
`;
export const QUERY_SCRIPT = `
${READ_RULES}
if (Get-SandboxRules) { Write-Output 'present' } else { Write-Output 'absent' }
`;

interface CloseRequest {
  programs: string[];
  self: string;
  resources: string;
  droppedAt: number;
}

// Only ask interactive applications that were already running at the drop. They may refuse or prompt to save.
export const CLOSE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$c = $env:FKB_KILLSWITCH | ConvertFrom-Json
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$cmp = [StringComparison]::OrdinalIgnoreCase
$targets = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($path in $c.programs) {
  if ($path.Equals($c.self, $cmp) -or $path.StartsWith($c.resources + '\', $cmp)) { continue }
  if ($path.StartsWith([Environment]::GetFolderPath('Windows') + '\', $cmp)) { continue }
  [void]$targets.Add($path)
}
foreach ($p in (Get-Process)) {
  try {
    if ($p.SessionId -ne $session -or $p.Id -eq $PID) { continue }
    if (!$targets.Contains($p.MainModule.FileName) -or $p.MainWindowHandle -eq [IntPtr]::Zero) { continue }
    if (([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() -gt $c.droppedAt) { continue }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)"
    $owner = Invoke-CimMethod -InputObject $proc -MethodName GetOwnerSid
    if ($owner.Sid -ne $sid -or $p.HasExited) { continue }
    [void]$p.CloseMainWindow()
  } catch { continue }
}
`;

/** Runs one of the scripts above; `data` goes to the script through the environment. */
export type ScriptRunner = (
  script: string,
  data?: KillSwitchPlan | CloseRequest,
) => Promise<{ code: number | null; output: string }>;

export function powerShellArgs(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ];
}

/** Windows Firewall block rules for the programs that must only use the VPN. They persist until `clear()`. */
export class VpnKillSwitch {
  constructor(
    private readonly run: ScriptRunner,
    private readonly group: typeof KILLSWITCH_GROUP | 'FKB-Cisco-Only' = KILLSWITCH_GROUP,
  ) {}
  private script(source: string): string {
    return source.replaceAll(KILLSWITCH_GROUP, this.group);
  }

  async requestClose(programs: readonly string[]): Promise<void> {
    await this.run(CLOSE_SCRIPT, {
      programs: checkedPrograms(programs),
      self: process.execPath,
      resources: process.resourcesPath,
      droppedAt: Date.now(),
    });
  }

  async apply(
    programs: readonly string[],
    tunnelAddresses: readonly string[],
    options: { strictDns?: boolean } = {},
  ): Promise<void> {
    // The Cisco guard keeps the corporate DNS working: strict DNS belongs to the VLESS sandbox only.
    const plan = buildKillSwitchPlan(
      programs,
      tunnelAddresses,
      options.strictDns === true && this.group === KILLSWITCH_GROUP,
    );
    if (this.group === 'FKB-Cisco-Only') {
      plan.group = this.group;
      // Corporate destinations are often private. Only loopback is exempt.
      plan.remote4 = complementRanges(['127.0.0.0/8'], 4);
      plan.remote6 = complementRanges(['::1'], 6);
    }
    const result = await this.run(this.script(APPLY_SCRIPT), plan);
    if (result.output.includes('firewall-off'))
      throw new Error('Брандмауэр Windows выключен: kill switch не сработает. Включите его или отключите kill switch.');
    if (result.output.includes('policy-blocked'))
      throw new Error('Политика Windows запрещает локальные правила брандмауэра для sandbox.');
    if (result.code !== 0) throw new Error('Не удалось создать правила брандмауэра для kill switch.');
  }

  async clear(): Promise<void> {
    if ((await this.run(this.script(CLEAR_SCRIPT))).code !== 0)
      throw new Error('Не удалось снять блокировку брандмауэра.');
  }

  async clearDns(): Promise<void> {
    if (this.group !== KILLSWITCH_GROUP) return;
    if ((await this.run(CLEAR_DNS_SCRIPT)).code !== 0)
      throw new Error('Не удалось снять блокировку DNS в брандмауэре Windows.');
  }

  /** Whether rules of the group exist (they survive a crash of the app, so this is asked at startup). */
  async isActive(): Promise<boolean> {
    const result = await this.run(this.script(QUERY_SCRIPT));
    return result.code === 0 && result.output.includes('present');
  }
}
