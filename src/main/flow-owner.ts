import { spawn } from 'node:child_process';
import { powerShellArgs } from './vpn-killswitch';
import { powerShellExe, system32 } from './windows-paths';
import { createInterface } from 'node:readline';
import { normalizeAppPath } from '../shared/vpn';

// Keep a single IP Helper reader for the engine session. Paths and tuples travel on stdin,
// never inside PowerShell code. No PID or port caching across connections.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class FlowOwner {
  [DllImport("iphlpapi.dll")] static extern int GetExtendedTcpTable([Out] byte[] rows, ref int size, bool sort, int family, int kind, int reserved);
  [DllImport("iphlpapi.dll")] static extern int GetExtendedUdpTable([Out] byte[] rows, ref int size, bool sort, int family, int kind, int reserved);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder file, ref int size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

  static readonly HashSet<string> files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
  static byte[] rows = new byte[65536];
  static int Port(int offset) { return rows[offset] * 256 + rows[offset+1]; }
  static bool Address(int offset, string hex, bool wildcard) {
    bool same = true, zero = true;
    for (int i=0; i<hex.Length/2; i++) {
      byte b = rows[offset+i];
      if (b != 0) zero = false;
      if (b != Convert.ToByte(hex.Substring(2*i, 2), 16)) same = false;
    }
    return same || (wildcard && zero);
  }
  static string Match(string[] parts) {
    bool tcp = parts[0].StartsWith("tcp"), ipv6 = parts[0].EndsWith("6");
    int family = ipv6 ? 23 : 2;
    int local = int.Parse(parts[2]), remote = int.Parse(parts[4]);
    // TCP_TABLE_OWNER_PID_ALL and UDP_TABLE_OWNER_PID.
    for (int attempt=0; ; attempt++) {
      int size = rows.Length;
      int status = tcp ? GetExtendedTcpTable(rows, ref size, false, family, 5, 0)
                       : GetExtendedUdpTable(rows, ref size, false, family, 1, 0);
      if (status == 0) break;
      if (status != 122 || attempt >= 2 || size > 16777216) return "?";
      rows = new byte[size + 4096];
    }
    // MIB_TCP[6]ROW_OWNER_PID and MIB_UDP[6]ROW_OWNER_PID. Ports are network-order.
    int stride = tcp ? (ipv6 ? 56 : 24) : (ipv6 ? 28 : 12);
    int count = BitConverter.ToInt32(rows, 0), pid = 0;
    for (int i=0; i<count; i++) {
      int row = 4 + i*stride;
      if (Port(row + (ipv6 ? 20 : tcp ? 8 : 4)) != local) continue;
      if (!Address(row + (tcp && !ipv6 ? 4 : 0), parts[1], !tcp)) continue;
      if (tcp && (Port(row + (ipv6 ? 44 : 16)) != remote || !Address(row + (ipv6 ? 24 : 12), parts[3], false))) continue;
      // UDP only exposes the local endpoint. Never guess on a shared binding.
      if (pid != 0) return "?";
      pid = BitConverter.ToInt32(rows, row+stride-4);
      if (pid <= 0) return "?";
    }
    if (pid == 0) return "?";
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle == IntPtr.Zero) return "?";
    try {
      int size = 1024;
      var file = new StringBuilder(size);
      if (!QueryFullProcessImageName(handle, 0, file, ref size)) return "?";
      return files.Contains(file.ToString()) ? "1" : "0";
    } finally { CloseHandle(handle); }
  }
  public static void Run() {
    string line;
    while ((line = Console.ReadLine()) != null && line.Length > 0)
      files.Add(Encoding.UTF8.GetString(Convert.FromBase64String(line)));
    Console.WriteLine("ready");
    while ((line = Console.ReadLine()) != null) {
      try { Console.WriteLine(Match(line.Split(' '))); }
      catch { Console.WriteLine("?"); }
    }
  }
}
'@
[FlowOwner]::Run()
`;

function validFlow(flow: string): boolean {
  const m = /^(tcp|udp)(4|6) ([a-f0-9]+) (\d{1,5}) ([a-f0-9]+) (\d{1,5})$/.exec(flow);
  if (!m) return false;
  const length = m[2] === '4' ? 8 : 32;
  return m[3].length === length && m[5].length === length && +m[4] > 0 && +m[4] <= 65535 && +m[6] > 0 && +m[6] <= 65535;
}

export async function createFlowOwner(files: readonly string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !root) throw new Error('Выбор приложений доступен только в Windows.');
  const lines = files.map((file) => {
    const app = normalizeAppPath(file);
    if (!app.ok) throw new Error(app.message);
    return Buffer.from(app.path).toString('base64');
  });
  const child = spawn(powerShellExe(), powerShellArgs(script), {
    windowsHide: true,
    cwd: system32(),
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const reader = createInterface({ input: child.stdout });
  const pending: Array<(line: string) => void> = [];
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    reader.close();
    child.stdin.destroy();
    child.kill();
    for (const resolve of pending.splice(0)) resolve('');
  }
  function request(input: string, timeout: number) {
    return new Promise<string>((resolve) => {
      const timer = setTimeout(close, timeout);
      pending.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
      child.stdin.write(input + '\n');
    });
  }
  signal.addEventListener('abort', close, { once: true });
  child.once('error', close);
  child.once('exit', close);
  child.stdin.once('error', close);
  reader.once('error', close);
  reader.on('line', (line) => pending.shift()?.(line));
  if ((await request(lines.length ? lines.join('\n') + '\n' : '', 10000)) !== 'ready') {
    close();
    signal.throwIfAborted();
    throw new Error('Не удалось запустить проверку владельца сетевых подключений.');
  }
  return {
    close,
    get closed() {
      return closed;
    },
    async lookup(flow: string, exclude = false): Promise<boolean> {
      // shortcut: at most 64 lookups wait on the one PowerShell helper, the rest answer "not found" at once; queue them if that hides real flows.
      if (closed || pending.length >= 64 || flow.length > 90 || !validFlow(flow)) return false;
      return (await request(flow, 300)) === (exclude ? '0' : '1');
    },
  };
}
