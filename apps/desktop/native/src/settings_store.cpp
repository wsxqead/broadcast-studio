#include "settings_store.hpp"

#include "host_log.hpp"

#include <windows.h>

#include <ctime>
#include <fstream>
#include <random>
#include <sstream>

namespace fs = std::filesystem;

namespace {

const std::map<std::string, std::string> &kind_dirs()
{
	static const std::map<std::string, std::string> dirs = {
		{"profile", "profiles"},
		{"sceneCollection", "scene-collections"},
		{"streamPreset", "presets/stream"},
		{"recordingPreset", "presets/recording"},
		{"audioPreset", "presets/audio"},
		{"workspace", "workspaces"},
	};
	return dirs;
}

fs::path p8(const std::string &s)
{
	return fs::path(std::u8string(s.begin(), s.end()));
}

std::string utf8(const fs::path &p)
{
	const auto s = p.u8string();
	return std::string(s.begin(), s.end());
}

std::string read_text(const fs::path &file, bool &ok)
{
	std::ifstream in(file, std::ios::binary);
	ok = static_cast<bool>(in);
	std::ostringstream ss;
	ss << in.rdbuf();
	return ss.str();
}

std::string stamp()
{
	char buf[32];
	const std::time_t now = std::time(nullptr);
	std::tm tm{};
	localtime_s(&tm, &now);
	std::strftime(buf, sizeof(buf), "%Y%m%d-%H%M%S", &tm);
	return buf;
}

// IDs are UUIDs we generated; anything else is not used as a file name.
bool safe_id(const std::string &id)
{
	if (id.empty() || id.size() > 64)
		return false;
	for (char c : id)
		if (!(isalnum(static_cast<unsigned char>(c)) || c == '-'))
			return false;
	return true;
}

} // namespace

const std::vector<std::string> &SettingsStore::kinds()
{
	static const std::vector<std::string> k = {"profile",        "sceneCollection", "streamPreset",
						   "recordingPreset", "audioPreset",     "workspace"};
	return k;
}

bool SettingsStore::is_kind(const std::string &kind)
{
	return kind_dirs().count(kind) != 0;
}

fs::path SettingsStore::dir_of(const std::string &kind) const
{
	return root_ / p8(kind_dirs().at(kind));
}

fs::path SettingsStore::file_of(const std::string &kind, const std::string &id) const
{
	return dir_of(kind) / p8(id + ".json");
}

std::string SettingsStore::new_id()
{
	std::random_device rd;
	std::mt19937_64 gen((static_cast<uint64_t>(rd()) << 32) ^ rd());
	uint64_t a = gen(), b = gen();
	a = (a & 0xFFFFFFFFFFFF0FFFull) | 0x0000000000004000ull; // version 4
	b = (b & 0x3FFFFFFFFFFFFFFFull) | 0x8000000000000000ull; // variant
	char buf[40];
	std::snprintf(buf, sizeof(buf), "%08x-%04x-%04x-%04x-%012llx", static_cast<unsigned>(a >> 32),
		      static_cast<unsigned>((a >> 16) & 0xFFFF), static_cast<unsigned>(a & 0xFFFF),
		      static_cast<unsigned>(b >> 48), static_cast<unsigned long long>(b & 0xFFFFFFFFFFFFull));
	return buf;
}

std::string SettingsStore::now_iso()
{
	char buf[32];
	const std::time_t now = std::time(nullptr);
	std::tm tm{};
	gmtime_s(&tm, &now);
	std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm);
	return buf;
}

bool SettingsStore::migrate(obs_data_t *doc, const std::string &kind)
{
	long long v = obs_data_has_user_value(doc, "version") ? obs_data_get_int(doc, "version") : 0;
	if (v == 0) {
		// v0 (pre-release drafts): no version field; profiles listed outputs as
		// "streamPresetIds": [{"id": ...}] instead of "outputs".
		if (!obs_data_has_user_value(doc, "schema"))
			obs_data_set_string(doc, "schema", kind.c_str());
		if (kind == "profile" && obs_data_has_user_value(doc, "streamPresetIds")) {
			OBSDataArrayAutoRelease old = obs_data_get_array(doc, "streamPresetIds");
			OBSDataArrayAutoRelease outs = obs_data_array_create();
			for (size_t i = 0; i < obs_data_array_count(old); ++i) {
				OBSDataAutoRelease it = obs_data_array_item(old, i);
				OBSDataAutoRelease o = obs_data_create();
				obs_data_set_string(o, "streamPresetId", obs_data_get_string(it, "id"));
				obs_data_set_bool(o, "enabled", true);
				obs_data_array_push_back(outs, o);
			}
			obs_data_set_array(doc, "outputs", outs);
			obs_data_erase(doc, "streamPresetIds");
		}
		v = 1;
		obs_data_set_int(doc, "version", v);
	}
	return v == kVersion;
}

OBSData SettingsStore::read_file(const fs::path &file, const std::string &kind, bool &newer)
{
	newer = false;
	bool ok = false;
	const std::string text = read_text(file, ok);
	if (!ok || text.empty())
		return nullptr;
	OBSDataAutoRelease d = obs_data_create_from_json(text.c_str());
	if (!d)
		return nullptr;
	const std::string schema = obs_data_get_string(d, "schema");
	if (!schema.empty() && schema != kind)
		return nullptr; // a file of another kind in this folder
	const long long v = obs_data_has_user_value(d, "version") ? obs_data_get_int(d, "version") : 0;
	if (v > kVersion) {
		newer = true; // written by a newer program: use it, never overwrite it
		return OBSData(d.Get());
	}
	if (v < kVersion) {
		// Keep the original before upgrading it.
		std::error_code ec;
		fs::create_directories(root_ / "backup", ec);
		fs::copy_file(file, root_ / "backup" / p8(utf8(file.filename()) + ".v" + std::to_string(v) + "." + stamp()),
			      fs::copy_options::overwrite_existing, ec);
		if (!migrate(d, kind))
			return nullptr;
		notices_.push_back({utf8(fs::relative(file, root_)), "migrated", "v" + std::to_string(v) + " -> v" + std::to_string(kVersion)});
		std::string err;
		write_atomic(file, obs_data_get_json_pretty(d), err);
	}
	if (kind != "app" && std::string(obs_data_get_string(d, "id")).empty())
		return nullptr;
	return OBSData(d.Get());
}

void SettingsStore::quarantine(const fs::path &file)
{
	std::error_code ec;
	fs::create_directories(root_ / "corrupt", ec);
	const fs::path to = root_ / "corrupt" / p8(utf8(file.filename()) + "." + stamp());
	fs::rename(file, to, ec);
	if (ec)
		host_log::error("settings: could not move a damaged file to corrupt/ (%s)", ec.message().c_str());
}

void SettingsStore::load()
{
	docs_.clear();
	read_only_.clear();
	notices_.clear();
	std::error_code ec;
	fs::create_directories(root_, ec);

	const auto load_one = [&](const fs::path &file, const std::string &kind) -> OBSData {
		bool newer = false;
		OBSData d = read_file(file, kind, newer);
		const std::string rel = utf8(fs::relative(file, root_));
		if (d) {
			if (newer)
				notices_.push_back({rel, "newer-version-read-only", "written by a newer version; not changed"});
			return d;
		}
		// Damaged: the previous good version (.bak) if there is one.
		fs::path bak = file;
		bak += ".bak";
		OBSData from_bak = fs::exists(bak) ? read_file(bak, kind, newer) : OBSData();
		quarantine(file);
		if (from_bak) {
			std::string err;
			write_atomic(file, obs_data_get_json_pretty(from_bak), err);
			notices_.push_back({rel, "restored-from-backup", "damaged file moved to corrupt/"});
			host_log::error("settings: %s was damaged, restored the previous version", rel.c_str());
			return from_bak;
		}
		notices_.push_back({rel, "quarantined", "damaged file moved to corrupt/, defaults used"});
		host_log::error("settings: %s was damaged and has no usable backup: moved to corrupt/", rel.c_str());
		return nullptr;
	};

	const fs::path app_file = root_ / "app.json";
	app_ = fs::exists(app_file) ? load_one(app_file, "app") : OBSData();
	if (!app_) {
		OBSDataAutoRelease a = obs_data_create();
		obs_data_set_string(a, "schema", "app");
		obs_data_set_int(a, "version", kVersion);
		app_ = OBSData(a.Get());
	}
	app_read_only_ = obs_data_get_int(app_, "version") > kVersion;

	for (const auto &kind : kinds()) {
		auto &map = docs_[kind];
		const fs::path dir = dir_of(kind);
		fs::create_directories(dir, ec);
		for (const auto &e : fs::directory_iterator(dir, ec)) {
			if (!e.is_regular_file() || e.path().extension() != ".json")
				continue;
			OBSData d = load_one(e.path(), kind);
			if (!d)
				continue;
			const std::string id = obs_data_get_string(d, "id");
			if (!safe_id(id) || utf8(e.path().stem()) != id) {
				notices_.push_back({utf8(fs::relative(e.path(), root_)), "quarantined", "id does not match the file name"});
				quarantine(e.path());
				continue;
			}
			if (obs_data_get_int(d, "version") > kVersion)
				read_only_[kind + "/" + id] = true;
			map[id] = d;
		}
	}
	host_log::info("settings: loaded from the settings folder (%zu notice(s))", notices_.size());
}

const std::map<std::string, OBSData> &SettingsStore::all(const std::string &kind) const
{
	static const std::map<std::string, OBSData> empty;
	auto it = docs_.find(kind);
	return it == docs_.end() ? empty : it->second;
}

obs_data_t *SettingsStore::get(const std::string &kind, const std::string &id) const
{
	auto k = docs_.find(kind);
	if (k == docs_.end())
		return nullptr;
	auto it = k->second.find(id);
	return it == k->second.end() ? nullptr : it->second.Get();
}

bool SettingsStore::read_only(const std::string &kind, const std::string &id) const
{
	return read_only_.count(kind + "/" + id) != 0;
}

bool SettingsStore::write_atomic(const fs::path &file, const std::string &text, std::string &error)
{
	std::error_code ec;
	fs::create_directories(file.parent_path(), ec);
	fs::path tmp = file;
	tmp += ".tmp";
	if (fail_next_write_) {
		fail_next_write_ = false;
		error = "simulated write failure";
		return false;
	}
	HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
	if (h == INVALID_HANDLE_VALUE) {
		error = "cannot create the temporary file";
		return false;
	}
	DWORD written = 0;
	const BOOL ok = WriteFile(h, text.data(), static_cast<DWORD>(text.size()), &written, nullptr) &&
			written == text.size() && FlushFileBuffers(h);
	CloseHandle(h);
	if (!ok) {
		DeleteFileW(tmp.c_str());
		error = "writing the temporary file failed";
		return false;
	}
	fs::path bak = file;
	bak += ".bak";
	BOOL replaced;
	if (fs::exists(file))
		replaced = ReplaceFileW(file.c_str(), tmp.c_str(), bak.c_str(), REPLACEFILE_IGNORE_MERGE_ERRORS, nullptr, nullptr);
	else
		replaced = MoveFileExW(tmp.c_str(), file.c_str(), MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING);
	if (!replaced) {
		DeleteFileW(tmp.c_str());
		error = "replacing the settings file failed (" + std::to_string(GetLastError()) + ")";
		return false;
	}
	return true;
}

bool SettingsStore::save(const std::string &kind, const std::string &id, obs_data_t *doc, std::string &error)
{
	if (!is_kind(kind) || !safe_id(id)) {
		error = "invalid settings kind or id";
		return false;
	}
	if (read_only(kind, id)) {
		error = "this item was saved by a newer version and is read-only";
		return false;
	}
	obs_data_set_string(doc, "schema", kind.c_str());
	obs_data_set_int(doc, "version", kVersion);
	obs_data_set_string(doc, "id", id.c_str());
	if (!write_atomic(file_of(kind, id), obs_data_get_json_pretty(doc), error)) {
		host_log::error("settings: saving %s failed: %s", kind.c_str(), error.c_str());
		return false;
	}
	docs_[kind][id] = OBSData(doc);
	return true;
}

bool SettingsStore::save_app(obs_data_t *doc, std::string &error)
{
	if (app_read_only_) {
		error = "app.json was saved by a newer version and is read-only";
		return false;
	}
	obs_data_set_string(doc, "schema", "app");
	obs_data_set_int(doc, "version", kVersion);
	if (!write_atomic(root_ / "app.json", obs_data_get_json_pretty(doc), error))
		return false;
	app_ = OBSData(doc);
	return true;
}

bool SettingsStore::remove(const std::string &kind, const std::string &id, std::string &error)
{
	if (!get(kind, id)) {
		error = "no such item";
		return false;
	}
	std::error_code ec;
	fs::create_directories(root_ / "backup", ec);
	const fs::path file = file_of(kind, id);
	fs::rename(file, root_ / "backup" / p8("deleted-" + kind + "-" + id + "." + stamp() + ".json"), ec);
	if (ec && fs::exists(file)) {
		error = "could not move the file to backup/";
		return false;
	}
	docs_[kind].erase(id);
	return true;
}

// ---------------------------------------------------------------- self-test

int SettingsStore::self_test(const fs::path &dir)
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s settings: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	std::error_code ec;
	fs::remove_all(dir, ec);
	const std::string id = new_id();
	{
		SettingsStore s(dir);
		s.load();
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "name", "first");
		std::string err;
		check(s.save("streamPreset", id, d, err), "save");
		OBSDataAutoRelease d2 = obs_data_create();
		obs_data_set_string(d2, "name", "second");
		check(s.save("streamPreset", id, d2, err) && fs::exists(s.file_of("streamPreset", id).string() + ".bak"),
		      "second save keeps .bak");
		OBSDataAutoRelease d3 = obs_data_create();
		obs_data_set_string(d3, "name", "third");
		s.fail_next_write();
		check(!s.save("streamPreset", id, d3, err) &&
			      std::string(obs_data_get_string(s.get("streamPreset", id), "name")) == "second",
		      "failed write keeps the old document in memory");
		check(!s.save("streamPreset", "../escape", d3, err), "unsafe id rejected");
	}
	{
		SettingsStore s(dir);
		s.load();
		check(std::string(obs_data_get_string(s.get("streamPreset", id), "name")) == "second",
		      "failed write kept the old file");
		// Damage the file: the .bak ("first") must come back.
		std::ofstream(s.file_of("streamPreset", id), std::ios::trunc) << "{ broken";
	}
	{
		SettingsStore s(dir);
		s.load();
		obs_data_t *d = s.get("streamPreset", id);
		check(d && std::string(obs_data_get_string(d, "name")) == "first" && !s.notices().empty() &&
			      s.notices()[0].action == "restored-from-backup",
		      "damaged file restored from .bak");
		bool any = false;
		for (const auto &e : fs::directory_iterator(dir / "corrupt", ec))
			any = any || e.is_regular_file();
		check(any, "damaged file kept in corrupt/");
	}
	{
		// Damaged without backup: quarantined, not loaded.
		const std::string id2 = new_id();
		std::ofstream(dir / "profiles" / (id2 + ".json")) << "not json";
		// Newer version: loaded read-only, never overwritten.
		const std::string id3 = new_id();
		std::ofstream(dir / "profiles" / (id3 + ".json"))
			<< "{\"schema\":\"profile\",\"version\":99,\"id\":\"" << id3 << "\",\"name\":\"future\"}";
		// v0 document: migrated to v1 (streamPresetIds -> outputs).
		const std::string id4 = new_id();
		std::ofstream(dir / "profiles" / (id4 + ".json"))
			<< "{\"id\":\"" << id4 << "\",\"name\":\"old\",\"streamPresetIds\":[{\"id\":\"x\"}]}";
		SettingsStore s(dir);
		s.load();
		check(!s.get("profile", id2) && !fs::exists(dir / "profiles" / (id2 + ".json")), "unreadable file quarantined");
		std::string err;
		OBSDataAutoRelease d = obs_data_create();
		check(s.get("profile", id3) && s.read_only("profile", id3) && !s.save("profile", id3, d, err),
		      "newer version is read-only");
		obs_data_t *m = s.get("profile", id4);
		OBSDataArrayAutoRelease outs = m ? obs_data_get_array(m, "outputs") : nullptr;
		check(m && obs_data_get_int(m, "version") == kVersion && outs && obs_data_array_count(outs) == 1,
		      "v0 profile migrated to v1");
	}
	fs::remove_all(dir, ec);
	return failures;
}
