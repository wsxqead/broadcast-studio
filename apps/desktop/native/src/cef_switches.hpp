#pragma once

#include <string>

// The browser component (CEF) contacts its vendor on its own after it starts (component updates, variations,
// reliability reports). obs-browser offers no setting for this and its source is not changed, but CEF reads the
// process command line, so libcef alone is given these extra switches. Pages of browser sources and docks load
// as before.
namespace cef_switches {

// Call before obs-browser is loaded. `libcef` is the full path of libcef.dll; false when it could not be done.
bool apply(const std::wstring &libcef);

} // namespace cef_switches
