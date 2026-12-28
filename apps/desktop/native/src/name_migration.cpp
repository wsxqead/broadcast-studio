#include "name_migration.hpp"

#include "credential_store.hpp"
#include "host_log.hpp"
#include "product.hpp"

#include <obs.h>

#include <fstream>
#include <sstream>
#include <vector>

namespace fs = std::filesystem;

namespace name_migration {
namespace {

std::string scope_of(const fs::path &app_json)
{
	std::ifstream in(app_json, std::ios::binary);
	if (!in)
		return {};
	std::ostringstream ss;
	ss << in.rdbuf();
	obs_data_t *app = obs_data_create_from_json(ss.str().c_str());
	if (!app)
		return {};
	const std::string scope = obs_data_get_string(app, "credentialScope");
	obs_data_release(app);
	return scope;
}

// Copy under a temporary name first, so that a half-made copy is never taken for the settings of this program.
bool copy_folder(const fs::path &from, const fs::path &to)
{
	std::error_code ec;
	if (!fs::is_directory(from, ec) || fs::exists(to, ec))
		return true;
	fs::path part = to;
	part += L".migrating";
	fs::remove_all(part, ec);
	fs::create_directories(to.parent_path(), ec);
	fs::copy(from, part, fs::copy_options::recursive | fs::copy_options::skip_symlinks, ec);
	if (!ec)
		fs::rename(part, to, ec);
	if (ec) {
		host_log::error("MIGRATE: could not copy a folder of the old name (%s)", ec.message().c_str());
		fs::remove_all(part, ec);
		return false;
	}
	return true;
}

} // namespace

int run(const Names &n)
{
	std::error_code ec;
	if (fs::exists(n.new_base / L"settings", ec) || !fs::is_directory(n.old_base / L"settings", ec))
		return -1;
	std::vector<std::string> scopes{scope_of(n.old_base / L"settings" / L"app.json")};
	for (fs::directory_iterator it(n.old_base / L"instances", ec), end; !ec && it != end; it.increment(ec))
		scopes.push_back(scope_of(it->path() / L"settings" / L"app.json"));
	// Keys first: the settings folder is what marks the move as done.
	int keys = 0;
	for (const auto &scope : scopes)
		keys += credential_store::copy_scope(n.old_prefix, n.new_prefix, scope);
	if (!n.old_local.empty())
		for (const wchar_t *folder : {L"webview-data", L"browser-docks", L"module-config", L"instances"})
			copy_folder(n.old_local / folder, n.new_local / folder);
	copy_folder(n.old_base / L"instances", n.new_base / L"instances");
	if (copy_folder(n.old_base / L"settings", n.new_base / L"settings"))
		host_log::info("MIGRATE: settings of the old program name copied, %d stored key(s)", keys);
	return keys;
}

bool backup_on_version_change(const fs::path &settings, const std::string &version)
{
	std::error_code ec;
	const fs::path marker = settings / L"last-version.txt";
	std::string last;
	std::getline(std::ifstream(marker), last);
	if (last == version)
		return false;
	bool copied = false;
	// Settings of a version from before this file existed count as another version too.
	if (fs::exists(settings / L"app.json", ec)) {
		const fs::path to = settings.parent_path() / L"backup" / (L"before-" + fs::path(version).wstring());
		fs::remove_all(to, ec);
		fs::create_directories(to, ec);
		copied = true;
		for (fs::directory_iterator it(settings, ec), end; !ec && it != end; it.increment(ec)) {
			if (it->path().filename() == L".in-use") // held open by the running program
				continue;
			std::error_code copy_ec;
			fs::copy(it->path(), to / it->path().filename(), fs::copy_options::recursive, copy_ec);
			copied = copied && !copy_ec;
		}
		if (copied)
			host_log::info("BACKUP: settings copied before the first run of this version");
		else
			host_log::error("BACKUP: the settings could not be copied");
	}
	std::ofstream(marker, std::ios::trunc) << version << '\n';
	return copied;
}

int self_test(const fs::path &temp)
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		if (!ok) {
			++failures;
			host_log::error("SELFTEST name_migration FAIL: %s", what);
		}
	};
	std::error_code ec;
	fs::remove_all(temp, ec);
	Names n;
	n.old_base = temp / L"old";
	n.new_base = temp / L"new";
	n.old_local = temp / L"old-local";
	n.new_local = temp / L"new-local";
	n.old_prefix = "bs-selftest-old";
	n.new_prefix = "bs-selftest-new";
	// A second backslash makes the name invalid: Windows then creates no mutex, and neither a second start nor
	// the installer sees the running program.
	for (const wchar_t *name : {product::kMutexW, product::kRunningMutexW}) {
		const std::wstring_view v(name);
		check(v.starts_with(L"Local\\") && v.find(L'\\', 6) == std::wstring_view::npos, "mutex name is valid");
	}
	check(run(n) == -1, "nothing to move");
	fs::create_directories(n.old_base / L"settings", ec);
	fs::create_directories(n.old_local / L"browser-docks", ec);
	std::ofstream(n.old_base / L"settings" / L"app.json") << R"({"credentialScope":"migrate-test"})";
	std::ofstream(n.old_local / L"browser-docks" / L"a.txt") << "a";
	std::string err, value;
	credential_store::configure(n.old_prefix, "migrate-test");
	check(credential_store::set("p1", "not-a-real-key", err, "test key"), "write the old key");
	check(run(n) == 1, "one key moved");
	check(fs::exists(n.new_base / L"settings" / L"app.json", ec) && fs::exists(n.new_local / L"browser-docks" / L"a.txt", ec),
	      "settings and local data copied");
	check(fs::exists(n.old_base / L"settings" / L"app.json", ec), "old settings kept");
	credential_store::configure(n.new_prefix, "migrate-test");
	check(credential_store::get("p1", value) && value == "not-a-real-key", "the key is readable under the new name");
	check(run(n) == -1, "runs once");
	credential_store::remove("p1");
	credential_store::configure(n.old_prefix, "migrate-test");
	check(credential_store::remove("p1"), "old key kept until removed here");
	credential_store::configure("app", "default");
	const fs::path settings = n.new_base / L"settings";
	check(backup_on_version_change(settings, "1.0.0") && fs::exists(n.new_base / L"backup" / L"before-1.0.0" / L"app.json", ec),
	      "settings backed up before a new version");
	check(!backup_on_version_change(settings, "1.0.0"), "no backup for the same version");
	check(backup_on_version_change(settings, "0.9.0"), "a rollback is backed up too");
	fs::remove_all(temp, ec);
	host_log::info("SELFTEST name_migration: %d failure(s)", failures);
	return failures;
}

} // namespace name_migration
