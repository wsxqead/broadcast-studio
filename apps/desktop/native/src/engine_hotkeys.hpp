#pragma once

// Shortcuts that plugins, scripts and sources register with libobs (HK-02): listed so the program's own
// shortcuts can point at them, and run on request. The built-in ones (mute, push-to-talk, scene items) are
// left out: the program has its own actions for those. Main thread.

#include <obs.hpp>

#include <string>

namespace engine_hotkeys {

// [{ id, name, owner, kind }]; id is what a binding stores (kind, owner and name, joined by U+001F).
obs_data_array_t *list(); // caller releases
// Presses and releases the named shortcut. false: nothing registered it (now).
bool trigger(const std::string &id);

} // namespace engine_hotkeys
