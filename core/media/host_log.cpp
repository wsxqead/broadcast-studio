#include "host_log.hpp"

#include <util/base.h>

#include <algorithm>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include <share.h>
#include <windows.h>

namespace {

std::mutex g_mutex;
FILE *g_file = nullptr;

std::vector<std::string> g_secrets; // under g_mutex

std::string mask(std::string text) // g_mutex held
{
	for (const auto &secret : g_secrets)
		for (size_t at = 0; (at = text.find(secret, at)) != std::string::npos; at += 3)
			text.replace(at, secret.size(), "***");
	return text;
}

void write_line(const char *prefix, const char *raw)
{
	using namespace std::chrono;
	const auto now = duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();

	std::lock_guard lock(g_mutex);
	const std::string clean = mask(raw);
	const char *text = clean.c_str();
	std::fprintf(stdout, "%lld %s%s\n", static_cast<long long>(now), prefix, text);
	std::fflush(stdout);
	if (g_file) {
		std::fprintf(g_file, "%lld %s%s\n", static_cast<long long>(now), prefix, text);
		std::fflush(g_file);
	}
}

// Phase 8 (O-16): lines that come from libobs/obs-browser (e.g. a page's JavaScript error carries the page
// URL) may contain a widget URL with an access token. Keep scheme://host[:port], drop path, query, fragment
// and user:pass@. Web analogy: a log filter that strips query strings from access-log lines.
std::string origin_only_impl(const char *text)
{
	std::string in(text), out;
	size_t i = 0;
	while (i < in.size()) {
		const size_t h = in.find("http", i);
		size_t p = std::string::npos;
		if (h != std::string::npos) {
			if (in.compare(h, 7, "http://") == 0)
				p = h + 7;
			else if (in.compare(h, 8, "https://") == 0)
				p = h + 8;
		}
		if (p == std::string::npos) {
			if (h == std::string::npos) {
				out.append(in, i, std::string::npos);
				break;
			}
			out.append(in, i, h + 4 - i); // "http" that is not a URL
			i = h + 4;
			continue;
		}
		out.append(in, i, p - i);
		size_t e = p;
		while (e < in.size() && std::strchr(" \t\"'<>)]},;\r\n", in[e]) == nullptr)
			e++;
		std::string url = in.substr(p, e - p);
		const size_t end_auth = url.find_first_of("/?#");
		std::string auth = url.substr(0, end_auth);
		if (const size_t at = auth.rfind('@'); at != std::string::npos)
			auth.erase(0, at + 1);
		out += auth;
		if (end_auth != std::string::npos)
			out += "/...";
		i = e;
	}
	return out;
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

std::string origin_only(const char *text) { return origin_only_impl(text); }

std::string masked(const std::string &text)
{
	std::lock_guard lock(g_mutex);
	return mask(text);
}

void add_secret(const std::string &value)
{
	if (value.size() < 4)
		return;
	std::lock_guard lock(g_mutex);
	if (std::find(g_secrets.begin(), g_secrets.end(), value) == g_secrets.end())
		g_secrets.push_back(value);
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
	char buffer[4096];
	std::vsnprintf(buffer, sizeof(buffer), fmt, args);
	write_line(prefix, origin_only_impl(buffer).c_str());
}

} // namespace host_log
