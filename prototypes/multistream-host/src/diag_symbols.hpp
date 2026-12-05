#pragma once

// Diagnostics only (Phase 3.1): resolves return addresses to
// "module!function+0x.. (file:line)" with DbgHelp, using the PDBs of the OBS
// build tree (their paths are embedded in the DLLs). Not product code.
// DbgHelp is not thread-safe: call from one thread (the main thread).

#include <string>

namespace diag {

void symbols_init();
std::string symbolize(const void *address);
// Short form without file/line, used as a grouping key.
std::string symbol_name(const void *address);

} // namespace diag
