#pragma once

// Stream keys in the Windows Credential Manager (docs/26 §4, D-46).
// Generic credentials of the current user, persisted on this machine only.
// Target name: "<prefix>/<scope>/stream/<presetId>". The scope is a random id
// stored in app.json, so separate settings folders (tests) never share keys.
// Values are never logged, returned to the UI or written to settings files.

#include <string>

namespace credential_store {

constexpr size_t kMaxSecretBytes = 512;

// prefix: product name (dev builds add " (dev)"), from product.json.
void configure(const std::string &prefix, const std::string &scope);

bool set(const std::string &preset_id, const std::string &value, std::string &error);
bool get(const std::string &preset_id, std::string &value); // false if none
bool exists(const std::string &preset_id);
bool remove(const std::string &preset_id); // true if it existed

int self_test(); // writes, reads and deletes one test credential

} // namespace credential_store
