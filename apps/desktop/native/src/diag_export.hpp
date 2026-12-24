#pragma once

// The diagnostic report the user may choose to save and send (WP2). Nothing is sent by the program.

#include <filesystem>
#include <string>

namespace diag_export {

// Removes what identifies a person or gives access: the profile folder, user and computer names, URLs (scheme
// kept), e-mail and IPv4 addresses, and key/password/token values.
std::string redact(std::string text, const std::string &profile_dir, const std::string &user,
		   const std::string &computer);

// Writes one UTF-8 text file: program and system facts, then the redacted current and previous log.
bool write(const std::filesystem::path &file, const std::filesystem::path &log_file, const std::string &facts);

} // namespace diag_export
