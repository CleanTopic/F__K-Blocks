-- From repository root: lua scripts/test-fkb-auto.lua
-- Run upstream circular and its real detectors with only the packet engine stubbed.
dofile("resources/zapret2/lua/zapret-auto.lua")
dofile("resources/zapret2/lua/fkb-auto.lua")

local now, events, selected = 0, {}
local output = print
function print(line) events[#events + 1] = line end
function os.time() return now end
function DLOG() end
function orchestrate() end
function pos_get(d) return d.seq end
function bitand(a, b) return a == b and a or 0 end
function is_retransmission() return false end
function plan_instance_pop(d) return table.remove(d.plan, 1) end
function plan_instance_execute(d, verdict, instance)
	selected = tonumber(instance.arg.strategy)
	return verdict
end
VERDICT_PASS, TH_RST = 0, 4
fkb_seeds = { ["sub.example.com"] = 2, ["other.example.com"] = 99 }

local function packet(state, name, seq, rst)
	selected = nil
	local plan = {}
	for i = 1, 3 do plan[i] = {arg = {strategy = tostring(i)}} end
	fkb_circular(nil, {
		track = {lua_state = state, hostname = name}, arg = {fails = "1"}, func_instance = "test",
		plan = plan, outgoing = not seq, seq = seq or 1,
		l7payload = seq and "unknown" or "tls_client_hello",
		dis = {tcp = {th_flags = rst and TH_RST or 0}, payload = "test"}
	})
	return selected
end

local a, b, c, d = {}, {}, {}, {}
local host = "sub.example.com"
assert(packet(a, host:upper()) == 2)
assert(packet({}, "other.example.com") == 1)
assert(packet({}, "example.com") == 1)
now = 5
assert(packet(b, host) == 2)
now = 6
assert(packet(a, host) == 2)
assert(packet(c, host) == 3)
assert(packet(a, host, 5000) == 2)
assert(packet(b, host, 1, true) == 2)
assert(#events == 1 and events[1] == "FKB_NEXT sub.example.com 3")
assert(packet(c, host, 4096) == 3 and #events == 1)
assert(packet(c, host, 4097) == 3)
assert(packet(c, host, 8192) == 3)
assert(#events == 2 and events[2] == "FKB_OK sub.example.com 3")
now = 100
assert(packet(d, host) == 3)
packet(d, host, 1, true)
assert(#events == 3 and events[3] == "FKB_NEXT sub.example.com 1")
assert(packet(c, host) == 3)
assert(packet({}, host) == 1)
for _, bad in ipairs({"1.2.3.4", "::1", "a..com", "example.com\nsecret.io", "a.b/test", "-bad.net"}) do
	assert(packet({}, bad) == nil)
end
assert(#events == 3)
output("fkb_circular tests passed")
