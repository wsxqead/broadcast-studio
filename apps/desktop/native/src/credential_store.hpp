#pragma once

// Stream keys in the Windows Credential Manager (docs/26 §4, D-46).
// Generic credentials of the current user, persisted on this machine only.
// Target name: "<prefix>/<scope>/stream/<presetId>". The scope is a random id
// stored in app.json, so separate settings folders (tests) never share keys.
// Values are never logged, returned to the UI or written to settings files.

#include <string>
#include <vector>

namespace credential_store {

constexpr size_t kMaxSecretBytes = 512;

// prefix: product name (dev builds add " (dev)"), from product.json.
void configure(const std::string &prefix, const std::string &scope);

// `comment` is stored with the credential (visible in Windows' Credential
// Manager). Phase 5.4: template test keys are marked "test key" so they can be
// told apart from keys a user typed.
bool set(const std::string &preset_id, const std::string &value, std::string &error, const std::string &comment = "");
bool get(const std::string &preset_id, std::string &value); // false if none
bool exists(const std::string &preset_id);
bool remove(const std::string &preset_id); // true if it existed

// Credentials of this program (target "<prefix>/..."): names and comments only, never values.
struct Entry {
	std::string target;
	std::string scope;
	std::string comment;
	std::string written; // local time of the last write, "YYYY-MM-DD HH:MM"
};
std::vector<Entry> list_mine();
// Deletes the credentials of one scope (one settings folder) and nothing else.
// Returns the number deleted.
int purge_scope(const std::string &scope);
std::string target_of(const std::string &preset_id); // UTF-8 target name (not secret), for logs
// Copies the credentials of one scope from another prefix (the old program name). An existing target is kept.
// Returns the number copied. The values stay inside this function.
int copy_scope(const std::string &from_prefix, const std::string &to_prefix, const std::string &scope);

int self_test(); // writes, reads and deletes one test credential

} // namespace credential_store
