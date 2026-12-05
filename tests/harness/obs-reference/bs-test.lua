-- broadcast-studio Phase 1 test harness for an unmodified OBS build.
-- Uses the non-sensitive test scenes from the BS-Test scene collection and
-- runs a timed scenario chosen by the BS_TEST_MODE environment variable.
-- Every result line is logged with the "[BS-TEST]" prefix.

obs = obslua

local mode = os.getenv("BS_TEST_MODE") or "full"
local steps = {}
local step_index = 1
local start_ns = nil
local started = false
local text_source = nil
local frame_counter = 0

local function log(msg)
	obs.script_log(obs.LOG_INFO, "[BS-TEST] " .. msg)
end

local function with_source(name, fn)
	local src = obs.obs_get_source_by_name(name)
	if src == nil then
		log("source not found: " .. name)
		return
	end
	fn(src)
	obs.obs_source_release(src)
end

local function log_video_info()
	local ovi = obs.obs_video_info()
	if obs.obs_get_video_info(ovi) then
		log(string.format("video base=%dx%d output=%dx%d fps=%d/%d", ovi.base_width, ovi.base_height,
			ovi.output_width, ovi.output_height, ovi.fps_num, ovi.fps_den))
	end
end

local function log_output(label, output)
	if output == nil then
		log(label .. ": no output")
		return
	end
	local venc = obs.obs_output_get_video_encoder(output)
	local venc_id = venc and obs.obs_encoder_get_id(venc) or "none"
	local w = venc and obs.obs_encoder_get_width(venc) or 0
	local h = venc and obs.obs_encoder_get_height(venc) or 0
	log(string.format("%s: id=%s active=%s reconnecting=%s venc=%s %dx%d frames=%d dropped=%d bytes=%d congestion=%.3f",
		label, obs.obs_output_get_id(output), tostring(obs.obs_output_active(output)),
		tostring(obs.obs_output_reconnecting(output)), venc_id, w, h,
		obs.obs_output_get_total_frames(output), obs.obs_output_get_frames_dropped(output),
		obs.obs_output_get_total_bytes(output), obs.obs_output_get_congestion(output)))
	local err = obs.obs_output_get_last_error(output)
	if err ~= nil and err ~= "" then
		log(label .. ": last_error=" .. err)
	end
end

local function log_recording()
	local out = obs.obs_frontend_get_recording_output()
	log_output("recording", out)
	obs.obs_output_release(out)
end

local function log_streaming()
	local out = obs.obs_frontend_get_streaming_output()
	log_output("streaming", out)
	obs.obs_output_release(out)
end

-- obs_frontend_set_current_scene() blocks on the UI thread (WaitConnection) and
-- deadlocked when called from this tick-thread timer (run 02), so the switch is
-- done at the libobs level on the program transition instead.
local function set_scene(name)
	with_source(name, function(src)
		local tr = obs.obs_frontend_get_current_transition()
		local ok = obs.obs_transition_start(tr, obs.OBS_TRANSITION_MODE_AUTO, 300, src)
		log(string.format("transition '%s' to '%s' started=%s", obs.obs_source_get_name(tr), name, tostring(ok)))
		obs.obs_source_release(tr)
	end)
end

local function log_size(name)
	with_source(name, function(src)
		log(string.format("size '%s' = %dx%d", name, obs.obs_source_get_width(src), obs.obs_source_get_height(src)))
	end)
end

local function log_tone()
	with_source("BS Tone", function(src)
		log(string.format("tone muted=%s volume=%.3f", tostring(obs.obs_source_muted(src)), obs.obs_source_get_volume(src)))
	end)
end

-- Returns the first list value of a source property that matches `needle`
-- (or the first value at all when needle is nil), plus the list size.
local function find_list_value(src, prop_name, needle)
	local props = obs.obs_source_properties(src)
	local prop = obs.obs_properties_get(props, prop_name)
	local count = obs.obs_property_list_item_count(prop)
	local chosen = nil
	for i = 0, count - 1 do
		local value = obs.obs_property_list_item_string(prop, i)
		-- "DUMMY" is win-capture's "no display selected" placeholder (INVALID_DISPLAY)
		if chosen == nil and value ~= nil and value ~= "" and value ~= "DUMMY" and
			(needle == nil or string.find(value, needle, 1, true)) then
			chosen = value
		end
	end
	obs.obs_properties_destroy(props)
	return chosen, count
end

local function set_string(src, key, value)
	local data = obs.obs_data_create()
	obs.obs_data_set_string(data, key, value)
	obs.obs_source_update(src, data)
	obs.obs_data_release(data)
end

-- OBS hides its own windows from the list, so the harness opens a plain
-- window titled BS-WINDOW-TEST as the capture target.
local function pick_test_window(src)
	local chosen, count = find_list_value(src, "window", "BS-WINDOW-TEST")
	log(string.format("window capture: %d windows listed, test window found=%s", count, tostring(chosen ~= nil)))
	if chosen then
		set_string(src, "window", chosen)
	end
end

local function pick_first_monitor(src)
	local chosen, count = find_list_value(src, "monitor_id", nil)
	log(string.format("display capture: %d monitors listed, selected=%s", count, tostring(chosen ~= nil)))
	if chosen then
		set_string(src, "monitor_id", chosen)
	end
end

local function update_text()
	if text_source == nil then
		return
	end
	frame_counter = frame_counter + 1
	local data = obs.obs_data_create()
	obs.obs_data_set_string(data, "text", string.format("broadcast-studio Phase 1 test | mode=%s | %s | tick %d",
		mode, os.date("%H:%M:%S"), frame_counter))
	obs.obs_source_update(text_source, data)
	obs.obs_data_release(data)
end

-- Scenes and sources come from the scene collection JSON. Creating them at
-- runtime from the FINISHED_LOADING callback deadlocked the UI thread (run 01),
-- so this step only inspects them and picks the window-capture target.
local function setup()
	log("mode=" .. mode)
	log_video_info()
	text_source = obs.obs_get_source_by_name("BS Text")
	with_source("BS Window", pick_test_window)
	with_source("BS Display", pick_first_monitor)
	log("setup done")
end

local function at(t, fn)
	table.insert(steps, {t = t, fn = fn})
end

local function plan()
	at(0.5, setup)
	if mode == "full" then
		at(2, function() set_scene("BS Capture Check") end)
		at(5, function()
			log_size("BS Display")
			log_size("BS Window")
			set_scene("BS Test Pattern")
		end)
		at(7, function()
			log_size("BS Image")
			log_size("BS Browser")
			log_tone()
			log("recording start")
			obs.obs_frontend_recording_start()
		end)
		at(13, function()
			with_source("BS Tone", function(s) obs.obs_source_set_volume(s, 0.25) end)
			log_tone()
		end)
		at(16, function()
			with_source("BS Tone", function(s) obs.obs_source_set_muted(s, true) end)
			log_tone()
		end)
		at(18.8, log_recording)
		at(19, function()
			log("recording stop")
			obs.obs_frontend_recording_stop()
			with_source("BS Tone", function(s)
				obs.obs_source_set_muted(s, false)
				obs.obs_source_set_volume(s, 1.0)
			end)
		end)
		at(22, function()
			log("streaming start")
			obs.obs_frontend_streaming_start()
		end)
		at(37, log_streaming)
		at(52, log_streaming)
		at(52.2, function()
			log("streaming stop")
			obs.obs_frontend_streaming_stop()
		end)
		at(56, function() log("DONE") end)
	elseif mode == "record" then
		at(3, function()
			log("recording start")
			obs.obs_frontend_recording_start()
		end)
		at(12.8, log_recording)
		at(13, function()
			log("recording stop")
			obs.obs_frontend_recording_stop()
		end)
		at(16, function() log("DONE") end)
	elseif mode == "outage" then
		at(2, function()
			log("streaming start")
			obs.obs_frontend_streaming_start()
		end)
		for t = 10, 70, 5 do
			at(t, log_streaming)
		end
		at(70.2, function()
			log("streaming stop")
			obs.obs_frontend_streaming_stop()
		end)
		at(74, function() log("DONE") end)
	end
end

local function tick()
	local now = (obs.os_gettime_ns() - start_ns) / 1e9
	while step_index <= #steps and steps[step_index].t <= now do
		local ok, err = pcall(steps[step_index].fn)
		if not ok then
			log("step error: " .. tostring(err))
		end
		step_index = step_index + 1
	end
	if step_index > #steps then
		obs.timer_remove(tick)
	end
end

local function start()
	if started then
		return
	end
	started = true
	plan()
	start_ns = obs.os_gettime_ns()
	obs.timer_add(tick, 100)
	obs.timer_add(update_text, 1000)
end

local function on_event(event)
	if event == obs.OBS_FRONTEND_EVENT_FINISHED_LOADING then
		start()
	elseif event == obs.OBS_FRONTEND_EVENT_RECORDING_STARTED then
		log("event: recording started")
	elseif event == obs.OBS_FRONTEND_EVENT_RECORDING_STOPPED then
		log("event: recording stopped, file=" .. tostring(obs.obs_frontend_get_last_recording()))
	elseif event == obs.OBS_FRONTEND_EVENT_STREAMING_STARTED then
		log("event: streaming started")
	elseif event == obs.OBS_FRONTEND_EVENT_STREAMING_STOPPED then
		log("event: streaming stopped")
	end
end

function script_description()
	return "broadcast-studio Phase 1 test harness (local only)"
end

function script_load(settings)
	obs.obs_frontend_add_event_callback(on_event)
end

function script_unload()
	obs.timer_remove(tick)
	obs.timer_remove(update_text)
	if text_source then
		obs.obs_source_release(text_source)
		text_source = nil
	end
end
