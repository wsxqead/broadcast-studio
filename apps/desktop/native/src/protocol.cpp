#include "protocol.hpp"

#include "host_log.hpp"

#include <util/platform.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <set>

namespace protocol {

const std::vector<std::string> &commands()
{
	static const std::vector<std::string> list = {
		"app.getInfo",   "app.quit",          "engine.getState", "scene.list",      "scene.select",
		"source.list",   "source.setVisible", "audio.list",      "audio.setVolume", "audio.setMuted",
		"recording.start", "recording.stop",  "output.list",     "output.start",    "output.stop",
		"output.startAll", "output.stopAll",  "preview.setBounds", "preview.detach", "preview.showMenu", "preview.zoom", "diag.ping",
		"settings.get",     "settings.set",     "workspace.get",     "workspace.save",  "config.list",
		"config.create",    "config.update",    "config.rename",     "config.duplicate", "config.delete",
		"custom.get", "custom.save", "custom.setKey", "custom.start", "custom.stop",
		"diag.readLog", "diag.openLogFolder", "profile.apply",    "secret.set",       "secret.clear",      "config.export",   "config.import",
		// Phase 5.2: scenes and sources
		"scene.create",     "scene.remove", "scene.removeMany",     "scene.rename",      "scene.duplicate", "scene.move", "scene.createPortrait", "scene.linkPortrait", "scene.editPortrait",
		"source.types",     "source.listAll",   "source.create",     "source.addExisting", "source.addFiles", "source.remove",
		"source.rename",    "source.duplicate", "source.group", "source.ungroup", "source.moveToGroup", "source.removeFromGroup", "source.setBlend", "source.setDeinterlace", "source.setItemExtras", "source.removeMany", "source.moveMany", "scene.setTransition", "source.missingFiles", "source.relinkFile", "source.relinkFolder", "source.copy", "source.paste", "source.pasteTransform", "source.copyFilters", "source.pasteFilters", "source.setLocked",  "source.move",     "source.getProperties",
		"source.setProperties", "source.pressButton", "dialog.openFile", "diag.log",
		// Phase 5.3: preview editor
		"editor.set",       "editor.select",    "editor.undo",       "editor.redo",     "source.getTransform",
		"source.setTransform", "source.transformAction", "diag.previewInput", "diag.resizeWindow", "diag.checkBoxes",
		// Phase 5.4: audio devices, advanced audio, filters, recording folder check
		"audio.devices",    "audio.setAdvanced", "filter.list",      "filter.add",      "filter.remove",
		"filter.update", "filter.preview",    "recording.check", "recording.pause", "recording.resume", "recording.split", "recording.addChapter", "recording.remux", "recording.remuxPick",
		"replay.start", "replay.stop", "replay.save",
		"transition.getProperties", "transition.setProperties", "source.media", "source.mediaControl",
		"encoder.getProperties", "instance.list", "instance.create", "instance.launch", "instance.rename", "instance.delete",
		// Phase 16: recording files
		"recording.list",   "recording.open",   "recording.reveal",  "recording.openFolder",
		// Phase 5.5: browser docks, workspaces, scene transitions, keyboard shortcuts
		"dock.list",        "dock.create",      "dock.update",       "dock.remove",     "dock.duplicate",
		"dock.navigate",    "dock.setBounds",   "dock.clearData",    "dock.diag",       "workspace.switch",
		"transition.list",  "transition.set", "transition.add", "transition.rename", "transition.remove", "transition.setQuick",   "hotkey.get",        "hotkey.set",
		// Phase 6: platform adapters
		"platform.list",    "service.list",    
		"virtualcam.get",  "virtualcam.start", "virtualcam.stop",  "virtualcam.set",
		"screenshot.take", "collab.get", "collab.set", "collab.server", "collab.api", "collab.guest", "collab.feed", "collab.sourceState", "account.get", "account.setClient", "account.connect", "account.cancel", "account.disconnect", "account.broadcasts", "account.setBroadcast", "account.apply", "account.flextvGet", "account.flextvConnect", "account.flextvDisconnect", "account.flextvProfile", "account.flextvApply", "account.linkGet", "account.linkSetClient", "account.linkConnect", "account.linkDisconnect", "account.linkApply", "account.linkTitle", "account.linkSetTitle", "projector.open", "projector.close", "projector.list",  "diag.export",
		"plugin.list",      "plugin.add",      "plugin.remove",
		"websocket.get",    "websocket.set",   "websocket.setPassword",
		"script.setPython", "script.list",      "script.add",      "script.remove",   "script.reload",
		"script.getProperties", "script.setProperties", "script.pressButton","preset.check",    "video.check",     "preflight.run",
		// Phase 6.1: studio mode
		"studio.get",       "studio.set",       "studio.setPreview", "studio.transition", "studio.tbar",
		// Phase 6.2: OBS settings import
		"obs.scan",         "obs.preview",      "obs.import",
		// Phase 7: updates and crash diagnostics
		"update.getState", "update.check", "update.download", "update.cancel", "update.apply", "diag.crashInfo", "diag.openCrashFolder", "diag.ackCrash",
		// Phase 15: detached panel windows
		"panel.open", "panel.close", "panel.dock", "panel.list",
		"window.get", "window.fullscreen", "stats.get", "encoderTest.start", "bandwidthTest.start", "bandwidthTest.cancel",
		"bandwidthTest.servers",
		"hotkey.engineList", "hotkey.engineTrigger", "switcher.get", "switcher.set", "plugin.setEnabled", "frontend.tools", "frontend.runTool"};
	return list;
}

const std::vector<std::string> &events()
{
	static const std::vector<std::string> list = {
		"engine.ready",   "engine.error",           "engine.stats",        "scene.changed", "source.changed",
		"audio.changed",  "audio.level",            "recording.stateChanged", "output.stateChanged",
		"replay.stateChanged", "replay.saved", "recording.remuxed",
		"output.stats",   "output.error",           "preview.pointer",     "preview.detached", "preview.menu", "app.closeRequested",
		"app.shutdown", "config.changed",         "editor.state",        "source.transformChanged",
		"audio.devicesChanged", "filter.changed", "dock.changed",  "transition.changed", "hotkey.triggered",
		"update.state", "panel.window", "window.changed", "encoderTest.result", "bandwidthTest.result", "bandwidthTest.servers", "account.flextvPrepareFailed"};
	return list;
}

namespace {

bool item_type(obs_data_t *data, const char *key, obs_data_type type, obs_data_number_type *num = nullptr)
{
	obs_data_item_t *item = obs_data_item_byname(data, key);
	if (!item)
		return false;
	const bool ok = obs_data_item_gettype(item) == type;
	if (ok && num)
		*num = obs_data_item_numtype(item);
	obs_data_item_release(&item);
	return ok;
}

std::string json_of(obs_data_t *data)
{
	const char *json = obs_data_get_json(data);
	return json ? json : "{}";
}

} // namespace

bool parse_request(const char *json, Request &request, Error &error)
{
	if (!json || !*json || std::strlen(json) > 64 * 1024) {
		error = {"bad_request", "empty or oversized message"};
		return false;
	}
	OBSDataAutoRelease root = obs_data_create_from_json(json);
	if (!root) {
		error = {"bad_request", "message is not a JSON object"};
		return false;
	}
	obs_data_number_type nt = OBS_DATA_NUM_INVALID;
	if (item_type(root, "id", OBS_DATA_NUMBER, &nt) && nt == OBS_DATA_NUM_INT)
		request.id = obs_data_get_int(root, "id");
	if (request.id < 0) {
		error = {"bad_request", "missing integer id"};
		return false;
	}
	if (!item_type(root, "v", OBS_DATA_NUMBER) || obs_data_get_int(root, "v") != kVersion) {
		error = {"unsupported_version", "protocol version must be 1"};
		return false;
	}
	if (!item_type(root, "type", OBS_DATA_STRING) || std::string(obs_data_get_string(root, "type")) != "req") {
		error = {"bad_request", "type must be \"req\""};
		return false;
	}
	if (!item_type(root, "cmd", OBS_DATA_STRING)) {
		error = {"bad_request", "missing cmd"};
		return false;
	}
	request.cmd = obs_data_get_string(root, "cmd");
	const auto &cmds = commands();
	if (std::find(cmds.begin(), cmds.end(), request.cmd) == cmds.end()) {
		error = {"unknown_command", "unknown command: " + request.cmd.substr(0, 64)};
		return false;
	}
	if (obs_data_has_user_value(root, "params")) {
		if (!item_type(root, "params", OBS_DATA_OBJECT)) {
			error = {"invalid_params", "params must be an object"};
			return false;
		}
		request.params = obs_data_get_obj(root, "params");
	}
	if (!request.params)
		request.params = obs_data_create();
	return true;
}

std::string make_response(int64_t id, obs_data_t *result)
{
	OBSDataAutoRelease root = obs_data_create();
	obs_data_set_int(root, "v", kVersion);
	obs_data_set_string(root, "type", "res");
	obs_data_set_int(root, "id", id);
	obs_data_set_bool(root, "ok", true);
	if (result)
		obs_data_set_obj(root, "result", result);
	else {
		OBSDataAutoRelease empty = obs_data_create();
		obs_data_set_obj(root, "result", empty);
	}
	return json_of(root);
}

std::string make_error(int64_t id, const Error &error)
{
	OBSDataAutoRelease root = obs_data_create();
	obs_data_set_int(root, "v", kVersion);
	obs_data_set_string(root, "type", "res");
	obs_data_set_int(root, "id", id);
	obs_data_set_bool(root, "ok", false);
	OBSDataAutoRelease err = obs_data_create();
	obs_data_set_string(err, "code", error.code.c_str());
	obs_data_set_string(err, "message", error.message.c_str());
	obs_data_set_obj(root, "error", err);
	return json_of(root);
}

std::string make_event(const char *event, uint64_t seq, obs_data_t *data)
{
	OBSDataAutoRelease root = obs_data_create();
	obs_data_set_int(root, "v", kVersion);
	obs_data_set_string(root, "type", "evt");
	obs_data_set_string(root, "event", event);
	obs_data_set_int(root, "seq", static_cast<long long>(seq));
	if (data)
		obs_data_set_obj(root, "data", data);
	else {
		OBSDataAutoRelease empty = obs_data_create();
		obs_data_set_obj(root, "data", empty);
	}
	return json_of(root);
}

bool get_string(obs_data_t *params, const char *key, std::string &out, Error &error, size_t max_len)
{
	if (!item_type(params, key, OBS_DATA_STRING)) {
		error = {"invalid_params", std::string(key) + " must be a string"};
		return false;
	}
	out = obs_data_get_string(params, key);
	if (out.empty() || out.size() > max_len) {
		error = {"invalid_params", std::string(key) + " is empty or too long"};
		return false;
	}
	return true;
}

bool get_bool(obs_data_t *params, const char *key, bool &out, Error &error)
{
	if (!item_type(params, key, OBS_DATA_BOOLEAN)) {
		error = {"invalid_params", std::string(key) + " must be a boolean"};
		return false;
	}
	out = obs_data_get_bool(params, key);
	return true;
}

bool get_number(obs_data_t *params, const char *key, double &out, Error &error)
{
	if (!item_type(params, key, OBS_DATA_NUMBER)) {
		error = {"invalid_params", std::string(key) + " must be a number"};
		return false;
	}
	out = obs_data_get_double(params, key);
	if (!std::isfinite(out)) {
		error = {"invalid_params", std::string(key) + " must be finite"};
		return false;
	}
	return true;
}

bool get_int(obs_data_t *params, const char *key, int64_t &out, Error &error)
{
	obs_data_number_type nt = OBS_DATA_NUM_INVALID;
	if (!item_type(params, key, OBS_DATA_NUMBER, &nt) || nt != OBS_DATA_NUM_INT) {
		error = {"invalid_params", std::string(key) + " must be an integer"};
		return false;
	}
	out = obs_data_get_int(params, key);
	return true;
}

bool get_object(obs_data_t *params, const char *key, OBSDataAutoRelease &out, Error &error, bool optional)
{
	if (optional && !obs_data_has_user_value(params, key)) {
		out = nullptr;
		return true;
	}
	if (!item_type(params, key, OBS_DATA_OBJECT)) {
		error = {"invalid_params", std::string(key) + " must be an object"};
		return false;
	}
	out = obs_data_get_obj(params, key);
	return true;
}

bool get_rects(obs_data_t *params, const char *key, std::vector<RectF> &out, Error &error, size_t max_count)
{
	out.clear();
	obs_data_item_t *item = obs_data_item_byname(params, key);
	if (!item)
		return true; // optional
	const bool is_array = obs_data_item_gettype(item) == OBS_DATA_ARRAY;
	OBSDataArrayAutoRelease arr = is_array ? obs_data_item_get_array(item) : nullptr;
	obs_data_item_release(&item); // no RAII wrapper for items in 33.0.3
	if (!is_array) {
		error = {"invalid_params", std::string(key) + " must be an array"};
		return false;
	}
	const size_t n = obs_data_array_count(arr);
	if (n > max_count) {
		error = {"invalid_params", std::string(key) + " has too many items"};
		return false;
	}
	for (size_t i = 0; i < n; ++i) {
		OBSDataAutoRelease r = obs_data_array_item(arr, i);
		RectF rect{};
		if (!get_number(r, "x", rect.x, error) || !get_number(r, "y", rect.y, error) ||
		    !get_number(r, "width", rect.width, error) || !get_number(r, "height", rect.height, error)) {
			error.message = std::string(key) + ": " + error.message;
			return false;
		}
		if (rect.width < 0 || rect.height < 0) {
			error = {"invalid_params", std::string(key) + ": negative size"};
			return false;
		}
		out.push_back(rect);
	}
	return true;
}

int self_test(const std::string &protocol_json_path)
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};

	// 1. Lists match protocol.json
	OBSDataAutoRelease spec = obs_data_create_from_json_file(protocol_json_path.c_str());
	check(spec != nullptr, "protocol.json readable");
	if (spec) {
		check(obs_data_get_int(spec, "version") == kVersion, "protocol.json version == native kVersion");
		// obs_data arrays hold objects only, so read the string arrays from the raw text.
		char *raw = os_quick_read_utf8_file(protocol_json_path.c_str());
		const std::string text = raw ? raw : "";
		bfree(raw);
		const auto list_from = [&](const char *key) {
			std::set<std::string> out;
			const auto k = text.find(std::string("\"") + key + "\"");
			if (k == std::string::npos)
				return out;
			const auto open = text.find('[', k), close = text.find(']', open);
			for (size_t p = text.find('"', open); p != std::string::npos && p < close;) {
				const auto e = text.find('"', p + 1);
				out.insert(text.substr(p + 1, e - p - 1));
				p = text.find('"', e + 1);
			}
			return out;
		};
		const auto cmds = commands();
		const auto evts = events();
		check(list_from("commands") == std::set<std::string>(cmds.begin(), cmds.end()),
		      "native command list == protocol.json commands");
		check(list_from("events") == std::set<std::string>(evts.begin(), evts.end()),
		      "native event list == protocol.json events");
		// Phase 9.0: every command has a parameter contract (params object + result text).
		OBSDataAutoRelease contracts = obs_data_get_obj(spec, "contracts");
		size_t missing = 0;
		for (const auto &c : cmds) {
			OBSDataAutoRelease entry = contracts ? obs_data_get_obj(contracts, c.c_str()) : nullptr;
			OBSDataAutoRelease params = entry ? obs_data_get_obj(entry, "params") : nullptr;
			if (!entry || !params || !obs_data_has_user_value(entry, "result"))
				++missing;
		}
		check(contracts != nullptr && missing == 0, "protocol.json has a params/result contract for every command");
	}

	// 2. Envelope validation
	const auto parse = [](const char *json, Request &r, Error &e) { return parse_request(json, r, e); };
	{
		Request r;
		Error e;
		check(parse(R"({"v":1,"type":"req","id":3,"cmd":"output.start","params":{"id":"A"}})", r, e) && r.id == 3 &&
			      r.cmd == "output.start",
		      "valid request parses");
		std::string id;
		check(get_string(r.params, "id", id, e) && id == "A", "string param read");
		bool b;
		check(!get_bool(r.params, "id", b, e) && e.code == "invalid_params", "wrong param type rejected");
	}
	{
		Request r;
		Error e;
		check(!parse("not json", r, e) && e.code == "bad_request", "non-JSON rejected");
	}
	{
		Request r;
		Error e;
		check(!parse(R"({"v":2,"type":"req","id":1,"cmd":"diag.ping"})", r, e) && e.code == "unsupported_version" &&
			      r.id == 1,
		      "other version rejected with id kept");
	}
	{
		Request r;
		Error e;
		check(!parse(R"({"v":1,"type":"req","id":1,"cmd":"system.exec"})", r, e) && e.code == "unknown_command",
		      "unknown command rejected");
	}
	{
		Request r;
		Error e;
		check(!parse(R"({"v":1,"type":"req","cmd":"diag.ping"})", r, e) && e.code == "bad_request",
		      "missing id rejected");
	}
	{
		Request r;
		Error e;
		check(!parse(R"({"v":1,"type":"req","id":1,"cmd":"diag.ping","params":5})", r, e) &&
			      e.code == "invalid_params",
		      "non-object params rejected");
	}
	{
		Request r;
		Error e;
		std::vector<RectF> rects;
		check(parse(R"({"v":1,"type":"req","id":1,"cmd":"preview.setBounds","params":{"occlusions":[{"x":1,"y":2,"width":3,"height":4}]}})",
			    r, e) &&
			      get_rects(r.params, "occlusions", rects, e) && rects.size() == 1 && rects[0].height == 4,
		      "rect list param read");
		check(get_rects(r.params, "missing", rects, e) && rects.empty(), "missing rect list is empty");
		Request r2;
		check(parse(R"({"v":1,"type":"req","id":1,"cmd":"preview.setBounds","params":{"occlusions":[{"x":1,"y":2,"width":-3,"height":4}]}})",
			    r2, e) &&
			      !get_rects(r2.params, "occlusions", rects, e) && e.code == "invalid_params",
		      "negative rect rejected");
		Request r3;
		check(parse(R"({"v":1,"type":"req","id":1,"cmd":"preview.setBounds","params":{"occlusions":{"x":1}}})", r3, e) &&
			      !get_rects(r3.params, "occlusions", rects, e) && e.code == "invalid_params",
		      "non-array rect list rejected");
	}
	{
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "x", "y");
		const std::string ev = make_event("output.stats", 9, d);
		OBSDataAutoRelease back = obs_data_create_from_json(ev.c_str());
		check(back && std::string(obs_data_get_string(back, "type")) == "evt" && obs_data_get_int(back, "seq") == 9,
		      "event round trip");
	}
	host_log::info("SELFTEST result: %d failure(s)", failures);
	return failures;
}

} // namespace protocol
