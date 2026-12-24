import { isIP } from 'node:net';
import { TUN_ADDRESS } from '../vpn/singbox-config';

// Only one supervisor may own this anchor. The lock and PF reference survive a killed
// supervisor in /var/run, so an administrator can recover without flushing anyone else's rules.
export const macKillSwitchLock = '/var/run/fkb-kill-switch';
const lock = macKillSwitchLock;
const anchor = 'com.apple/001.fkb-vpn';
const pf = '/sbin/pfctl';
const [ipv4, ipv6] = TUN_ADDRESS.map((address) => address.split('/')[0]);

// No floating PF states for permitted tunnel packets. Existing states owned by other
// services are intentionally untouched. The VLESS transport is TCP, including XUDP.
export function macKillSwitchRules(host: string, port: number, tunnel?: string): string {
  if (!isIP(host) || host.includes('%') || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new TypeError('Invalid VPN endpoint');
  if (tunnel !== undefined && !/^utun[0-9]+$/.test(tunnel)) throw new TypeError('Invalid tunnel');
  return [
    ...(tunnel
      ? [
          `pass out quick on ${tunnel} inet from ${ipv4} to any flags any no state`,
          `pass out quick on ${tunnel} inet6 from ${ipv6} to any flags any no state`,
        ]
      : []),
    `pass out quick proto tcp from any to ${host} port = ${port} user root flags any no state`,
    'block drop out quick on ! lo0 all',
    '',
  ].join('\n');
}

const release = `
fkb_token() {
  /usr/bin/awk '/^Token[[:space:]]*:[[:space:]]*[0-9]+[[:space:]]*$/ {
    sub(/^Token[[:space:]]*:[[:space:]]*/, "")
    print $1
    exit
  }' "${lock}/enable"
}
fkb_release() {
  if [ -f "${lock}/loaded" ]; then
    ${pf} -a ${anchor} -F rules || return 1
    /bin/rm -f "${lock}/loaded" || return 1
  fi
  if [ -s "${lock}/enable" ]; then
    token=$(fkb_token)
    [ -n "$token" ] && ${pf} -X "$token" || return 1
  fi
  /bin/rm -f "${lock}/enable" "${lock}/owner"
  /bin/rmdir "${lock}"
}
`;

/** Insert at the start of the supervisor's finish function, including startup failure paths. */
export const macKillSwitchRelease = `
if [ "\${FKB_OWNS_PF:-}" = yes ]; then
  fkb_release || echo "fkb-supervisor: PF cleanup failed"
  FKB_OWNS_PF=no
fi
`;

/** Run elevated only on explicit request. Never take the filter away from a live session. */
export const macKillSwitchEmergencyRelease = `
${release}
[ -d "${lock}" ] || exit 0
[ ! -L "${lock}" ] || exit 1
pid=$(/bin/cat "${lock}/owner" 2>/dev/null)
case "$pid" in *[!0-9]*|'') exit 1;; esac
if /bin/kill -0 "$pid" 2>/dev/null; then exit 1; fi
fkb_release
`;

/** Install the deny rule before sing-box starts. Admit only the newly created utun
 * bearing our tunnel address. Shell input from the profile is limited to a numeric IP and port.
 */
export function macKillSwitchScript(host: string, port: number): string {
  const initial = macKillSwitchRules(host, port);
  const connected = macKillSwitchRules(host, port, 'utun0').replaceAll('utun0', '$tun');
  return `
${release}
fkb_fail() {
  echo "fkb-supervisor: PF setup failed"
  finish
  exit 74
}
fkb_tunnel() {
  /sbin/ifconfig -a | /usr/bin/awk '
    /^[^[:space:]]/ {name=$1; sub(/:$/, "", name)}
    $1 == "inet" && $2 == "${ipv4}" && name ~ /^utun[0-9]+$/ {print name}'
}
fkb_allow_tun() {
  n=0
  while [ "$n" -lt 50 ] && /bin/kill -0 "$1" 2>/dev/null && [ ! -e "$STOP" ]; do
    tun=$(fkb_tunnel)
    if [ -n "$tun" ]; then
      case "$tun" in *[!a-z0-9]*) return 1;; esac
      ${pf} -a ${anchor} -f - <<FKB_CONNECTED || return 1
${connected}FKB_CONNECTED
      echo "fkb-supervisor: protected"
      return 0
    fi
    n=$((n+1))
    /bin/sleep 0.1
  done
  return 1
}
[ -z "$(fkb_tunnel)" ] || fkb_fail
${pf} -sr | /usr/bin/grep -Eq '^anchor "com[.]apple/[*]" all$' || fkb_fail
/bin/mkdir -m 700 "${lock}" || fkb_fail
FKB_OWNS_PF=yes
trap 'trap - HUP INT TERM; if [ -n "\${CHILD:-}" ]; then /bin/kill -TERM "$CHILD" 2>/dev/null; fi; finish; exit 74' HUP INT TERM
echo "$$" > "${lock}/owner" || fkb_fail
existing=$(${pf} -a ${anchor} -sr) || fkb_fail
[ -z "$existing" ] || fkb_fail
: > "${lock}/loaded" || fkb_fail
${pf} -a ${anchor} -f - <<'FKB_INITIAL' || fkb_fail
${initial}FKB_INITIAL
${pf} -E > "${lock}/enable" 2>&1 || { /bin/rm -f "${lock}/enable"; fkb_fail; }
[ -n "$(fkb_token)" ] || fkb_fail
`;
}
