#pragma once

// A PNG of the Program picture, or of one source, at its own size (WP2).

#include <cstdint>
#include <filesystem>
#include <string>

namespace screenshot {

// source_name empty: the Program picture. Writes "Screenshot <date time>.png" into folder without replacing a
// file. Main thread. false: error holds a protocol message code ("no_picture", "write_failed").
bool save(const std::string &source_name, const std::filesystem::path &folder, std::filesystem::path &file,
	  std::string &error);

// The same picture as data, for remote control: scaled to width x height (0: the source's size), "png" or "jpg".
bool encode(const std::string &source_name, uint32_t width, uint32_t height, const std::string &format, int quality,
	    std::string &data_url, std::string &error);

} // namespace screenshot
