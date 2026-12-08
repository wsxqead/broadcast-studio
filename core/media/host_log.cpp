#include "host_log.hpp"

#include <util/base.h>

#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <mutex>

#include <share.h>
#include <windows.h>

namespace {

std::mutex g_mutex;
FILE *g_file = nullptr;

void write_line(const char *prefix, const char *text)
{
	using namespace std::chrono;
	const auto now = duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();

	std::lock_guard lock(g_mutex);
	std::fprintf(stdout, "%lld %s%s\n", static_cast<long long>(now), prefix, text);
	std::fflush(stdout);
	if (g_file) {
		std::fprintf(g_file, "%lld %s%s\n", static_cast<long long>(now), prefix, text);
		std::fflush(g_file);
	}
}

void write_formatted(const char *prefix, const char *fmt, va_list args)
{
	char buffer[4096];
	std::vsnprintf(buffer, sizeof(buffer), fmt, args);
	write_line(prefix, buffer);
}

} // namespace

namespace host_log {

void open_file(const std::string &path)
{
	std::lock_guard lock(g_mutex);
	if (g_file)
		std::fclose(g_file);
	// Keep the previous run's log (the next start would overwrite it, and a failed start
	// is exactly the log one needs). Fails harmlessly while another instance has it open.
	if (GetFileAttributesA(path.c_str()) != INVALID_FILE_ATTRIBUTES)
		MoveFileExA(path.c_str(), (path + ".prev").c_str(), MOVEFILE_REPLACE_EXISTING);
	// _fsopen with _SH_DENYWR lets test scripts read the log while the host
	// runs (fopen_s opens files without sharing).
	g_file = _fsopen(path.c_str(), "w", _SH_DENYWR);
}

void close_file()
{
	std::lock_guard lock(g_mutex);
	if (g_file) {
		std::fclose(g_file);
		g_file = nullptr;
	}
}

void info(const char *fmt, ...)
{
	va_list args;
	va_start(args, fmt);
	write_formatted("[HOST] ", fmt, args);
	va_end(args);
}

void error(const char *fmt, ...)
{
	va_list args;
	va_start(args, fmt);
	write_formatted("[HOST][ERROR] ", fmt, args);
	va_end(args);
}

void libobs_handler(int level, const char *fmt, va_list args, void *)
{
	const char *prefix = "[obs] ";
	if (level == LOG_ERROR)
		prefix = "[obs][error] ";
	else if (level == LOG_WARNING)
		prefix = "[obs][warning] ";
	else if (level == LOG_DEBUG)
		return;
	write_formatted(prefix, fmt, args);
}

} // namespace host_log
