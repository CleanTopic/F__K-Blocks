import path from 'node:path';
import type { HostlistFiles } from './hostlists';
import { buildDomainAuto } from './preset2';
import type { Strategy } from './strategies';

// Fixed source only. The parent maps this numeric tuple to a local process. No executable
// name, user setting or packet payload is interpolated into Lua or the command line.
const guard = String.raw`
io.stdout:write('\nFKB_LINK\n')
io.stdout:flush()
local ack = io.stdin:read('*l')
assert(ack == '1' or ack == '1\r', 'Application selection channel unavailable')
local function owned(d)
  local state = d.track and d.track.lua_state
  if not state then return false end
  if state.fkb_owned ~= nil then return state.fkb_owned end
  if not d.outgoing then return false end
  state.fkb_owned = false
  local p = d.dis
  local src, dst = dis_ipsrc(p), dis_ipdst(p)
  if not src or not dst or (#src ~= 4 and #src ~= 16) or #dst ~= #src then return false end
  local sport, dport
  if p.tcp then sport, dport = p.tcp.th_sport, p.tcp.th_dport
  elseif p.udp then sport, dport = p.udp.uh_sport, p.udp.uh_dport
  else return false end
  if not sport or not dport then return false end
  local function hex(ip) return (string2hex(ip):lower():gsub(' ','')) end
  local proto = dis_l4_name(p) .. (#src == 4 and '4' or '6')
  io.stdout:write('\nFKB_FLOW ',proto,' ',hex(src),' ',sport,' ',hex(dst),' ',dport,'\n')
  io.stdout:flush()
  local reply = io.stdin:read('*l')
  state.fkb_owned = reply == '1' or reply == '1\r'
  return state.fkb_owned
end
function fkb_app(ctx, d)
  local ok, selected = pcall(owned,d)
  if not ok or not selected then execution_plan_cancel(ctx) end
  return VERDICT_PASS
end
local function restrict(action)
  return function(ctx,d)
    if not (d.track and d.track.lua_state and d.track.lua_state.fkb_owned == true) then return VERDICT_PASS end
    return action(ctx,d)
  end
end
for _,name in ipairs({'fake','fakedsplit','multisplit','multidisorder','fkb_circular'}) do
  _G[name] = restrict(assert(_G[name]))
end
io.stdout:write('FKB_APP_READY\n')
io.stdout:flush()
`.replace(/\s+/g, ' ');

const profiles = ['services-http', 'youtube-tls', 'services-tls', 'youtube-quic', 'services-quic', 'discord-voice'];

/** Reuse the bundled strategies and their ranges. Only YouTube needs a more specific profile. */
export function buildAppAuto(
  root: string,
  luaArgs: string[],
  lists: HostlistFiles,
  seeds: string[],
  exclude = false,
): Strategy {
  const lua = (name: string) => '--lua-init=@' + path.join(root, 'lua', name);
  const base = buildDomainAuto(root, luaArgs, lists, [
    lua('zapret-auto.lua'),
    ...seeds,
    lua('fkb-auto.lua'),
    '--lua-init=' + guard,
  ]);
  const args: string[] = [];
  let index = 0;
  let guarded = false;
  let named = false;
  const invalid = () => {
    throw new Error('Не удалось ограничить стратегию выбранными программами.');
  };
  for (const arg of base.args) {
    if (arg === '--new') {
      if (!guarded) invalid();
      index++;
      guarded = named = false;
    } else if (arg.startsWith('--name=')) {
      if (named || arg !== '--name=' + profiles[index]) invalid();
      named = true;
    } else if (arg.startsWith('--lua-desync=')) {
      if (!named || !/^--lua-desync=(fake|fakedsplit|multisplit|multidisorder|fkb_circular)(:|$)/.test(arg)) invalid();
      // The first action has the widest range and payload of each preset. Keep the
      // same selectors for the guard so it can cancel the entire remaining plan.
      if (!guarded) args.push('--lua-desync=fkb_app');
      guarded = true;
    } else if (!exclude && arg.startsWith('--hostlist=') && !profiles[index].startsWith('youtube-')) {
      continue;
    } else if (!exclude && /^--wf-(tcp-in|tcp-out|udp-out)=/.test(arg)) {
      args.push(arg.split('=')[0] + '=1-65535');
      continue;
    } else if (!exclude && /^--filter-(tcp|udp)=/.test(arg)) {
      args.push(arg.split('=')[0] + '=*');
      continue;
    }
    args.push(arg);
  }
  if (!guarded || index !== profiles.length - 1) invalid();
  return { id: 'app-auto', name: 'Автоподбор для приложений', args };
}
