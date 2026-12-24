#include "qt_support.hpp"

#include "host_log.hpp"

#ifdef BS_WITH_QT
#include <QApplication>
#include <QEvent>
#include <QTimer>

#include <windows.h>

#include <chrono>
#endif

namespace qt_support {

#ifdef BS_WITH_QT

namespace {
int g_argc = 1;
char g_arg0[] = "broadcast-studio-desktop";
char *g_argv[] = {g_arg0, nullptr};
QApplication *g_app = nullptr;

// (singleShot, not a QTimer object: Qt is delay-loaded, so no data symbol such as staticMetaObject may be used)
void sweep_deferred()
{
	QTimer::singleShot(500, []() {
		QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
		sweep_deferred();
	});
}
} // namespace

bool available()
{
	return true;
}

bool start()
{
	if (g_app)
		return true;
	// Qt finds platforms/qwindows.dll next to the executable (runtime bin\64bit).
	g_app = new QApplication(g_argc, g_argv);
	host_log::info("qt: QApplication created (Qt %s, thread %lu)", qVersion(), GetCurrentThreadId());

	// Q-1: is Qt's event dispatch alive inside our plain Win32 message loop?
	// Qt's Windows dispatcher uses an internal window and posted messages; our
	// loop dispatches them like any other window message. Log when a Qt
	// timer fires; the check runs later in the normal loop, not here.
	const auto created = std::chrono::steady_clock::now();
	QTimer::singleShot(200, [created]() {
		const auto ms =
			std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - created).count();
		host_log::info("qt: event loop alive (QTimer fired after %lld ms inside the Win32 loop)",
			       static_cast<long long>(ms));
	});
	// Objects released with deleteLater() (VST plugin instances) are otherwise never deleted: Qt only does
	// that from an event loop of its own, and ours is the Win32 one.
	sweep_deferred();
	return true;
}

void shutdown()
{
	if (!g_app)
		return;
	delete g_app;
	g_app = nullptr;
	host_log::info("qt: QApplication destroyed");
}

#else

bool available()
{
	return false;
}

bool start()
{
	host_log::error("qt: this build has no Qt support (configure with BS_QT_PREFIX)");
	return false;
}

void shutdown() {}

#endif

} // namespace qt_support
