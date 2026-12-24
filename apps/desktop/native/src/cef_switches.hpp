#pragma once

#include <string>

// The browser component (CEF) contacts its vendor on its own after it starts (component updates, variations,
// reliability reports). obs-browser offers no setting for this and its source is not changed, but CEF reads the
// process command line, so libcef alone is given these extra switches. Pages of browser sources and docks load
// as before.
namespace cef_switches {

// This limits unwanted traffic; it is not a fix for a security flaw, so the browser source stays usable when it
// cannot be applied and the program says so instead.
// Call before obs-browser is loaded. `libcef` is the full path of libcef.dll. Returns "" when applied, else why
// not: "not_loaded" (the library did not load) or "not_found" (it no longer reads its command line this way).
const char *apply(const std::wstring &libcef);

} // namespace cef_switches
