#include "hotkeys.hpp"

#include "host_log.hpp"

#include <algorithm>
#include <cstring>

namespace hotkeys {
namespace {

constexpr size_t kMaxBindings = 64;

const std::vector<std::string> kActions = {"stream.start", "stream.stop",      "record.start", "record.stop",
					   "scene.select", "audio.toggleMute", "preview.toggle",
					   "studio.toggle", "studio.transition",
					   "record.pause", "record.unpause", "record.split",
					   "replay.start", "replay.stop", "replay.save",
					   "media.playPause", "media.restart",
					   "audio.pushToTalk", "audio.pushToMute",
					   "source.toggle", "filter.toggle", "record.chapter",
					   "screenshot.program", "screenshot.source",
					   "virtualcam.start", "virtualcam.stop", "transition.quick",
					   "audio.mute", "audio.unmute", "media.stop", "media.next", "media.previous",
					   "source.show", "source.hide", "item.toggle",
						   "engine.hotkey"};

bool is_push(const std::string &action)
{
	return action.rfind("audio.pushTo", 0) == 0;
}

bool needs_arg(const std::string &action)
{
	return action == "scene.select" || action == "audio.toggleMute" || action == "audio.mute" || action == "audio.unmute" ||
	       action.rfind("media.", 0) == 0 || is_push(action) || action.rfind("source.", 0) == 0 || action == "item.toggle" ||
	       action == "transition.quick" || action == "filter.toggle" || action == "screenshot.source" ||
		       action == "engine.hotkey";
}

// KeyboardEvent.code -> virtual key. Arrows, Escape, Tab, Enter, Backspace and
// Delete are left out on purpose: the preview editor and text fields use them.
UINT vk_of(const std::string &code)
{
	if (code.size() == 4 && code.rfind("Key", 0) == 0 && code[3] >= 'A' && code[3] <= 'Z')
		return static_cast<UINT>(code[3]);
	if (code.size() == 6 && code.rfind("Digit", 0) == 0 && code[5] >= '0' && code[5] <= '9')
		return static_cast<UINT>(code[5]);
	if (code.size() == 7 && code.rfind("Numpad", 0) == 0 && code[6] >= '0' && code[6] <= '9')
		return static_cast<UINT>(VK_NUMPAD0 + (code[6] - '0'));
	if (code.size() >= 2 && code.size() <= 3 && code[0] == 'F') {
		const int n = std::atoi(code.c_str() + 1);
		if (n >= 1 && n <= 24 && std::to_string(n) == code.substr(1))
			return static_cast<UINT>(VK_F1 + n - 1);
	}
	static const std::pair<const char *, UINT> kNamed[] = {
		{"Space", VK_SPACE},         {"Insert", VK_INSERT},          {"Home", VK_HOME},
		{"End", VK_END},             {"PageUp", VK_PRIOR},           {"PageDown", VK_NEXT},
		{"Pause", VK_PAUSE},         {"NumpadAdd", VK_ADD},          {"NumpadSubtract", VK_SUBTRACT},
		{"NumpadMultiply", VK_MULTIPLY}, {"NumpadDivide", VK_DIVIDE}, {"NumpadDecimal", VK_DECIMAL},
		{"Minus", VK_OEM_MINUS},     {"Equal", VK_OEM_PLUS},         {"BracketLeft", VK_OEM_4},
		{"BracketRight", VK_OEM_6},  {"Semicolon", VK_OEM_1},        {"Quote", VK_OEM_7},
		{"Comma", VK_OEM_COMMA},     {"Period", VK_OEM_PERIOD},      {"Slash", VK_OEM_2},
		{"Backquote", VK_OEM_3},     {"Backslash", VK_OEM_5}};
	for (const auto &[name, vk] : kNamed)
		if (code == name)
			return vk;
	return 0;
}

bool is_function_key(UINT vk)
{
	return vk >= VK_F1 && vk <= VK_F24;
}

// Chords the program itself uses (preview editor undo/redo, text editing,
// closing the window). Arrow keys are not bindable at all (vk_of).
bool reserved(const Binding &b)
{
	const bool only_ctrl = b.ctrl && !b.alt && !b.shift;
	if (only_ctrl && (b.vk == 'Z' || b.vk == 'Y' || b.vk == 'A' || b.vk == 'C' || b.vk == 'V' || b.vk == 'X'))
		return true;
	if (b.ctrl && b.shift && !b.alt && b.vk == 'Z')
		return true;
	if (b.alt && !b.ctrl && !b.shift && b.vk == VK_F4)
		return true;
	return false;
}

std::string fail(const char *reason, const std::string &detail)
{
	return std::string(reason) + "|" + detail;
}

} // namespace

const std::vector<std::string> &actions()
{
	return kActions;
}

std::string chord(const Binding &b)
{
	std::string s;
	if (b.ctrl)
		s += "Ctrl+";
	if (b.alt)
		s += "Alt+";
	if (b.shift)
		s += "Shift+";
	return s + b.code;
}

bool parse(obs_data_array_t *list, std::vector<Binding> &out, std::string &error)
{
	out.clear();
	const size_t n = list ? obs_data_array_count(list) : 0;
	if (n > kMaxBindings) {
		error = fail("limit", std::to_string(kMaxBindings));
		return false;
	}
	for (size_t i = 0; i < n; ++i) {
		OBSDataAutoRelease d = obs_data_array_item(list, i);
		Binding b;
		b.action = obs_data_get_string(d, "action");
		b.arg = obs_data_get_string(d, "arg");
		b.code = obs_data_get_string(d, "code");
		b.ctrl = obs_data_get_bool(d, "ctrl");
		b.alt = obs_data_get_bool(d, "alt");
		b.shift = obs_data_get_bool(d, "shift");
		b.global = obs_data_get_bool(d, "global");
		if (std::find(kActions.begin(), kActions.end(), b.action) == kActions.end()) {
			error = fail("unknown_action", b.action);
			return false;
		}
		if (needs_arg(b.action) ? (b.arg.empty() || b.arg.size() > 384) : !b.arg.empty()) {
			error = fail("invalid", "arg");
			return false;
		}
		b.vk = vk_of(b.code);
		if (!b.vk) {
			error = fail("unknown_key", b.code);
			return false;
		}
		// A plain key would fire while typing anywhere (global) or steal common
		// keys: Ctrl or Alt is required, except for the function keys.
		if (!b.ctrl && !b.alt && !is_function_key(b.vk) && !is_push(b.action)) {
			error = fail("needs_modifier", chord(b));
			return false;
		}
		if (reserved(b)) {
			error = fail("reserved", chord(b));
			return false;
		}
		for (const auto &o : out)
			if (o.vk == b.vk && o.ctrl == b.ctrl && o.alt == b.alt && o.shift == b.shift) {
				error = fail("duplicate", chord(b));
				return false;
			}
		out.push_back(std::move(b));
	}
	return true;
}

obs_data_array_t *to_json(const std::vector<Binding> &list)
{
	obs_data_array_t *arr = obs_data_array_create();
	for (const auto &b : list) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "action", b.action.c_str());
		if (!b.arg.empty())
			obs_data_set_string(d, "arg", b.arg.c_str());
		obs_data_set_string(d, "code", b.code.c_str());
		obs_data_set_bool(d, "ctrl", b.ctrl);
		obs_data_set_bool(d, "alt", b.alt);
		obs_data_set_bool(d, "shift", b.shift);
		obs_data_set_bool(d, "global", b.global);
		obs_data_array_push_back(arr, d);
	}
	return arr;
}

void Service::clear()
{
	for (int id : registered_)
		UnregisterHotKey(hwnd_, id);
	if (!registered_.empty())
		host_log::info("hotkeys: %zu global binding(s) unregistered", registered_.size());
	registered_.clear();
}

std::vector<std::string> Service::apply(const std::vector<Binding> &list)
{
	clear();
	list_ = list;
	results_.assign(list_.size(), "");
	for (size_t i = 0; i < list_.size(); ++i) {
		const Binding &b = list_[i];
		if (!b.global || !hwnd_ || is_push(b.action))
			continue;
		const UINT mods = MOD_NOREPEAT | (b.ctrl ? MOD_CONTROL : 0) | (b.alt ? MOD_ALT : 0) | (b.shift ? MOD_SHIFT : 0);
		const int id = static_cast<int>(i) + 1;
		if (RegisterHotKey(hwnd_, id, mods, b.vk)) {
			registered_.push_back(id);
		} else {
			results_[i] = "taken";
			host_log::info("hotkeys: global %s not registered (error %lu: in use by another program?)", chord(b).c_str(),
				       GetLastError());
		}
	}
	host_log::info("hotkeys: %zu binding(s), %zu global registered", list_.size(), registered_.size());
	return results_;
}

bool Service::on_hotkey(WPARAM id)
{
	const size_t i = static_cast<size_t>(id) - 1;
	if (id == 0 || i >= list_.size() || !list_[i].global || is_push(list_[i].action))
		return false;
	if (on_trigger_)
		on_trigger_(list_[i], "global");
	return true;
}

bool Service::on_preview_key(UINT vk, bool shift, bool ctrl, bool alt)
{
	for (const auto &b : list_)
		if (!b.global && !is_push(b.action) && b.vk == vk && b.ctrl == ctrl && b.alt == alt && b.shift == shift) {
			if (on_trigger_)
				on_trigger_(b, "preview");
			return true;
		}
	return false;
}

bool Service::has_push() const
{
	return std::any_of(list_.begin(), list_.end(), [](const Binding &b) { return is_push(b.action); });
}

std::map<std::string, bool> Service::push_mutes(bool focused, bool suppressed) const
{
	const auto down = [](int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; };
	// Several keys may name one channel: muted while any mute key is held, or
	// while it has talk keys and none of them is held.
	struct Keys {
		bool talk_bound = false, talking = false, muting = false;
	};
	std::map<std::string, Keys> keys;
	for (const auto &b : list_) {
		if (!is_push(b.action))
			continue;
		// The binding's modifiers must be held; others held along do not matter.
		// Suppressed shortcuts count as not held: a talk key then leaves its channel muted.
		const bool held = !suppressed && (b.global || focused) && down(static_cast<int>(b.vk)) && (!b.ctrl || down(VK_CONTROL)) &&
				  (!b.alt || down(VK_MENU)) && (!b.shift || down(VK_SHIFT));
		Keys &k = keys[b.arg];
		if (b.action == "audio.pushToTalk")
			k.talk_bound = true, k.talking = k.talking || held;
		else
			k.muting = k.muting || held;
	}
	std::map<std::string, bool> muted;
	for (const auto &[channel, k] : keys)
		muted[channel] = k.muting || (k.talk_bound && !k.talking);
	return muted;
}

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s hotkeys: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	const auto run = [](const char *json, std::string &err) {
		OBSDataAutoRelease d = obs_data_create_from_json(json);
		OBSDataArrayAutoRelease arr = obs_data_get_array(d, "l");
		std::vector<Binding> out;
		err.clear();
		const bool ok = parse(arr, out, err);
		return ok ? static_cast<int>(out.size()) : -1;
	};
	std::string e;
	check(run(R"({"l":[{"action":"stream.start","code":"KeyS","ctrl":true,"shift":true},{"action":"record.start","code":"F9"},)"
		  R"({"action":"scene.select","arg":"scene-1","code":"Digit1","alt":true,"global":true}]})",
		  e) == 3,
	      "valid list");
	check(run(R"({"l":[{"action":"studio.toggle","code":"F7"},{"action":"studio.transition","code":"KeyT","ctrl":true}]})", e) == 2,
	      "studio shortcuts");
	check(run(R"({"l":[{"action":"stream.start","code":"KeyS"}]})", e) < 0 && e.rfind("needs_modifier|", 0) == 0,
	      "plain letter refused");
	check(run(R"({"l":[{"action":"preview.toggle","code":"KeyZ","ctrl":true}]})", e) < 0 && e.rfind("reserved|", 0) == 0,
	      "Ctrl+Z (editor undo) refused");
	check(run(R"({"l":[{"action":"preview.toggle","code":"ArrowLeft","ctrl":true}]})", e) < 0 &&
		      e.rfind("unknown_key|", 0) == 0,
	      "arrow keys not bindable");
	check(run(R"({"l":[{"action":"stream.start","code":"F5"},{"action":"stream.stop","code":"F5"}]})", e) < 0 &&
		      e.rfind("duplicate|", 0) == 0,
	      "duplicate chord refused");
	check(run(R"({"l":[{"action":"scene.select","code":"F6"}]})", e) < 0 && e == "invalid|arg", "scene.select needs a scene");
	check(run(R"({"l":[{"action":"audio.pushToTalk","arg":"global:mic","code":"KeyV"}]})", e) == 1, "push key needs no modifier");
	check(run(R"({"l":[{"action":"app.quit","code":"F6"}]})", e) < 0 && e.rfind("unknown_action|", 0) == 0,
	      "action allow-list");
	return failures;
}

} // namespace hotkeys
