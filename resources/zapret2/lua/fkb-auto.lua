-- Exact DNS keys only. Never fall back to a destination address or print raw packet data.
function fkb_dns_key(desync)
	local track = desync.track
	local name = track and track.hostname
	if not name or track.hostname_is_ip or #name > 253 then return end
	if not name:match("%.[a-zA-Z][a-zA-Z0-9%-]*$") then return end
	for label in (name .. "."):gmatch("(.-)%.") do
		if #label > 63 or not label:match("^[a-zA-Z0-9%-]+$") or label:match("^%-") or label:match("%-$") then return end
	end
	return name:lower()
end

local function report(event, name, number)
	print(event .. " " .. name .. " " .. number)
	io.stdout:flush()
end

function fkb_circular(ctx, desync)
	orchestrate(ctx, desync)
	local name = fkb_dns_key(desync)
	if not name then return VERDICT_PASS end
	desync.arg.hostkey = "fkb_dns_key"
	local host = automate_host_record(desync)
	local conn = automate_conn_record(desync)
	if not conn.fkb_number then
		if not desync.outgoing or desync.l7payload ~= "tls_client_hello" then return VERDICT_PASS end
		if not host.nstrategy then
			host.nstrategy, host.epoch = 1, 1
			local seed = fkb_seeds and fkb_seeds[name]
			if type(seed) == "number" then
				for _, instance in ipairs(desync.plan) do
					if tonumber(instance.arg.strategy) == seed then host.nstrategy = seed; break end
				end
			end
		end
		-- An unanswered attempt can time out without a reset. Rotate only on a fresh connection.
		local now = os.time()
		if host.pending and now - host.pending >= 6 and not host.confirmed then
			host.nstrategy = host.nstrategy % host.ctstrategy + 1
			host.epoch, host.pending = host.epoch + 1, nil
			report("FKB_NEXT", name, host.nstrategy)
		end
		host.pending = host.pending or now
		conn.fkb_number, conn.fkb_epoch = host.nstrategy, host.epoch
	end

	-- A late packet must neither change a newer decision nor use the newer strategy.
	local current = host.nstrategy
	if conn.fkb_epoch ~= host.epoch then
		conn.nocheck, host.nstrategy = true, conn.fkb_number
		local verdict = circular(ctx, desync)
		host.nstrategy = current
		return verdict
	end
	local verdict = circular(ctx, desync)
	if host.nstrategy ~= current then
		host.epoch, host.pending, host.confirmed = host.epoch + 1, nil, nil
		report("FKB_NEXT", name, host.nstrategy)
	elseif conn.nocheck and not conn.failure and not host.confirmed then
		-- automate_failure_check marks a success with nocheck and no failure.
		host.confirmed = true
		report("FKB_OK", name, current)
	end
	return verdict
end
