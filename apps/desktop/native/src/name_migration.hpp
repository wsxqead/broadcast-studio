#pragma once
// WP5: the identity changed from the development name to the product name (D-127). What a user of the old name
// stored is copied once; nothing of the old name is changed or deleted.
#include <filesystem>
#include <string>

namespace name_migration {

struct Names {
	// Settings bases (they hold settings\ and instances\) and, for an installed copy, the local data folders.
	std::filesystem::path old_base, new_base, old_local, new_local;
	std::string old_prefix, new_prefix; // credential target prefixes
};

// Does nothing when the new settings folder exists or the old one does not. Returns the number of stream keys
// copied, or -1 when nothing had to be done. `log` receives one line per step (never a secret).
int run(const Names &n);

// An older program that saves a collection drops what only a newer one knows. So the first start of another
// version copies the settings to <base>\backup\before-<this version> first; restoring is copying them back.
// `settings` is <base>\settings. Returns true when a copy was made.
bool backup_on_version_change(const std::filesystem::path &settings, const std::string &version);

int self_test(const std::filesystem::path &temp);

} // namespace name_migration
