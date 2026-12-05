#pragma once

// Diagnostics only (Phase 3.1): finds the libobs allocation that is still
// alive at shutdown (bnum_allocs != 0). Not product code.
//
// libobs' bmalloc/brealloc/bfree (obs.dll) call the CRT's _aligned_malloc /
// _aligned_realloc / _aligned_free. install() redirects obs.dll's import table
// entries for those three functions, in this process's memory only (no file
// on disk and no OBS source is changed), to wrappers that record each live
// block with its allocation call stack. report() prints the blocks still
// alive, grouped by stack. Call install() before obs_startup() and report()
// after obs_shutdown().

namespace diag {

bool alloc_tracker_install();
void alloc_tracker_report(const char *label);

} // namespace diag
