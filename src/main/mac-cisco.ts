import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { CiscoStatus } from '../shared/contracts';
import { runCommand } from './vpn-backends';

const apps = [
  '/Applications/Cisco/Cisco Secure Client.app',
  '/Applications/Cisco/Cisco AnyConnect Secure Mobility Client.app',
];
const clients = ['/opt/cisco/secureclient/bin/vpn', '/opt/cisco/anyconnect/bin/vpn'];

async function signedPath(paths: string[], identifier: string) {
  const requirement = `anchor apple generic and certificate leaf[subject.OU] = "DE8Y96K9QP" and identifier "${identifier}"`;
  for (const path of paths) {
    const result = await runCommand('/usr/bin/codesign', ['--verify', '-R=' + requirement, path], 5000);
    if (result.code === 0) return path;
  }
}

export const macCiscoClient = {
  installed: async () => !!(await signedPath(apps, 'com.cisco.anyconnect.gui')),
  async open() {
    const app = await signedPath(apps, 'com.cisco.anyconnect.gui');
    return !!app && (await runCommand('/usr/bin/open', [app], 5000)).code === 0;
  },
};

function canonical(address: string) {
  return isIP(address) === 6 && !address.includes('%') ? new URL(`http://[${address}]/`).hostname : address;
}

export async function macCiscoStatus(): Promise<CiscoStatus> {
  const cli = await signedPath(clients, 'vpn');
  const offline: CiscoStatus = { installed: !!cli, connected: false, addresses: [] };
  if (!cli) return { ...offline, message: 'Не найден подписанный клиент Cisco с модулем VPN.' };
  const { code, output } = await runCommand(cli, ['stats'], 5000, { LC_ALL: 'C' });
  if (code !== 0) return { ...offline, message: 'Не удалось прочитать состояние Cisco.' };
  if (!/^\s*Connection State:\s*Connected\s*$/im.test(output))
    return { ...offline, message: 'Нет активного туннеля Cisco.' };

  // An unrelated VPN can own the default route. Only trust the client IP reported by Cisco.
  const addresses = Array.from(
    output.matchAll(/^\s*Client Address \(IPv[46]\):[ \t]*(\S+)\s*$/gim),
    (m) => m[1],
  ).filter((ip) => isIP(ip) && !/^(?:0\.|127\.|169\.254\.|::(?:1)?$|fe[89ab]|ff|::ffff:)/i.test(ip));
  const interfaces = Object.entries(networkInterfaces()).filter(([name]) => /^utun\d+$/.test(name));
  const owners = addresses.map((ip) => {
    const matches = interfaces.filter(([, entries]) =>
      entries?.some((entry) => canonical(ip) === canonical(entry.address)),
    );
    return matches.length === 1 ? matches[0][0] : undefined;
  });
  if (!owners[0] || new Set(owners).size !== 1)
    return { ...offline, message: 'Не удалось однозначно определить туннель Cisco.' };
  return {
    installed: true,
    connected: true,
    adapter: owners[0],
    addresses,
    ipv4Mode: output.match(/^\s*Tunnel Mode \(IPv4\):[ \t]*([a-z ]{1,40})$/im)?.[1].trim(),
    ipv6Mode: output.match(/^\s*Tunnel Mode \(IPv6\):[ \t]*([a-z ]{1,40})$/im)?.[1].trim(),
    ...(/Network Access:\s*Restricted\b/i.test(output)
      ? { message: 'Cisco сообщает об ограниченном доступе к сети.' }
      : {}),
  };
}
