#pragma once

// Keyboard shortcuts (Phase 5.5). Main thread only.
//
// Bindings live in the program settings (app.json "hotkeys", written by
// ConfigService). The UI runs the actions (they are existing commands); the
// host only (1) validates the list, (2) registers the bindings the user
// marked "global" with RegisterHotKey while the program runs, and (3) turns
// WM_HOTKEY and keys pressed while the native preview has the focus into a
// `hotkey.triggered` event. Keys typed into a text field, a dialog or a
// browser dock never trigger an action (those keys do not reach either path).

#include <obs.hpp>

#include <functional>
#include <map>
#include <string>
#include <vector>

#include <windows.h>

namespace hotkeys {

struct Binding {
	std::string action; // allow-list (kActions)
	std::string arg;    // scene id / audio channel id for scene.select / audio.toggleMute
	std::string code;   // KeyboardEvent.code style key name ("KeyS", "F5", "Numpad1", ...)
	bool ctrl = false, alt = false, shift = false;
	bool global = false; // registered system-wide (only when the user turns it on)
	UINT vk = 0;         // filled by parse()
};

// Checks a list (from the UI or the settings file). Errors "reason|detail":
// invalid|<field>, unknown_action|a, unknown_key|code, needs_modifier|chord,
// reserved|chord (editor / text editing keys), duplicate|chord, limit|n.
bool parse(obs_data_array_t *list, std::vector<Binding> &out, std::string &error);
obs_data_array_t *to_json(const std::vector<Binding> &list); // caller releases
std::string chord(const Binding &b);                         // "Ctrl+Shift+KeyS" (logs, errors)
const std::vector<std::string> &actions();

class Service {
public:
	using TriggerFn = std::function<void(const Binding &b, const char *source)>;
	~Service() { clear(); }
	void init(HWND hwnd, TriggerFn on_trigger)
	{
		hwnd_ = hwnd;
		on_trigger_ = std::move(on_trigger);
	}
	// Replaces the bindings; registers the global ones. Result per binding:
	// "" (local or registered) or "taken" (another program owns the chord).
	std::vector<std::string> apply(const std::vector<Binding> &list);
	const std::vector<std::string> &results() const { return results_; }
	const std::vector<Binding> &bindings() const { return list_; }
	void clear(); // unregisters every global binding (shutdown)
	bool on_hotkey(WPARAM id); // WM_HOTKEY
	// A key pressed while the native preview has the focus (after the editor
	// declined it): a local binding with this chord triggers.
	bool on_preview_key(UINT vk, bool shift, bool ctrl, bool alt);
	size_t registered() const { return registered_.size(); }
	// Push-to-talk / push-to-mute are held keys, not presses: the host asks for
	// their state on a timer (GetAsyncKeyState of the bound keys only, no
	// keyboard hook). `focused` = this program has the foreground (a binding
	// that is not global counts only then). Channel id -> should be muted now.
	bool has_push() const;
	std::map<std::string, bool> push_mutes(bool focused, bool suppressed = false) const;

private:
	HWND hwnd_ = nullptr;
	TriggerFn on_trigger_;
	std::vector<Binding> list_;
	std::vector<std::string> results_;
	std::vector<int> registered_; // RegisterHotKey ids (index + 1)
};

int self_test();

} // namespace hotkeys
