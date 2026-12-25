#pragma once

#include <cstdarg>
#include <string>

// Thread-safe logging shared by host code and the libobs log handler.
// Host lines carry a "[HOST]" prefix so test scripts can grep them; libobs
// lines are written unchanged. Output goes to stdout and an optional file.
namespace host_log {

void open_file(const std::string &path);
void close_file();

// printf-style host log line ("[HOST] ..." on stdout and in the file)
void info(const char *fmt, ...);
void error(const char *fmt, ...);

// A value that must never reach the log (a stream key inside an address, a password): every later
// line, the libraries' own included, has it replaced by ***. Values shorter than 4 are ignored.
void add_secret(const std::string &value);
// `text` with those values replaced by ***.
std::string masked(const std::string &text);

// Text with every http(s) URL cut to scheme://host[:port] (used for libobs/obs-browser lines, O-16).
std::string origin_only(const char *text);

// Installed with base_set_log_handler(); receives every libobs log line.
void libobs_handler(int level, const char *fmt, va_list args, void *param);

} // namespace host_log
