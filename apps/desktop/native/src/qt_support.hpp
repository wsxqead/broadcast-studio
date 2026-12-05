#pragma once

// Optional minimal QApplication (Phase 4, O-9 / Q-1..Q-7).
// obs-browser calls QCoreApplication::instance() when a page shows a tooltip;
// without a QApplication that is a null pointer. The product UI does not use
// Qt; this only provides the Qt application object that obs-browser expects.
// Qt DLLs are delay-loaded: without --qt they are never loaded.

namespace qt_support {

bool available(); // built with Qt
bool start();     // create QApplication on the main thread; verifies Qt event delivery
void shutdown();  // destroy it (after obs_shutdown)

} // namespace qt_support
