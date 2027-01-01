#include "obs_import.hpp"

#include "hotkeys.hpp"
#include "video_rules.hpp"
#include "source_filters.hpp"

#include "host_log.hpp"
#include "platform_adapters.hpp"

#include <algorithm>
#include <cmath>
#include <fstream>
#include <set>
#include <sstream>

#include <shlobj.h>
#include <windows.h>

namespace fs = std::filesystem;

namespace obs_import {
namespace {

constexpr uintmax_t kMaxFile = 64u * 1024 * 1024;
constexpr size_t kMaxEntries = 600;
constexpr size_t kMaxList = 200;
constexpr size_t kMaxScenes = 200;   // SceneCatalog::kMaxScenes
constexpr size_t kMaxSources = 1000; // SceneCatalog::kMaxSources
constexpr int kMaxDepth = 8;

std::string str(obs_data_t *d, const char *k)
{
	const char *v = d ? obs_data_get_string(d, k) : nullptr;
	return v ? v : "";
}
bool has(obs_data_t *d, const char *k)
{
	return d && obs_data_has_user_value(d, k);
}
double num(obs_data_t *d, const char *k, double def)
{
	if (!has(d, k))
		return def;
	const double v = obs_data_get_double(d, k);
	return std::isfinite(v) ? v : def;
}
std::string lower(std::string s)
{
	std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	return s;
}
bool contains(const std::string &s, const char *part)
{
	return s.find(part) != std::string::npos;
}
bool starts_with(const std::string &s, const std::string &p)
{
	return s.rfind(p, 0) == 0;
}
std::string trim(const std::string &s)
{
	size_t a = 0, b = s.size();
	while (a < b && std::isspace(static_cast<unsigned char>(s[a])))
		++a;
	while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1])))
		--b;
	return s.substr(a, b - a);
}
OBSData copy_of(obs_data_t *d)
{
	obs_data_t *c = obs_data_create_from_json(d ? obs_data_get_json(d) : "{}");
	if (!c)
		c = obs_data_create();
	OBSData r(c); // takes its own reference
	obs_data_release(c);
	return r;
}
std::string utf8(const fs::path &p)
{
	const std::u8string u = p.u8string();
	return std::string(u.begin(), u.end());
}

// Read a file (read only, size limited, BOM removed).
bool read_file(const fs::path &p, std::string &out, std::string &err)
{
	std::error_code ec;
	const uintmax_t size = fs::file_size(p, ec);
	if (ec) {
		err = "unreadable|file";
		return false;
	}
	if (size > kMaxFile) {
		err = "too_large|file";
		return false;
	}
	std::ifstream in(p, std::ios::binary);
	if (!in) {
		err = "unreadable|file";
		return false;
	}
	std::ostringstream ss;
	ss << in.rdbuf();
	out = ss.str();
	if (out.size() >= 3 && static_cast<unsigned char>(out[0]) == 0xEF && static_cast<unsigned char>(out[1]) == 0xBB &&
	    static_cast<unsigned char>(out[2]) == 0xBF)
		out.erase(0, 3);
	return true;
}

OBSDataAutoRelease read_json(const fs::path &p, std::string &err)
{
	std::string text;
	if (!read_file(p, text, err))
		return OBSDataAutoRelease();
	OBSDataAutoRelease d = obs_data_create_from_json(text.c_str());
	if (!d)
		err = "damaged|file";
	return d;
}

} // namespace

void Report::add(const std::string &area, const std::string &status, const std::string &item, const std::string &note)
{
	if (status == "ok")
		++ok;
	else if (status == "partial")
		++partial;
	else if (status == "unsupported")
		++unsupported;
	else
		++manual;
	if (entries.size() >= kMaxEntries) {
		truncated = true;
		return;
	}
	entries.push_back({area, status, item, note});
}

// ---------------------------------------------------------------- scan

fs::path default_root(const fs::path &override_dir)
{
	if (!override_dir.empty())
		return override_dir;
	PWSTR appdata = nullptr;
	fs::path out;
	if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_RoamingAppData, 0, nullptr, &appdata)) && appdata)
		out = fs::path(appdata) / L"obs-studio";
	CoTaskMemFree(appdata);
	return out;
}

namespace {

// "OBS_KEY_F9" -> the program's key name ("" = a key it cannot bind).
std::string key_code(const std::string &obs)
{
	if (obs.rfind("OBS_KEY_", 0) != 0)
		return "";
	const std::string k = obs.substr(8);
	const auto digit = [](char c) { return c >= '0' && c <= '9'; };
	if (k.size() == 1 && k[0] >= 'A' && k[0] <= 'Z')
		return "Key" + k;
	if (k.size() == 1 && digit(k[0]))
		return "Digit" + k;
	if (k.size() == 4 && k.rfind("NUM", 0) == 0 && digit(k[3]))
		return "Numpad" + k.substr(3);
	if (k.size() >= 2 && k[0] == 'F' && std::all_of(k.begin() + 1, k.end(), digit))
		return k;
	static const std::pair<const char *, const char *> kNamed[] = {
		{"SPACE", "Space"},           {"INSERT", "Insert"},           {"HOME", "Home"},
		{"END", "End"},               {"PAGEUP", "PageUp"},           {"PAGEDOWN", "PageDown"},
		{"PAUSE", "Pause"},           {"NUMPLUS", "NumpadAdd"},       {"NUMMINUS", "NumpadSubtract"},
		{"NUMASTERISK", "NumpadMultiply"}, {"NUMSLASH", "NumpadDivide"}, {"NUMPERIOD", "NumpadDecimal"},
		{"MINUS", "Minus"},           {"EQUAL", "Equal"},             {"BRACKETLEFT", "BracketLeft"},
		{"BRACKETRIGHT", "BracketRight"}, {"SEMICOLON", "Semicolon"}, {"APOSTROPHE", "Quote"},
		{"COMMA", "Comma"},           {"PERIOD", "Period"},           {"SLASH", "Slash"},
		{"ASCIITILDE", "Backquote"},  {"QUOTELEFT", "Backquote"},     {"BACKSLASH", "Backslash"}};
	for (const auto &[from, to] : kNamed)
		if (k == from)
			return to;
	return "";
}

void add_hotkey(Result &out, obs_data_t *key, const char *action, const std::string &arg, const std::string &item)
{
	const std::string obs_key = obs_data_get_string(key, "key");
	Hotkey h{action, arg, key_code(obs_key), obs_data_get_bool(key, "control"), obs_data_get_bool(key, "alt"),
		 obs_data_get_bool(key, "shift")};
	// The same rules the program's own shortcut screen applies.
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "action", action);
	obs_data_set_string(d, "arg", arg.c_str());
	obs_data_set_string(d, "code", h.code.c_str());
	obs_data_set_bool(d, "ctrl", h.ctrl);
	obs_data_set_bool(d, "alt", h.alt);
	obs_data_set_bool(d, "shift", h.shift);
	OBSDataArrayAutoRelease one = obs_data_array_create();
	obs_data_array_push_back(one, d);
	std::vector<hotkeys::Binding> parsed;
	std::string error;
	const std::string label = item.empty() ? std::string(action) : item + " (" + action + ")";
	if (obs_data_get_bool(key, "command") || h.code.empty() || !hotkeys::parse(one, parsed, error)) {
		out.report.add("hotkey", "unsupported", label, "hotkey_key|" + obs_key);
		return;
	}
	out.report.add("hotkey", "ok", label, "hotkey|" + hotkeys::chord(parsed.front()));
	out.hotkeys.push_back(std::move(h));
}

// basic.ini [Hotkeys]: each value is {"bindings":[...]} (the replay buffer keeps its own object).
void convert_profile_hotkeys(const Ini &ini, Result &out)
{
	const auto section = ini.find("Hotkeys");
	if (section == ini.end())
		return;
	static const std::pair<const char *, const char *> kActions[] = {
		{"OBSBasic.StartStreaming", "stream.start"},      {"OBSBasic.StopStreaming", "stream.stop"},
		{"OBSBasic.StartRecording", "record.start"},      {"OBSBasic.StopRecording", "record.stop"},
		{"OBSBasic.PauseRecording", "record.pause"},      {"OBSBasic.UnpauseRecording", "record.unpause"},
		{"OBSBasic.SplitFile", "record.split"},           {"OBSBasic.AddChapterMarker", "record.chapter"},
		{"OBSBasic.StartReplayBuffer", "replay.start"},   {"OBSBasic.StopReplayBuffer", "replay.stop"},
		{"OBSBasic.StartVirtualCam", "virtualcam.start"}, {"OBSBasic.StopVirtualCam", "virtualcam.stop"},
		{"OBSBasic.Screenshot", "screenshot.program"},    {"OBSBasic.Transition", "studio.transition"},
		{"OBSBasic.SaveReplayBuffer", "replay.save"},
		// OBS binds "on" and "off" apart; this program has one switch for each.
		{"OBSBasic.EnablePreviewProgram", "studio.toggle"}, {"OBSBasic.DisablePreviewProgram", "studio.toggle"},
		{"OBSBasic.EnablePreview", "preview.toggle"},       {"OBSBasic.DisablePreview", "preview.toggle"}};
	for (const auto &[name, value] : section->second) {
		OBSDataAutoRelease d = obs_data_create_from_json(value.c_str());
		if (!d)
			continue;
		const bool replay = name == "ReplayBuffer";
		OBSDataArrayAutoRelease keys = obs_data_get_array(d, replay ? "ReplayBuffer.Save" : "bindings");
		const char *action = replay ? "replay.save" : nullptr;
		for (const auto &[from, to] : kActions)
			if (name == from)
				action = to;
		for (size_t i = 0; action && keys && i < obs_data_array_count(keys); ++i) {
			OBSDataAutoRelease k = obs_data_array_item(keys, i);
			add_hotkey(out, k, action, "", "");
		}
	}
}

} // namespace

std::vector<std::pair<std::string, std::string>> browser_docks(const std::filesystem::path &root)
{
	std::vector<std::pair<std::string, std::string>> out;
	// A scan reports the "basic" folder; the program settings are beside it.
	const std::filesystem::path base = root.filename() == L"basic" ? root.parent_path() : root;
	for (const wchar_t *file : {L"user.ini", L"global.ini"}) {
		std::string text, error;
		if (!read_file(base / file, text, error))
			continue;
		const Ini ini = parse_ini(text);
		const auto section = ini.find("BasicWindow");
		if (section == ini.end())
			continue;
		const auto value = section->second.find("ExtraBrowserDocks");
		if (value == section->second.end())
			continue;
		OBSDataAutoRelease d = obs_data_create_from_json(("{\"d\":" + value->second + "}").c_str());
		OBSDataArrayAutoRelease arr = d ? obs_data_get_array(d, "d") : nullptr;
		for (size_t i = 0; arr && i < obs_data_array_count(arr) && out.size() < 8; ++i) {
			OBSDataAutoRelease e = obs_data_array_item(arr, i);
			const std::string title = str(e, "title"), url = str(e, "url");
			if (!title.empty() && url.rfind("https://", 0) == 0)
				out.emplace_back(title, url);
		}
		if (!out.empty())
			break; // the newer file wins
	}
	return out;
}

Ini parse_ini(const std::string &text)
{
	Ini ini;
	std::string section;
	std::istringstream in(text);
	std::string line;
	while (std::getline(in, line)) {
		if (!line.empty() && line.back() == '\r')
			line.pop_back();
		line = trim(line);
		if (line.empty() || line[0] == ';' || line[0] == '#')
			continue;
		if (line[0] == '[' && line.back() == ']') {
			section = line.substr(1, line.size() - 2);
			continue;
		}
		const size_t eq = line.find('=');
		if (eq == std::string::npos || section.empty())
			continue;
		std::string v = trim(line.substr(eq + 1));
		if (v.size() >= 2 && v.front() == '"' && v.back() == '"')
			v = v.substr(1, v.size() - 2);
		ini[section][trim(line.substr(0, eq))] = v;
	}
	return ini;
}

namespace {

std::string ini_get(const Ini &ini, const char *section, const char *key, const std::string &def = "")
{
	const auto s = ini.find(section);
	if (s == ini.end())
		return def;
	const auto k = s->second.find(key);
	return k == s->second.end() ? def : k->second;
}
long long to_int(const std::string &s, long long def)
{
	try {
		size_t n = 0;
		const long long v = std::stoll(s, &n);
		return n == 0 ? def : v;
	} catch (...) {
		return def;
	}
}

std::string profile_name_of(const fs::path &dir)
{
	std::string text, err;
	if (read_file(dir / "basic.ini", text, err)) {
		const std::string n = ini_get(parse_ini(text), "General", "Name");
		if (!n.empty())
			return n;
	}
	return utf8(dir.filename());
}

} // namespace

Scan scan(const fs::path &where)
{
	Scan s;
	std::error_code ec;
	if (where.empty() || !fs::exists(where, ec)) {
		s.error = "not_found|path";
		return s;
	}
	const auto add_collection = [&](const fs::path &file) {
		if (s.collections.size() >= kMaxList)
			return;
		std::string name = utf8(file.stem());
		if (fs::file_size(file, ec) <= 8u * 1024 * 1024) {
			std::string err;
			OBSDataAutoRelease d = read_json(file, err);
			if (d && !str(d, "name").empty())
				name = str(d, "name");
		}
		s.collections.push_back({name, file});
	};
	if (fs::is_regular_file(where, ec)) {
		if (lower(utf8(where.extension())) != ".json") {
			s.error = "not_obs_folder|file";
			return s;
		}
		add_collection(where);
		s.root = where.parent_path();
		return s;
	}
	if (fs::exists(where / "basic.ini", ec)) { // one profile folder
		s.profiles.push_back({profile_name_of(where), where});
		s.root = where.parent_path();
		return s;
	}
	fs::path basic;
	if (fs::is_directory(where / "basic", ec))
		basic = where / "basic";
	else if (fs::is_directory(where / "profiles", ec) || fs::is_directory(where / "scenes", ec))
		basic = where;
	if (basic.empty()) {
		s.error = "not_obs_folder|folder";
		return s;
	}
	s.root = basic;
	for (const auto &e : fs::directory_iterator(basic / "profiles", ec)) {
		if (s.profiles.size() >= kMaxList)
			break;
		std::error_code e2;
		if (e.is_directory(e2) && fs::exists(e.path() / "basic.ini", e2))
			s.profiles.push_back({profile_name_of(e.path()), e.path()});
	}
	for (const auto &e : fs::directory_iterator(basic / "scenes", ec)) {
		std::error_code e2;
		if (e.is_regular_file(e2) && lower(utf8(e.path().extension())) == ".json")
			add_collection(e.path());
	}
	const auto by_name = [](const Candidate &a, const Candidate &b) { return a.name < b.name; };
	std::sort(s.profiles.begin(), s.profiles.end(), by_name);
	std::sort(s.collections.begin(), s.collections.end(), by_name);
	if (s.profiles.empty() && s.collections.empty())
		s.error = "nothing_found|folder";
	return s;
}

// ---------------------------------------------------------------- helpers for conversion

namespace {

bool secret_key(const std::string &key)
{
	const std::string k = lower(key);
	for (const char *p : {"password", "passwd", "token", "secret", "stream_key", "streamkey", "api_key", "apikey", "authorization",
			      "credential", "oauth"})
		if (contains(k, p))
			return true;
	return k == "key";
}

// Removes secret-looking settings (recursively). Returns how many were removed.
int scrub_secrets(obs_data_t *d)
{
	int removed = 0;
	std::vector<std::string> drop;
	for (obs_data_item_t *it = obs_data_first(d); it; obs_data_item_next(&it)) {
		const char *name = obs_data_item_get_name(it);
		if (!name)
			continue;
		if (secret_key(name)) {
			drop.push_back(name);
		} else if (obs_data_item_gettype(it) == OBS_DATA_OBJECT) {
			OBSDataAutoRelease sub = obs_data_item_get_obj(it);
			removed += scrub_secrets(sub);
		}
	}
	for (const auto &k : drop) {
		obs_data_erase(d, k.c_str());
		++removed;
	}
	return removed;
}

// Restricts a URL: allowed schemes only, no control characters, no user:password@.
// Returns "" (refused) or the cleaned URL; `stripped` tells that a user:password part was removed.
std::string clean_url(const std::string &raw, const std::set<std::string> &schemes, bool &stripped)
{
	stripped = false;
	const std::string url = trim(raw);
	for (unsigned char c : url)
		if (c < 0x20 || c == 0x7F)
			return "";
	const size_t sep = url.find("://");
	if (sep == std::string::npos || !schemes.count(lower(url.substr(0, sep))))
		return "";
	const size_t auth_start = sep + 3;
	const size_t auth_end = url.find_first_of("/?#", auth_start);
	const std::string authority = url.substr(auth_start, auth_end == std::string::npos ? std::string::npos : auth_end - auth_start);
	const size_t at = authority.rfind('@');
	if (at == std::string::npos)
		return url;
	stripped = true;
	return url.substr(0, auth_start) + authority.substr(at + 1) + (auth_end == std::string::npos ? "" : url.substr(auth_end));
}

// Removes query parameters (and a fragment) that look like credentials; true when something was removed.
bool strip_secret_query(std::string &url)
{
	const auto secret_name = [](const std::string &raw) {
		const std::string n = lower(raw);
		for (const char *p : {"token", "key", "auth", "secret", "pass", "sig", "session", "jwt", "oauth", "credential"})
			if (contains(n, p))
				return true;
		return false;
	};
	bool removed = false;
	const size_t hash = url.find('#');
	if (hash != std::string::npos) {
		if (secret_name(url.substr(hash))) {
			url.erase(hash);
			removed = true;
		}
	}
	const size_t q = url.find('?');
	if (q == std::string::npos)
		return removed;
	const std::string base = url.substr(0, q), query = url.substr(q + 1);
	std::string kept;
	size_t pos = 0;
	while (pos <= query.size()) {
		const size_t amp = query.find('&', pos);
		const std::string part = query.substr(pos, amp == std::string::npos ? std::string::npos : amp - pos);
		const std::string name = part.substr(0, part.find('='));
		if (!part.empty() && secret_name(name))
			removed = true;
		else if (!part.empty())
			kept += (kept.empty() ? "" : "&") + part;
		if (amp == std::string::npos)
			break;
		pos = amp + 1;
	}
	url = base + (kept.empty() ? "" : "?" + kept);
	return removed;
}

// Scheme + host only, for messages (the rest of a URL can hold personal tokens).
std::string origin_of(const std::string &url)
{
	const size_t sep = url.find("://");
	if (sep == std::string::npos)
		return "";
	const size_t end = url.find_first_of("/?#", sep + 3);
	std::string a = url.substr(sep + 3, end == std::string::npos ? std::string::npos : end - sep - 3);
	if (const size_t at = a.rfind('@'); at != std::string::npos)
		a = a.substr(at + 1);
	return url.substr(0, sep + 3) + a;
}

std::string strip_version(const std::string &id)
{
	const size_t v = id.rfind("_v");
	if (v != std::string::npos && v + 2 < id.size() && std::all_of(id.begin() + static_cast<long>(v) + 2, id.end(), ::isdigit))
		return id.substr(0, v);
	return id;
}

bool audio_capable(const std::string &ours)
{
	return starts_with(ours, "wasapi_") || ours == "ffmpeg_source" || ours == "browser_source" || ours == "vlc_source";
}

obs_data_t *new_obj()
{
	return obs_data_create();
}

} // namespace

// ---------------------------------------------------------------- collection

namespace {

struct Node {
	OBSData obj;
	std::string id, name, uuid;
	enum Kind { Input, Scene, Group } kind = Input;
	std::string out_id; // our id once emitted ("" = not emitted / unsupported)
	bool failed = false, busy = false;
	std::string our_type;
};

// OBS's keys for its global audio devices and this program's channel slots.
constexpr std::pair<const char *, const char *> kGlobalDevices[] = {
	{"DesktopAudioDevice1", "desktop"}, {"DesktopAudioDevice2", "desktop2"}, {"AuxAudioDevice1", "mic"},
	{"AuxAudioDevice2", "mic2"},        {"AuxAudioDevice3", "mic3"},         {"AuxAudioDevice4", "mic4"}};

class CollectionConverter {
public:
	CollectionConverter(obs_data_t *obs, const Capabilities &caps, Result &out, GlobalAudio &global)
		: obs_(obs), caps_(caps), out_(out), report_(out.report), global_(global)
	{
	}

	bool run()
	{
		OBSDataArrayAutoRelease arr = obs_data_get_array(obs_, "sources");
		if (!arr || obs_data_array_count(arr) == 0) {
			out_.collection_error = "invalid|no_sources";
			return false;
		}
		const size_t n = obs_data_array_count(arr);
		nodes_.reserve(n + std::size(kGlobalDevices)); // the global devices are added below; pointers stay valid
		for (size_t i = 0; i < n; ++i) {
			OBSDataAutoRelease s = obs_data_array_item(arr, i);
			Node node;
			node.obj = OBSData(s.Get());
			node.id = str(s, "id");
			node.name = trim(str(s, "name"));
			node.uuid = str(s, "uuid");
			if (node.id.empty() || node.name.empty())
				continue;
			node.kind = node.id == "scene" ? Node::Scene : node.id == "group" ? Node::Group : Node::Input;
			nodes_.push_back(std::move(node));
		}
		for (const auto &[key, slot] : kGlobalDevices) {
			OBSDataAutoRelease s = obs_data_get_obj(obs_, key);
			if (!s)
				continue;
			Node node;
			node.obj = OBSData(s.Get());
			node.id = str(s, "id");
			node.name = trim(str(s, "name"));
			node.uuid = str(s, "uuid");
			if (node.id.empty() || node.name.empty())
				continue;
			node.kind = Node::Input;
			nodes_.push_back(std::move(node));
			globals_[&nodes_.back()] = slot;
		}
		for (auto &nd : nodes_) {
			by_name_[nd.name] = &nd;
			if (!nd.uuid.empty())
				by_uuid_[nd.uuid] = &nd;
		}
		find_referenced();
		find_global_audio();
		report_modules();

		// Top-level scenes in the user's order.
		std::vector<Node *> order;
		OBSDataArrayAutoRelease so = obs_data_get_array(obs_, "scene_order");
		for (size_t i = 0; so && i < obs_data_array_count(so); ++i) {
			OBSDataAutoRelease e = obs_data_array_item(so, i);
			auto it = by_name_.find(str(e, "name"));
			if (it != by_name_.end() && it->second->kind == Node::Scene && std::find(order.begin(), order.end(), it->second) == order.end())
				order.push_back(it->second);
		}
		for (auto &nd : nodes_)
			if (nd.kind == Node::Scene && std::find(order.begin(), order.end(), &nd) == order.end())
				order.push_back(&nd);
		if (order.empty()) {
			out_.collection_error = "invalid|no_scenes";
			return false;
		}
		for (Node *sc : order)
			emit_scene(*sc, 0);
		if (scenes_doc_.empty()) {
			out_.collection_error = "invalid|no_scenes";
			return false;
		}
		// Unreferenced inputs (not the global audio devices) are not kept by this program.
		for (auto &nd : nodes_)
			if (nd.kind == Node::Input && !referenced_.count(&nd) && !is_global(&nd))
				report_.add("source", "unsupported", nd.name, "unused_source");

		OBSDataAutoRelease doc = obs_data_create();
		std::string name = trim(str(obs_, "name"));
		if (name.empty())
			name = out_.collection_name;
		obs_data_set_string(doc, "name", name.c_str());
		OBSDataArrayAutoRelease sources = obs_data_array_create();
		for (auto &s : sources_doc_)
			obs_data_array_push_back(sources, s);
		obs_data_set_array(doc, "sources", sources);
		// The user's scene order first (nested scenes are emitted before the scene that shows them), then groups.
		OBSDataArrayAutoRelease scenes = obs_data_array_create();
		for (Node *top : order)
			for (size_t i = 0; i < scene_nodes_.size(); ++i)
				if (scene_nodes_[i] == top)
					obs_data_array_push_back(scenes, scenes_doc_[i]);
		for (size_t i = 0; i < scene_nodes_.size(); ++i)
			if (std::find(order.begin(), order.end(), scene_nodes_[i]) == order.end())
				obs_data_array_push_back(scenes, scenes_doc_[i]);
		obs_data_set_array(doc, "scenes", scenes);
		OBSDataArrayAutoRelease groups = obs_data_array_create();
		for (auto &g : groups_doc_)
			obs_data_array_push_back(groups, g);
		obs_data_set_array(doc, "groups", groups);
		const auto cur = by_name_.find(str(obs_, "current_scene"));
		std::string current = order.front()->out_id;
		if (cur != by_name_.end() && cur->second->kind == Node::Scene && !cur->second->out_id.empty())
			current = cur->second->out_id;
		obs_data_set_string(doc, "currentSceneId", current.c_str());
		convert_transition(doc);
		convert_hotkeys();
		out_.collection = doc.Get();
		obs_data_addref(doc);
		out_.scenes = static_cast<int>(scenes_doc_.size());
		out_.sources = static_cast<int>(sources_doc_.size());
		return true;
	}

private:
	Node *resolve(obs_data_t *item)
	{
		const std::string uuid = str(item, "source_uuid");
		if (!uuid.empty()) {
			auto it = by_uuid_.find(uuid);
			if (it != by_uuid_.end())
				return it->second;
		}
		auto it = by_name_.find(str(item, "name"));
		return it == by_name_.end() ? nullptr : it->second;
	}

	void for_items(Node &n, const std::function<void(obs_data_t *)> &fn)
	{
		OBSDataAutoRelease st = obs_data_get_obj(n.obj, "settings");
		OBSDataArrayAutoRelease items = obs_data_get_array(st, "items");
		for (size_t i = 0; items && i < obs_data_array_count(items); ++i) {
			OBSDataAutoRelease it = obs_data_array_item(items, i);
			fn(it);
		}
	}

	void find_referenced()
	{
		for (auto &nd : nodes_)
			if (nd.kind != Node::Input)
				for_items(nd, [&](obs_data_t *it) {
					if (Node *t = resolve(it))
						referenced_.insert(t);
				});
	}

	bool is_global(Node *n) const
	{
		return globals_.count(n) != 0;
	}

	void find_global_audio()
	{
		const auto fill = [&](Node *n, const std::string &slot) {
			const bool desktop = slot.rfind("desktop", 0) == 0;
			OBSDataAutoRelease st = obs_data_get_obj(n->obj, "settings");
			std::string dev = str(st, "device_id");
			if (dev.empty())
				dev = "default";
			const bool exists = !caps_.device_exists || dev == "default" || caps_.device_exists(!desktop, dev);
			if (!exists) {
				report_.add("device", "manual", n->name, "device_missing|audio");
				dev = "default";
			}
			const double vol = num(n->obj, "volume", 1.0);
			double db = vol <= 0 ? -96.0 : 20.0 * std::log10(vol);
			bool clamped = db > 26.0;
			db = std::clamp(db, -96.0, 26.0);
			GlobalAudio::Channel c;
			c.slot = slot;
			c.device = dev;
			c.db = db;
			c.muted = obs_data_get_bool(n->obj, "muted");
			OBSDataAutoRelease holder = obs_data_create();
			OBSDataArrayAutoRelease filters = convert_filters(*n);
			obs_data_set_array(holder, "filters", filters);
			c.holder = OBSData(holder.Get());
			global_.channels.push_back(std::move(c));
			report_.add("audio", clamped || !exists ? "partial" : "ok", n->name, clamped ? "volume_clamped" : "global_audio");
			if (!desktop)
				report_.add("audio", "manual", n->name, "mic_will_open");
		};
		for (const auto &[key, slot] : kGlobalDevices)
			for (auto &nd : nodes_)
				if (const auto it = globals_.find(&nd); it != globals_.end() && it->second == slot)
					fill(&nd, slot);
	}

	void report_modules()
	{
		OBSDataAutoRelease mods = obs_data_get_obj(obs_, "modules");
		if (!mods)
			return;
		for (obs_data_item_t *it = obs_data_first(mods); it; obs_data_item_next(&it)) {
			const char *name = obs_data_item_get_name(it);
			if (name && std::string(name) == "scripts-tool")
				report_.add("plugin", "unsupported", "scripts", "scripts_not_run");
		}
	}

	// The program's id of an OBS transition named `name` ("" = a type this program does not have).
	std::string transition_id(const std::string &name, OBSDataAutoRelease *settings = nullptr)
	{
		static const std::set<std::string> ok = {"cut_transition",   "fade_transition",  "fade_to_color_transition",
							 "swipe_transition", "slide_transition", "wipe_transition",
							 "obs_stinger_transition"};
		std::string id;
		OBSDataArrayAutoRelease arr = obs_data_get_array(obs_, "transitions");
		for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
			OBSDataAutoRelease t = obs_data_array_item(arr, i);
			if (str(t, "name") == name) {
				id = str(t, "id");
				if (settings)
					*settings = obs_data_get_obj(t, "settings");
			}
		}
		if (id.empty()) { // OBS does not list its built-in Cut and Fade
			const std::string c = lower(name);
			id = c == "cut" ? "cut_transition"
			     : c == "fade" ? "fade_transition"
			     : c == "fade to color" ? "fade_to_color_transition"
			     : c == "swipe" ? "swipe_transition"
			     : c == "slide" ? "slide_transition" : "";
		}
		return ok.count(id) ? id : std::string();
	}

	void convert_transition(obs_data_t *doc)
	{
		const std::string cur = str(obs_, "current_transition");
		OBSDataAutoRelease tr = obs_data_create();
		// Settings of every listed transition this program has, so a scene's own one looks the same.
		OBSDataAutoRelease all = obs_data_create();
		OBSDataArrayAutoRelease arr = obs_data_get_array(obs_, "transitions");
		for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
			OBSDataAutoRelease t = obs_data_array_item(arr, i);
			OBSDataAutoRelease given;
			const std::string id = transition_id(str(t, "name"), &given);
			if (id.empty() || !given)
				continue;
			OBSData copy = copy_of(given);
			scrub_secrets(copy);
			if (const std::string path = str(copy, "path"); path.find("://") != std::string::npos)
				obs_data_erase(copy, "path");
			else if (!path.empty() && caps_.file_exists && !caps_.file_exists(path))
				report_.add("transition", "partial", str(t, "name"), "file_missing|" + path);
			if (obs_data_has_user_value(all, id.c_str())) {
				report_.add("transition", "partial", str(t, "name"), "transition_fallback");
				if (str(t, "name") != cur)
					continue;
			}
			obs_data_set_obj(all, id.c_str(), copy);
		}
		obs_data_set_obj(tr, "settings", all);
		std::string type = "fade_transition";
		if (!cur.empty()) {
			const std::string id = transition_id(cur);
			if (!id.empty()) {
				type = id;
				report_.add("transition", "ok", cur);
			} else {
				report_.add("transition", "partial", cur, "transition_fallback");
			}
		}
		long long ms = static_cast<long long>(num(obs_, "transition_duration", 300));
		ms = std::clamp<long long>(ms, 50, 20000);
		obs_data_set_string(tr, "type", type.c_str());
		obs_data_set_int(tr, "durationMs", ms);
		obs_data_set_obj(doc, "transition", tr);
	}

	// A scene's own transition (OBS: the scene source's private settings).
	void convert_scene_transition(Node &n, obs_data_t *scene)
	{
		OBSDataAutoRelease p = obs_data_get_obj(n.obj, "private_settings");
		const std::string name = p ? str(p, "transition") : std::string();
		if (name.empty())
			return;
		const std::string id = transition_id(name);
		if (id.empty()) {
			report_.add("transition", "unsupported", n.name + " / " + name, "transition_fallback");
			return;
		}
		OBSDataAutoRelease own = obs_data_create();
		obs_data_set_string(own, "type", id.c_str());
		obs_data_set_int(own, "durationMs", std::clamp<long long>(static_cast<long long>(num(p, "transition_duration", 300)), 50, 20000));
		obs_data_set_obj(scene, "transition", own);
	}

	std::string next_id(const char *prefix)
	{
		return std::string(prefix) + "-" + caps_.id_tag + std::to_string(++counter_);
	}

	// ---- inputs
	std::string ensure_input(Node &n)
	{
		if (!n.out_id.empty())
			return n.out_id;
		if (n.failed)
			return "";
		const std::string ours = caps_.source_type ? caps_.source_type(n.id) : "";
		if (ours.empty()) {
			n.failed = true;
			report_.add("source", "unsupported", n.name, "type_unsupported|" + n.id);
			return "";
		}
		if (sources_doc_.size() >= kMaxSources) {
			n.failed = true;
			report_.add("source", "unsupported", n.name, "limit|sources");
			return "";
		}
		n.our_type = ours;
		OBSDataAutoRelease d = obs_data_create();
		const std::string id = next_id("src");
		obs_data_set_string(d, "id", id.c_str());
		obs_data_set_string(d, "name", n.name.c_str());
		obs_data_set_string(d, "type", ours.c_str());
		std::vector<std::string> notes;

		OBSDataAutoRelease given = obs_data_get_obj(n.obj, "settings");
		OBSData settings = copy_of(given);
		if (scrub_secrets(settings) > 0)
			notes.push_back("secret_removed");
		sanitize_settings(ours, settings, notes);
		obs_data_set_obj(d, "settings", settings);

		if (audio_capable(ours)) {
			const double vol = num(n.obj, "volume", 1.0);
			double db = vol <= 0 ? -96.0 : 20.0 * std::log10(vol);
			if (db > 0) {
				notes.push_back("volume_clamped");
				db = 0;
			}
			obs_data_set_double(d, "volumeDb", std::max(-96.0, db));
			obs_data_set_bool(d, "muted", obs_data_get_bool(n.obj, "muted"));
			OBSDataAutoRelease adv = obs_data_create();
			obs_data_set_bool(adv, "monitoring", obs_data_get_int(n.obj, "monitoring_type") != 0);
			obs_data_set_bool(adv, "mono", (obs_data_get_int(n.obj, "flags") & 2) != 0);
			const double bal = num(n.obj, "balance", 0.5);
			obs_data_set_double(adv, "balance", std::clamp(bal, 0.0, 1.0));
			const double sync_ms = num(n.obj, "sync", 0) / 1e6;
			obs_data_set_int(adv, "syncOffsetMs", static_cast<long long>(std::clamp(std::round(sync_ms), -950.0, 20000.0)));
			OBSDataArrayAutoRelease tracks = obs_data_array_create();
			const long long mixers = has(n.obj, "mixers") ? obs_data_get_int(n.obj, "mixers") : 0x3F;
			for (int t = 0; t < 6; ++t)
				if (mixers & (1LL << t)) {
					OBSDataAutoRelease it = obs_data_create();
					obs_data_set_int(it, "track", t + 1);
					obs_data_array_push_back(tracks, it);
				}
			obs_data_set_array(adv, "tracks", tracks);
			obs_data_set_obj(d, "audio", adv);
		}
		if (const long long mode = obs_data_get_int(n.obj, "deinterlace_mode"); mode > 0 && mode <= 7) {
			obs_data_set_int(d, "deinterlaceMode", mode);
			obs_data_set_int(d, "deinterlaceFieldOrder", obs_data_get_int(n.obj, "deinterlace_field_order") == 1 ? 1 : 0);
		}
		OBSDataArrayAutoRelease filters = convert_filters(n);
		if (filters && obs_data_array_count(filters) > 0)
			obs_data_set_array(d, "filters", filters);

		n.out_id = id;
		sources_doc_.push_back(OBSData(d.Get()));
		report_.add("source", notes.empty() ? "ok" : "partial", n.name, notes.empty() ? ours : notes.front());
		for (size_t i = 1; i < notes.size(); ++i)
			report_.add("source", "partial", n.name, notes[i]);
		return id;
	}

	OBSDataArrayAutoRelease convert_filters(Node &n)
	{
		OBSDataArrayAutoRelease out = obs_data_array_create();
		OBSDataArrayAutoRelease arr = obs_data_get_array(n.obj, "filters");
		for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
			OBSDataAutoRelease f = obs_data_array_item(arr, i);
			const std::string fid = str(f, "id"), fname = trim(str(f, "name"));
			if (fid.empty() || fname.empty())
				continue;
			if (!caps_.filter_allowed || !caps_.filter_allowed(fid)) {
				report_.add("filter", "unsupported", n.name + " / " + fname, "filter_unsupported|" + fid);
				continue;
			}
			OBSDataAutoRelease fd = obs_data_create();
			obs_data_set_string(fd, "type", fid.c_str());
			obs_data_set_string(fd, "name", fname.c_str());
			obs_data_set_bool(fd, "enabled", !has(f, "enabled") || obs_data_get_bool(f, "enabled"));
			OBSDataAutoRelease fs_ = obs_data_get_obj(f, "settings");
			OBSData copy = copy_of(fs_);
			scrub_secrets(copy);
			// An imported file must not name a DLL of its own choosing to be loaded.
			bool dropped = false;
			if (const std::string dll = obs_data_get_string(copy, "plugin_path");
			    fid == "vst_filter" && !dll.empty() && !source_filters::vst_path_allowed(dll)) {
				obs_data_erase(copy, "plugin_path");
				dropped = true;
				report_.add("filter", "manual", n.name + " / " + fname, "vst_not_listed|");
			}
			obs_data_set_obj(fd, "settings", copy);
			obs_data_array_push_back(out, fd);
			if (!dropped)
				report_.add("filter", "ok", n.name + " / " + fname, fid);
		}
		return out;
	}

	void sanitize_settings(const std::string &ours, obs_data_t *s, std::vector<std::string> &notes)
	{
		static const std::set<std::string> kNet = {"http", "https", "rtmp", "rtmps", "rtsp", "srt", "udp", "rtp", "tcp"};
		static const std::set<std::string> kWeb = {"http", "https"};
		bool stripped = false;
		if (ours == "browser_source") {
			// A page from an imported file gets no control of the program (streaming, scenes).
			if (obs_data_get_int(s, "webpage_control_level") > 1) {
				obs_data_set_int(s, "webpage_control_level", 1);
				notes.push_back("browser_control_reset");
			}
			const bool local = obs_data_get_bool(s, "is_local_file");
			const std::string url = str(s, "url");
			if (!local && !url.empty() && url != "about:blank") {
				const std::string cleaned = clean_url(url, kWeb, stripped);
				if (cleaned.empty()) {
					obs_data_set_string(s, "url", "about:blank");
					notes.push_back("url_blocked");
				} else {
					std::string safe = cleaned;
					if (strip_secret_query(safe))
						notes.push_back("url_secret_removed");
					obs_data_set_string(s, "url", safe.c_str());
					if (stripped)
						notes.push_back("url_userinfo_removed");
					// A token can also sit in the URL path (not detectable): the report says so. Overlay URLs often carry a personal token: it stays in this program's settings file only.
					notes.push_back("browser_url|" + origin_of(cleaned));
				}
			}
			if (local)
				check_file(s, "local_file", notes);
		} else if (ours == "ffmpeg_source") {
			const bool local = !has(s, "is_local_file") || obs_data_get_bool(s, "is_local_file");
			if (local) {
				check_file(s, "local_file", notes);
			} else {
				const std::string cleaned = clean_url(str(s, "input"), kNet, stripped);
				if (cleaned.empty()) {
					obs_data_set_string(s, "input", "");
					notes.push_back("input_blocked");
				} else {
					std::string safe = cleaned;
					if (strip_secret_query(safe))
						notes.push_back("url_secret_removed");
					obs_data_set_string(s, "input", safe.c_str());
					if (stripped)
						notes.push_back("url_userinfo_removed");
				}
			}
		} else if (ours == "image_source") {
			check_file(s, "file", notes);
		} else if (ours == "text_gdiplus") {
			if (obs_data_get_bool(s, "read_from_file"))
				check_file(s, "file", notes);
		} else if (ours == "dshow_input") {
			notes.push_back("device_unverified|camera");
		} else if (ours == "monitor_capture" || ours == "window_capture" || ours == "game_capture") {
			notes.push_back("capture_target_differs");
		} else if (starts_with(ours, "wasapi_")) {
			std::string dev = str(s, "device_id");
			if (!dev.empty() && dev != "default" && caps_.device_exists && ours != "wasapi_process_output_capture" &&
			    !caps_.device_exists(ours == "wasapi_input_capture", dev))
				notes.push_back("device_missing|audio");
		}
	}

	void check_file(obs_data_t *s, const char *key, std::vector<std::string> &notes)
	{
		const std::string path = str(s, key);
		if (path.empty() || !caps_.file_exists)
			return;
		if (!caps_.file_exists(path))
			notes.push_back("file_missing|" + path);
	}

	// ---- scenes and groups
	std::string emit_scene(Node &n, int depth)
	{
		if (!n.out_id.empty())
			return n.out_id;
		if (n.failed || n.busy)
			return "";
		if (depth > kMaxDepth || scenes_doc_.size() >= kMaxScenes) {
			n.failed = true;
			report_.add("scene", "unsupported", n.name, "limit|scenes");
			return "";
		}
		n.busy = true; // nested scene cycles (a damaged or hand-made file) are cut here
		const bool group = n.kind == Node::Group; // stays a group (WP2)
		const std::string id = next_id(group ? "group" : "scene");
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "id", id.c_str());
		obs_data_set_string(d, "name", n.name.c_str());
		OBSDataArrayAutoRelease items = obs_data_array_create();
		int kept = 0, skipped = 0;
		for_items(n, [&](obs_data_t *it) {
			if (obs_data_get_bool(it, "group_item_backup"))
				return;
			Node *t = resolve(it);
			if (!t) {
				++skipped;
				report_.add("scene", "unsupported", n.name + " / " + str(it, "name"), "item_source_missing");
				return;
			}
			std::string ref;
			if (t->kind == Node::Input)
				ref = ensure_input(*t);
			else
				ref = emit_scene(*t, depth + 1);
			if (ref.empty()) {
				++skipped;
				if (t->busy)
					report_.add("scene", "unsupported", n.name + " / " + t->name, "scene_cycle");
				return;
			}
			OBSDataAutoRelease item = convert_item(it, ref);
			obs_data_array_push_back(items, item);
			++kept;
		});
		obs_data_set_array(d, "items", items);
		if (!group)
			convert_scene_transition(n, d);
		n.busy = false;
		n.out_id = id;
		if (group) {
			groups_doc_.push_back(OBSData(d.Get()));
		} else {
			scenes_doc_.push_back(OBSData(d.Get()));
			scene_nodes_.push_back(&n);
		}
		report_.add("scene", skipped ? "partial" : "ok", n.name, skipped ? "items_skipped|" + std::to_string(skipped) : "items|" + std::to_string(kept));
		return id;
	}

	// OBS: "color-preset" 1 = own colour ("#AARRGGBB"), 2..9 = the eight theme colours.
	void convert_color(obs_data_t *it, obs_data_t *d)
	{
		OBSDataAutoRelease p = obs_data_get_obj(it, "private_settings");
		const long long preset = p ? obs_data_get_int(p, "color-preset") : 0;
		static const char *const kPresets[8] = {"red", "yellow", "green", "blue", "blue", "purple", "gray", "gray"};
		const char *color = nullptr;
		bool exact = true;
		if (preset >= 2 && preset <= 9) {
			color = kPresets[preset - 2];
			exact = preset != 5 && preset != 9; // cyan and white are not in this program's set
		} else if (preset == 1) {
			const std::string hex = str(p, "color");
			unsigned long v = 0;
			if (hex.size() >= 7 && hex[0] == '#')
				v = std::strtoul(hex.c_str() + 1, nullptr, 16);
			else
				return;
			const int r = v >> 16 & 255, g = v >> 8 & 255, b = v & 255;
			const int hi = std::max({r, g, b}), lo = std::min({r, g, b});
			if (hi - lo < 40) {
				color = "gray";
			} else {
				double h = hi == r ? (g - b) / double(hi - lo) : hi == g ? 2 + (b - r) / double(hi - lo) : 4 + (r - g) / double(hi - lo);
				h = h < 0 ? h * 60 + 360 : h * 60;
				color = h < 15 || h >= 330 ? "red" : h < 45 ? "orange" : h < 75 ? "yellow" : h < 165 ? "green" : h < 260 ? "blue" : "purple";
			}
			exact = false;
		}
		if (!color)
			return;
		obs_data_set_string(d, "color", color);
		if (!exact)
			report_.add("source", "partial", str(it, "name"), std::string("color_nearest|") + color);
	}

	void add_hotkeys(obs_data_t *hotkeys, const std::string &obs_name, const char *action, const std::string &arg,
			 const std::string &item)
	{
		OBSDataArrayAutoRelease keys = hotkeys ? obs_data_get_array(hotkeys, obs_name.c_str()) : nullptr;
		for (size_t i = 0; keys && i < obs_data_array_count(keys); ++i) {
			OBSDataAutoRelease k = obs_data_array_item(keys, i);
			add_hotkey(out_, k, action, arg, item);
		}
	}

	void convert_hotkeys()
	{
		for (auto &nd : nodes_) {
			OBSDataAutoRelease hk = obs_data_get_obj(nd.obj, "hotkeys");
			if (!hk)
				continue;
			if (nd.kind == Node::Input) {
				const auto global = globals_.find(&nd);
				const std::string arg = global != globals_.end() ? "global:" + global->second : nd.out_id;
				if (arg.empty())
					continue;
				add_hotkeys(hk, "libobs.mute", "audio.mute", arg, nd.name);
				add_hotkeys(hk, "libobs.unmute", "audio.unmute", arg, nd.name);
				add_hotkeys(hk, "libobs.push-to-talk", "audio.pushToTalk", arg, nd.name);
				add_hotkeys(hk, "libobs.push-to-mute", "audio.pushToMute", arg, nd.name);
				// Media controls of media and playlist sources (not of the two global devices).
				if (global == globals_.end()) {
					add_hotkeys(hk, "MediaSource.Play", "media.playPause", arg, nd.name);
					add_hotkeys(hk, "MediaSource.Pause", "media.playPause", arg, nd.name);
					add_hotkeys(hk, "MediaSource.Restart", "media.restart", arg, nd.name);
					add_hotkeys(hk, "MediaSource.Stop", "media.stop", arg, nd.name);
					add_hotkeys(hk, "VLCSource.PlayPause", "media.playPause", arg, nd.name);
					add_hotkeys(hk, "VLCSource.Restart", "media.restart", arg, nd.name);
					add_hotkeys(hk, "VLCSource.Stop", "media.stop", arg, nd.name);
					add_hotkeys(hk, "VLCSource.PlaylistNext", "media.next", arg, nd.name);
					add_hotkeys(hk, "VLCSource.PlaylistPrev", "media.previous", arg, nd.name);
				}
			} else if (nd.kind == Node::Scene && !nd.out_id.empty()) {
				add_hotkeys(hk, "OBSBasic.SelectScene", "scene.select", nd.out_id, nd.name);
				for_items(nd, [&](obs_data_t *it) {
					Node *t = resolve(it);
					if (!t || t->kind != Node::Input || t->out_id.empty())
						return;
					const std::string n = std::to_string(obs_data_get_int(it, "id"));
					add_hotkeys(hk, "libobs.show_scene_item." + n, "source.show", t->out_id, t->name);
					add_hotkeys(hk, "libobs.hide_scene_item." + n, "source.hide", t->out_id, t->name);
				});
			}
		}
	}

	obs_data_t *convert_item(obs_data_t *it, const std::string &ref)
	{
		obs_data_t *d = obs_data_create();
		obs_data_set_string(d, "source", ref.c_str());
		OBSDataAutoRelease pos = obs_data_get_obj(it, "pos"), scale = obs_data_get_obj(it, "scale"), bounds = obs_data_get_obj(it, "bounds");
		const auto clampv = [](double v, double lo, double hi) { return std::clamp(v, lo, hi); };
		obs_data_set_double(d, "x", clampv(num(pos, "x", 0), -100000, 100000));
		obs_data_set_double(d, "y", clampv(num(pos, "y", 0), -100000, 100000));
		obs_data_set_double(d, "scaleX", clampv(num(scale, "x", 1), -1000, 1000));
		obs_data_set_double(d, "scaleY", clampv(num(scale, "y", 1), -1000, 1000));
		obs_data_set_double(d, "rot", clampv(num(it, "rot", 0), -360, 360));
		obs_data_set_int(d, "alignment", std::clamp<long long>(has(it, "align") ? obs_data_get_int(it, "align") : 5, 0, 15));
		const long long bt = has(it, "bounds_type") ? obs_data_get_int(it, "bounds_type") : 0;
		obs_data_set_int(d, "boundsType", bt >= 0 && bt <= 5 ? bt : 0);
		obs_data_set_int(d, "boundsAlignment", std::clamp<long long>(obs_data_get_int(it, "bounds_align"), 0, 15));
		obs_data_set_double(d, "boundsWidth", clampv(num(bounds, "x", 0), 0, 100000));
		obs_data_set_double(d, "boundsHeight", clampv(num(bounds, "y", 0), 0, 100000));
		obs_data_set_bool(d, "cropToBounds", obs_data_get_bool(it, "bounds_crop"));
		OBSDataAutoRelease crop = obs_data_create();
		for (const char *side : {"left", "top", "right", "bottom"})
			obs_data_set_int(crop, side, std::clamp<long long>(obs_data_get_int(it, (std::string("crop_") + side).c_str()), 0, 100000));
		obs_data_set_obj(d, "crop", crop);
		obs_data_set_bool(d, "visible", !has(it, "visible") || obs_data_get_bool(it, "visible"));
		obs_data_set_bool(d, "locked", obs_data_get_bool(it, "locked"));
		convert_color(it, d);
		for (const auto &[from, to] : {std::pair{"show_transition", "showTransition"}, std::pair{"hide_transition", "hideTransition"}}) {
			OBSDataAutoRelease t = obs_data_get_obj(it, from);
			const std::string id = t ? str(t, "id") : std::string();
			if (id.empty())
				continue;
			OBSDataAutoRelease o = obs_data_create();
			obs_data_set_string(o, "type", id.c_str()); // a type the program does not offer is ignored on load
			obs_data_set_int(o, "durationMs", std::clamp<long long>(obs_data_get_int(t, "duration"), 50, 5000));
			obs_data_set_obj(d, to, o);
		}
		// The same names OBS writes; unknown ones are ignored when the collection is loaded.
		for (const auto &[from, to] : {std::pair{"blend_type", "blendMode"}, std::pair{"blend_method", "blendMethod"},
					       std::pair{"scale_filter", "scaleFilter"}})
			if (const std::string v = str(it, from); !v.empty() && v.size() <= 16)
				obs_data_set_string(d, to, v.c_str());
		return d;
	}

	obs_data_t *obs_;
	const Capabilities &caps_;
	Result &out_;
	Report &report_;
	GlobalAudio &global_;
	std::vector<Node> nodes_;
	std::map<std::string, Node *> by_name_, by_uuid_;
	std::set<Node *> referenced_;
	std::map<const Node *, std::string> globals_; // the global device sources and their slots
	std::vector<OBSData> sources_doc_, scenes_doc_;
	std::vector<OBSData> groups_doc_;
	std::vector<Node *> scene_nodes_; // parallel to scenes_doc_ (emission order)
	int counter_ = 0;

};

} // namespace

bool convert_collection(obs_data_t *obs, const Capabilities &caps, Result &out, GlobalAudio &global)
{
	if (!obs) {
		out.collection_error = "damaged|collection";
		return false;
	}
	CollectionConverter c(obs, caps, out, global);
	return c.run();
}

// ---------------------------------------------------------------- profile

namespace {

std::string map_encoder(const std::string &obs_id)
{
	const std::string e = lower(obs_id);
	const bool hevc = contains(e, "hevc") || contains(e, "h265"), av1 = contains(e, "av1");
	// The maker first: "obs_qsv11_hevc" is Intel's HEVC, not NVIDIA's.
	if (contains(e, "qsv"))
		return hevc ? "qsv_hevc" : av1 ? "qsv_av1" : "qsv";
	if (contains(e, "amf") || contains(e, "amd"))
		return hevc ? "amf_hevc" : av1 ? "amf_av1" : "amf";
	if (contains(e, "svt"))
		return "svt_av1";
	if (contains(e, "aom"))
		return "aom_av1";
	if (hevc)
		return "hevc";
	if (av1)
		return "av1";
	if (contains(e, "nvenc"))
		return "nvenc";
	if (contains(e, "x264"))
		return "x264";
	return ""; // apple, other FFmpeg encoders: not available here
}

int even(long long v, int lo, int hi)
{
	v = std::clamp<long long>(v, lo, hi);
	return static_cast<int>(v - (v % 2));
}

int allowed_audio_kbps(long long v)
{
	static const int a[] = {64, 96, 128, 160, 192, 256, 320};
	int best = 160;
	long long diff = 1 << 30;
	for (int x : a)
		if (std::llabs(x - v) < diff) {
			diff = std::llabs(x - v);
			best = x;
		}
	return best;
}

// OBS "%CCYY-%MM-%DD %hh-%mm-%ss" -> this program's strftime subset (only %Y %m %d %H %M %S and a safe character set).
std::string convert_pattern(const std::string &obs_pattern, bool &changed)
{
	// The recording name format takes OBS's own tokens and up to two sub-folders (REC-12).
	static const char *const kTokens[] = {"CCYY", "CRES", "ORES", "FPS", "YY", "MM", "DD", "hh", "mm", "ss",
					      "VF",   "Y",    "m",    "d",   "H",  "M",  "S",  "y"};
	std::string out;
	int folders = 0;
	for (size_t i = 0; i < obs_pattern.size(); ++i) {
		const char c = obs_pattern[i];
		if (c == '%') {
			const char *found = nullptr;
			for (const char *token : kTokens)
				if (!found && obs_pattern.compare(i + 1, std::strlen(token), token) == 0)
					found = token;
			if (found) {
				out += std::string("%") + found;
				i += std::strlen(found);
			} else {
				changed = true;
				++i;
			}
		} else if (std::isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '_' || c == ' ') {
			out += c;
		} else if (c == '/' && folders < 2 && !out.empty() && out.back() != '/') {
			out += c;
			++folders;
		} else {
			out += '-';
			changed = true;
		}
	}
	while (!out.empty() && (out.back() == '/' || out.back() == ' '))
		out.pop_back();
	if (out.empty() || out.size() > 64) {
		changed = true;
		return "rec-%Y%m%d-%H%M%S";
	}
	return out;
}

// OBS keeps the rate as a common name, a whole number or a fraction; the profile keeps it exactly.
std::pair<long long, long long> map_fps(const Ini &ini, bool &partial)
{
	const std::string type = ini_get(ini, "Video", "FPSType", "0");
	long long n = 30, d = 1;
	if (type == "1") {
		n = to_int(ini_get(ini, "Video", "FPSInt", "30"), 30);
	} else if (type == "2") {
		n = to_int(ini_get(ini, "Video", "FPSNum", "30"), 30);
		d = to_int(ini_get(ini, "Video", "FPSDen", "1"), 1);
	} else {
		const std::string c = ini_get(ini, "Video", "FPSCommon", "30");
		if (c == "29.97")
			n = 30000, d = 1001;
		else if (c == "59.94")
			n = 60000, d = 1001;
		else if (c == "24 NTSC")
			n = 24000, d = 1001;
		else
			n = to_int(c.substr(0, c.find(' ')), 30); // "25 PAL" -> 25
	}
	partial = !video_rules::fps_valid(n, d);
	if (partial)
		n = 30, d = 1;
	return {n, d};
}

} // namespace

bool convert_profile(const Ini &ini, const std::string &fallback_name, obs_data_t *stream_encoder, obs_data_t *record_encoder,
		     obs_data_t *service, const Capabilities &caps, const GlobalAudio &global, bool has_collection, Result &out)
{
	Report &rep = out.report;
	out.has_profile = true;
	out.profile_name = trim(ini_get(ini, "General", "Name", fallback_name));
	if (out.profile_name.empty())
		out.profile_name = fallback_name;
	const auto encoder_ok = [&](const std::string &kind) { return !caps.encoder_available || caps.encoder_available(kind); };

	// ---- video
	const int bw = even(to_int(ini_get(ini, "Video", "BaseCX", "1920"), 1920), 320, 3840);
	const int bh = even(to_int(ini_get(ini, "Video", "BaseCY", "1080"), 1080), 240, 2160);
	bool fps_partial = false;
	const auto [fps, fps_den] = map_fps(ini, fps_partial);
	OBSDataAutoRelease video = obs_data_create();
	obs_data_set_int(video, "baseWidth", bw);
	obs_data_set_int(video, "baseHeight", bh);
	obs_data_set_int(video, "fps", fps);
	if (fps_den != 1)
		obs_data_set_int(video, "fpsDen", fps_den);
	{
		const std::string format = ini_get(ini, "Video", "ColorFormat", "NV12");
		const std::string space = ini_get(ini, "Video", "ColorSpace", "709");
		if (video_rules::color_format_known(format) && video_rules::color_space_known(space) &&
		    !video_rules::color_conflict(format, space)) {
			obs_data_set_string(video, "colorFormat", format.c_str());
			obs_data_set_string(video, "colorSpace", space.c_str());
		}
		if (ini_get(ini, "Video", "ColorRange", "Partial") == "Full")
			obs_data_set_string(video, "colorRange", "full");
		const std::string scale = ini_get(ini, "Video", "ScaleType", "bicubic");
		if (scale == "bilinear" || scale == "lanczos" || scale == "area")
			obs_data_set_string(video, "scaleFilter", scale.c_str());
	}
	out.video = video.Get();
	obs_data_addref(video);
	rep.add("video", fps_partial ? "partial" : "ok", std::to_string(bw) + "x" + std::to_string(bh) + " @" + std::to_string(fps) +
			(fps_den != 1 ? "/" + std::to_string(fps_den) : ""),
		fps_partial ? "fps_rounded" : "");
	const int ow = even(to_int(ini_get(ini, "Video", "OutputCX", std::to_string(bw)), bw), 256, 3840);
	const int oh = even(to_int(ini_get(ini, "Video", "OutputCY", std::to_string(bh)), bh), 144, 2160);

	// ---- encoder settings
	const bool advanced = ini_get(ini, "Output", "Mode", "Simple") == "Advanced";
	std::string stream_enc_id = advanced ? ini_get(ini, "AdvOut", "Encoder", "x264") : ini_get(ini, "SimpleOutput", "StreamEncoder", "x264");
	long long vbitrate = advanced ? static_cast<long long>(num(stream_encoder, "bitrate", 2500))
				      : to_int(ini_get(ini, "SimpleOutput", "VBitrate", "2500"), 2500);
	long long keyint = advanced ? static_cast<long long>(num(stream_encoder, "keyint_sec", 0)) : 0;
	if (keyint <= 0)
		keyint = 2;
	long long abitrate = 160;
	if (advanced) {
		const std::string track = ini_get(ini, "AdvOut", "TrackIndex", "1");
		abitrate = to_int(ini_get(ini, "AdvOut", std::string("Track" + track + "Bitrate").c_str(), "160"), 160);
	} else {
		abitrate = to_int(ini_get(ini, "SimpleOutput", "ABitrate", "160"), 160);
	}
	std::string stream_kind = map_encoder(stream_enc_id);
	bool enc_partial = false;
	if (stream_kind != "nvenc" && stream_kind != "x264" && stream_kind != "qsv" && stream_kind != "amf") {
		enc_partial = true; // HEVC/AV1 need a service that takes them: an imported channel starts with H.264
		stream_kind = "x264";
	} else if (!encoder_ok(stream_kind)) {
		enc_partial = true;
		stream_kind = "x264";
	}
	const long long clamped_kbps = std::clamp<long long>(vbitrate, 300, 50000);
	rep.add("encoder", enc_partial || clamped_kbps != vbitrate ? "partial" : "ok", stream_enc_id,
		enc_partial ? "encoder_fallback|" + stream_kind : clamped_kbps != vbitrate ? "bitrate_clamped" : stream_kind);

	OBSDataAutoRelease stream = obs_data_create();
	OBSDataAutoRelease sv = obs_data_create();
	obs_data_set_string(sv, "encoder", stream_kind.c_str());
	obs_data_set_int(sv, "width", ow);
	obs_data_set_int(sv, "height", oh);
	obs_data_set_int(sv, "fpsDivisor", 1);
	obs_data_set_int(sv, "bitrateKbps", clamped_kbps);
	obs_data_set_int(sv, "keyintSec", std::clamp<long long>(keyint, 1, 10));
	obs_data_set_obj(stream, "video", sv);
	OBSDataAutoRelease sa = obs_data_create();
	obs_data_set_int(sa, "bitrateKbps", allowed_audio_kbps(abitrate));
	obs_data_set_int(sa, "track", 1);
	obs_data_set_obj(stream, "audio", sa);
	if (ow != bw || oh != bh)
		rep.add("video", "ok", std::to_string(ow) + "x" + std::to_string(oh), "output_scaled");
	// Reconnect settings of OBS's [Output].
	if (ini.count("Output")) {
		OBSDataAutoRelease rc = obs_data_create();
		const std::string rec = ini_get(ini, "Output", "Reconnect", "true");
		obs_data_set_bool(rc, "enabled", rec == "true" || rec == "1");
		obs_data_set_int(rc, "retryDelaySec", std::clamp<long long>(to_int(ini_get(ini, "Output", "RetryDelay", "2"), 2), 1, 30));
		obs_data_set_int(rc, "maxRetries", std::clamp<long long>(to_int(ini_get(ini, "Output", "MaxRetries", "25"), 25), 0, 100));
		obs_data_set_obj(stream, "reconnect", rc);
	}

	// ---- service: only the server address; the key is never read
	std::string server, service_name;
	if (service) {
		const std::string type = str(service, "type");
		OBSDataAutoRelease ss = obs_data_get_obj(service, "settings");
		service_name = str(ss, "service");
		std::string s = trim(str(ss, "server"));
		if ((type == "rtmp_custom" || type == "rtmp_common") && starts_with(lower(s), "rtmp")) {
			if (platform_adapters::server_problem(s).empty())
				server = s;
			else
				rep.add("service", "manual", service_name.empty() ? type : service_name, "server_invalid");
		}
		rep.add("service", "manual", service_name.empty() ? type : service_name,
			server.empty() ? "server_and_key_manual" : "key_not_imported");
	} else {
		rep.add("service", "manual", "service.json", "no_service");
	}
	OBSDataAutoRelease svc = obs_data_create();
	obs_data_set_string(svc, "adapter", "custom-rtmp");
	OBSDataAutoRelease svs = obs_data_create();
	obs_data_set_string(svs, "server", server.c_str());
	obs_data_set_obj(svc, "settings", svs);
	obs_data_set_obj(stream, "service", svc);
	obs_data_set_string(stream, "name", ("OBS: " + out.profile_name).c_str());
	out.stream = stream.Get();
	obs_data_addref(stream);

	// ---- recording
	OBSDataAutoRelease rec = obs_data_create();
	std::string fmt = advanced ? ini_get(ini, "AdvOut", "RecFormat2", ini_get(ini, "AdvOut", "RecFormat", "mkv"))
				   : ini_get(ini, "SimpleOutput", "RecFormat2", "mkv");
	fmt = lower(fmt);
	bool fmt_partial = false;
	static const std::set<std::string> kFormats = {"mkv", "mp4", "mov", "fragmented_mp4", "fragmented_mov", "flv", "mpegts"};
	if (!kFormats.count(fmt)) {
		fmt_partial = true;
		fmt = (fmt == "hybrid_mp4") ? "fragmented_mp4" : "mkv";
	}
	bool pat_changed = false;
	const std::string pattern = convert_pattern(ini_get(ini, "Output", "FilenameFormatting", ini_get(ini, "General", "FilenameFormatting", "%CCYY-%MM-%DD %hh-%mm-%ss")), pat_changed);
	obs_data_set_string(rec, "fileNamePattern", pattern.c_str());
	std::string rec_enc_id, quality;
	bool share = false;
	if (advanced) {
		rec_enc_id = ini_get(ini, "AdvOut", "RecEncoder", "none");
		share = rec_enc_id.empty() || lower(rec_enc_id) == "none";
		if (lower(ini_get(ini, "AdvOut", "RecType", "Standard")) == "ffmpeg") {
			rep.add("recording", "partial", "custom output (FFmpeg)", "ffmpeg_output");
			share = true;
		}
	} else {
		quality = ini_get(ini, "SimpleOutput", "RecQuality", "Stream");
		rec_enc_id = ini_get(ini, "SimpleOutput", "RecEncoder", "x264");
		share = quality == "Stream";
	}
	std::set<int> tracks;
	if (advanced) {
		const long long mask = to_int(ini_get(ini, "AdvOut", "RecTracks", "1"), 1);
		for (int t = 0; t < 6; ++t)
			if (mask & (1LL << t))
				tracks.insert(t + 1);
	}
	if (tracks.empty())
		tracks.insert(1);
	OBSDataAutoRelease ra = obs_data_create();
	obs_data_set_int(ra, "bitrateKbps", allowed_audio_kbps(abitrate));
	OBSDataArrayAutoRelease ta = obs_data_array_create();
	for (int t : tracks) {
		OBSDataAutoRelease it = obs_data_create();
		obs_data_set_int(it, "track", t);
		obs_data_array_push_back(ta, it);
	}
	obs_data_set_array(ra, "tracks", ta);
	obs_data_set_obj(rec, "audio", ra);
	OBSDataAutoRelease rv = obs_data_create();
	std::string rec_kind = stream_kind;
	std::string rate_control = "cbr";
	long long cq = 23, rbitrate = clamped_kbps;
	bool rec_partial = fmt_partial || pat_changed;
	std::string rec_note = fmt_partial ? "format_changed|" + fmt : pat_changed ? "pattern_changed" : "";
	if (share) {
		obs_data_set_string(rec, "encoderMode", "stream");
		obs_data_set_string(rec, "streamPresetId", "stream-1"); // remapped by the importer
	} else {
		obs_data_set_string(rec, "encoderMode", "own");
		std::string k = map_encoder(rec_enc_id);
		if (k.empty() || !encoder_ok(k)) {
			rec_partial = true;
			rec_note = "encoder_fallback|x264";
			k = "x264";
		}
		rec_kind = k;
		if (advanced) {
			rbitrate = static_cast<long long>(num(record_encoder, "bitrate", 6000));
			const std::string rc = lower(str(record_encoder, "rate_control"));
			rate_control = rc == "vbr"	 ? "vbr"
				       : rc == "lossless" ? "lossless"
				       : (rc == "cqp" || rc == "crf" || rc == "icq" || rc == "cq") ? "cqp"
												   : "cbr";
			if (has(record_encoder, "cqp"))
				cq = static_cast<long long>(num(record_encoder, "cqp", 23));
			else if (has(record_encoder, "crf"))
				cq = static_cast<long long>(num(record_encoder, "crf", 23));
		} else if (quality == "Small" || quality == "HQ" || quality == "Lossless") {
			rate_control = "cqp";
			cq = quality == "Small" ? 23 : 18;
			rec_partial = true;
			rec_note = "quality_preset";
			if (quality == "Lossless") { // OBS writes its own FFmpeg format here; x264 without loss is the same picture
				rec_kind = "x264";
				rate_control = "lossless";
				rec_note = "lossless_x264";
			}
		}
		obs_data_set_string(rec, "streamPresetId", "");
		obs_data_set_string(rv, "encoder", rec_kind.c_str());
		obs_data_set_int(rv, "width", ow);
		obs_data_set_int(rv, "height", oh);
		obs_data_set_int(rv, "fpsDivisor", 1);
		obs_data_set_int(rv, "bitrateKbps", std::clamp<long long>(rbitrate, 300, 50000));
		obs_data_set_int(rv, "keyintSec", 2);
		obs_data_set_string(rv, "rateControl", rate_control.c_str());
		obs_data_set_int(rv, "cqLevel", std::clamp<long long>(cq, 1, 51));
		obs_data_set_obj(rec, "video", rv);
	}
	// The container must hold the codec: MKV holds everything this program records.
	if (fmt != "mkv" && (rec_kind == "av1" || (rec_kind == "hevc" && (fmt == "mov" || fmt == "fragmented_mov")))) {
		fmt = "mkv";
		rec_partial = true;
		rec_note = "format_changed|mkv";
	}
	obs_data_set_string(rec, "container", fmt.c_str());
	obs_data_set_string(rec, "name", ("OBS: " + out.profile_name).c_str());
	out.recording = rec.Get();
	obs_data_addref(rec);
	rep.add("recording", rec_partial ? "partial" : "ok", fmt + (share ? " (stream encoder)" : " (" + rec_kind + ")"), rec_note);
	const std::string folder = advanced ? ini_get(ini, "AdvOut", "RecFilePath") : ini_get(ini, "SimpleOutput", "FilePath");
	if (!folder.empty())
		rep.add("recording", "manual", "folder", "recording_folder|" + folder); // an app-wide setting: never overwritten by an import

	// ---- audio preset
	OBSDataAutoRelease audio = obs_data_create();
	const long long sample_rate = to_int(ini_get(ini, "Audio", "SampleRate", "48000"), 48000);
	obs_data_set_int(audio, "sampleRate", 48000);
	rep.add("audio", sample_rate == 48000 ? "ok" : "partial", std::to_string(sample_rate) + " Hz", sample_rate == 48000 ? "" : "sample_rate_48000");
	obs_data_set_string(audio, "name", ("OBS: " + out.profile_name).c_str());
	OBSDataAutoRelease ch = obs_data_create();
	for (const auto &[key, slot] : kGlobalDevices) {
		const GlobalAudio::Channel *c = global.find(slot);
		obs_data_set_string(audio, (std::string(slot) + "Device").c_str(), c ? c->device.c_str() : "disabled");
		if (!c)
			continue;
		OBSDataAutoRelease st = obs_data_create();
		obs_data_set_double(st, "volumeDb", c->db);
		obs_data_set_bool(st, "muted", c->muted);
		OBSDataArrayAutoRelease filters = obs_data_get_array(c->holder, "filters");
		obs_data_set_array(st, "filters", filters);
		obs_data_set_obj(ch, slot, st);
	}
	obs_data_set_string(audio, "monitoringDevice", "default");
	if (!global.channels.empty())
		obs_data_set_obj(audio, "channels", ch);
	if (!has_collection)
		rep.add("audio", "manual", "devices", "devices_need_collection");
	out.audio = audio.Get();
	obs_data_addref(audio);
	return true;
}

// ---------------------------------------------------------------- files -> result

Result load(const Candidate *profile, const Candidate *collection, const Capabilities &caps)
{
	Result r;
	GlobalAudio global;
	if (collection) {
		std::string err;
		OBSDataAutoRelease obs = read_json(collection->path, err);
		r.collection_name = collection->name;
		if (!obs) {
			r.collection_error = err;
			r.report.add("scene", "manual", collection->name, "collection_" + err);
		} else if (!convert_collection(obs, caps, r, global)) {
			r.report.add("scene", "manual", collection->name, "collection_failed|" + r.collection_error);
		}
	}
	if (profile) {
		std::string text, err;
		if (!read_file(profile->path / "basic.ini", text, err)) {
			r.profile_error = err;
			r.report.add("profile", "manual", profile->name, "profile_" + err);
		} else {
			const Ini ini = parse_ini(text);
			std::string e2;
			OBSDataAutoRelease se = read_json(profile->path / "streamEncoder.json", e2);
			OBSDataAutoRelease re = read_json(profile->path / "recordEncoder.json", e2);
			OBSDataAutoRelease sv = read_json(profile->path / "service.json", e2);
			if (sv) {
				// The only thing taken from service.json is the server address; drop the key at once.
				OBSDataAutoRelease ss = obs_data_get_obj(sv, "settings");
				if (ss)
					obs_data_erase(ss, "key");
			}
			convert_profile(ini, profile->name, se, re, sv, caps, global, collection != nullptr && r.collection, r);
			convert_profile_hotkeys(ini, r);
		}
	}
	host_log::info("obs import: converted %d scene(s), %d source(s); report ok=%d partial=%d unsupported=%d manual=%d", r.scenes, r.sources,
		       r.report.ok, r.report.partial, r.report.unsupported, r.report.manual);
	return r;
}

// ---------------------------------------------------------------- self test

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s obs_import: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	Capabilities caps;
	caps.source_type = [](const std::string &id) -> std::string {
		static const std::set<std::string> ok = {"color_source", "image_source", "browser_source", "ffmpeg_source", "text_gdiplus",
							 "wasapi_input_capture", "wasapi_output_capture", "dshow_input", "monitor_capture"};
		const std::string base = strip_version(id);
		return ok.count(base) ? id : "";
	};
	caps.filter_allowed = [](const std::string &id) { return id == "gain_filter" || id == "crop_filter" || id == "vst_filter"; };
	caps.encoder_available = [](const std::string &k) { return k == "x264" || k == "nvenc"; };
	caps.device_exists = [](bool, const std::string &id) { return id != "gone"; };
	caps.file_exists = [](const std::string &p) { return p.find("missing") == std::string::npos; };

	// Synthetic collection: nested scene, a group, a shared source, secrets, URLs, filters, unsupported plugin source.
	const char *json = R"({
	  "name":"Show","current_scene":"Main","scene_order":[{"name":"Main"},{"name":"Other"}],
	  "current_transition":"Fade","transition_duration":500,"transitions":[{"name":"Wipe","id":"wipe_transition","settings":{"luma_image":"linear-h.png"}}],
	  "modules":{"scripts-tool":[{"path":"C:/evil.py"}]},
	  "sources":[
	   {"id":"scene","name":"Main","uuid":"u-main","settings":{"items":[
	      {"name":"Color","source_uuid":"u-color","pos":{"x":10,"y":20},"scale":{"x":2,"y":2},"rot":45,"align":5,"bounds_type":0,"bounds":{"x":0,"y":0},"crop_left":5,"crop_top":6,"crop_right":7,"crop_bottom":8,"visible":true,"locked":true,"show_transition":{"id":"fade_transition","duration":400}},
	      {"name":"Web","source_uuid":"u-web","pos":{"x":0,"y":0},"scale":{"x":1,"y":1},"visible":false},
	      {"name":"Grp","source_uuid":"u-grp","pos":{"x":100,"y":100},"scale":{"x":1,"y":1}},
	      {"name":"Other","source_uuid":"u-other","pos":{"x":0,"y":0},"scale":{"x":0.5,"y":0.5}},
	      {"name":"Plug","source_uuid":"u-plug","pos":{"x":0,"y":0},"scale":{"x":1,"y":1}}]}},
	   {"id":"scene","name":"Other","uuid":"u-other","private_settings":{"transition":"Wipe","transition_duration":700},"settings":{"items":[
	      {"name":"Color","source_uuid":"u-color","pos":{"x":1,"y":2},"scale":{"x":1,"y":1}},
	      {"name":"Main","source_uuid":"u-main","pos":{"x":0,"y":0},"scale":{"x":1,"y":1}}]}},
	   {"id":"group","name":"Grp","uuid":"u-grp","settings":{"items":[{"name":"Img","source_uuid":"u-img","pos":{"x":5,"y":5},"scale":{"x":1,"y":1},"blend_type":"additive"}]}},
	   {"id":"color_source_v3","name":"Color","uuid":"u-color","deinterlace_mode":3,"deinterlace_field_order":1,"settings":{"color":4278190335,"width":1920,"height":1080,"token":"SECRET"},
	      "filters":[{"id":"crop_filter","name":"Crop","enabled":true,"settings":{"left":10}},{"id":"vst_filter","name":"VST","enabled":true,"settings":{"plugin_path":"C:/elsewhere/unknown.dll"}}]},
	   {"id":"browser_source","name":"Web","uuid":"u-web","settings":{"url":"https://user:pw@overlay.example/widget?theme=dark&token=abc&lang=ko","width":800,"height":600}},
	   {"id":"image_source","name":"Img","uuid":"u-img","settings":{"file":"C:/missing/logo.png"}},
	   {"id":"ndi_source","name":"Plug","uuid":"u-plug","settings":{}}
	  ],
	  "DesktopAudioDevice1":{"id":"wasapi_output_capture","name":"Desktop Audio","uuid":"u-da","volume":0.5,"muted":false,"settings":{"device_id":"default"}},
	  "AuxAudioDevice1":{"id":"wasapi_input_capture","name":"Mic/Aux","uuid":"u-mic","volume":1.0,"muted":true,"settings":{"device_id":"gone"}},
	  "AuxAudioDevice3":{"id":"wasapi_input_capture","name":"Mic 3","uuid":"u-mic3","volume":1.0,"muted":false,"settings":{"device_id":"default"},
	      "filters":[{"id":"gain_filter","name":"Gain","enabled":true,"settings":{"db":3}}]}})";
	OBSDataAutoRelease doc = obs_data_create_from_json(json);
	Result r;
	GlobalAudio g;
	const bool conv = convert_collection(doc, caps, r, g);
	{
		const std::string out_json = r.collection ? obs_data_get_json(r.collection) : "";
		check(out_json.find("\"wipe_transition\"") != std::string::npos && out_json.find("linear-h.png") != std::string::npos &&
			      out_json.find("\"durationMs\":700") != std::string::npos,
		      "a scene's own transition and its settings");
		check(out_json.find("\"showTransition\"") != std::string::npos && out_json.find("\"durationMs\":400") != std::string::npos,
		      "an item's show transition");
		check(out_json.find("\"deinterlaceMode\":3") != std::string::npos && out_json.find("\"deinterlaceFieldOrder\":1") != std::string::npos,
		      "deinterlacing");
	}
	check(conv && r.collection, "collection converts");
	check(r.scenes == 2 && r.sources == 3, "scenes (Main, Other) and sources (color, web, image; the plugin source is left out)");
	{
		OBSDataArrayAutoRelease groups = obs_data_get_array(r.collection, "groups");
		OBSDataAutoRelease g0 = obs_data_array_item(groups, 0);
		OBSDataArrayAutoRelease gi = obs_data_get_array(g0, "items");
		OBSDataAutoRelease child = obs_data_array_item(gi, 0);
		check(obs_data_array_count(groups) == 1 && obs_data_array_count(gi) == 1 && str(child, "blendMode") == "additive",
		      "the group stays a group, with its item's blend mode");
	}
	std::string all = r.collection ? obs_data_get_json(r.collection) : "";
	check(all.find("SECRET") == std::string::npos && all.find("token") == std::string::npos, "secret-looking settings removed");
	check(all.find("user:pw") == std::string::npos && all.find("abc") == std::string::npos &&
		      all.find("overlay.example/widget?theme=dark&lang=ko") != std::string::npos,
	      "user:password@ and token parameter removed from the URL, other parameters kept");
	check(all.find("vst_filter") != std::string::npos && all.find("unknown.dll") == std::string::npos, "VST DLL path not taken from a file");
	const GlobalAudio::Channel *desk = g.find("desktop"), *mic = g.find("mic"), *mic3 = g.find("mic3");
	const auto filters_of = [](const GlobalAudio::Channel &c) {
		OBSDataArrayAutoRelease f = obs_data_get_array(c.holder, "filters");
		return obs_data_array_count(f);
	};
	check(desk && mic && mic3 && g.channels.size() == 3 && mic->muted && mic->device == "default" && std::fabs(desk->db + 6.02) < 0.1 &&
		      filters_of(*mic3) == 1,
	      "global audio devices (missing device falls back to default), volume in dB");
	bool missing_noted = false, plugin_noted = false, script_noted = false, shared_ok = false;
	for (const auto &e : r.report.entries) {
		missing_noted |= starts_with(e.note, "file_missing");
		plugin_noted |= e.status == "unsupported" && starts_with(e.note, "type_unsupported|ndi_source");
		script_noted |= e.area == "plugin" && e.note == "scripts_not_run";
	}
	check(missing_noted, "missing media file reported");
	check(plugin_noted, "unsupported plugin source reported");
	check(script_noted, "scripts are reported, not run");
	{
		OBSDataArrayAutoRelease scenes = obs_data_get_array(r.collection, "scenes");
		OBSDataAutoRelease main = obs_data_array_item(scenes, 0), other = obs_data_array_item(scenes, 1);
		OBSDataArrayAutoRelease mi = obs_data_get_array(main, "items"), oi = obs_data_get_array(other, "items");
		OBSDataAutoRelease first = obs_data_array_item(mi, 0), second_of_other = obs_data_array_item(oi, 0);
		shared_ok = str(first, "source") == str(second_of_other, "source");
		check(obs_data_array_count(mi) == 4, "plugin item skipped, 4 items kept");
		check(std::fabs(obs_data_get_double(first, "rot") - 45) < 1e-6 && obs_data_get_bool(first, "locked") &&
			      obs_data_get_int(OBSDataAutoRelease(obs_data_get_obj(first, "crop")), "right") == 7,
		      "item transform, crop and lock");
		OBSDataArrayAutoRelease oi2 = obs_data_get_array(other, "items");
		check(obs_data_array_count(oi2) == 1, "nested scene cycle (Other -> Main -> Other) cut");
	}
	check(shared_ok, "shared source stays one source in both scenes");
	{
		OBSDataArrayAutoRelease sc = obs_data_get_array(r.collection, "scenes");
		OBSDataAutoRelease first_scene = obs_data_array_item(sc, 0);
		check(str(r.collection, "currentSceneId") == str(first_scene, "id"), "current scene");
	}
	OBSDataAutoRelease tr = obs_data_get_obj(r.collection, "transition");
	check(str(tr, "type") == "fade_transition" && obs_data_get_int(tr, "durationMs") == 500, "transition");

	// Browser URL rules
	bool s1 = false;
	check(clean_url("javascript:alert(1)", {"http", "https"}, s1).empty() && clean_url("file:///c:/x", {"http", "https"}, s1).empty(),
	      "script and file URLs refused");
	check(clean_url("rtmp://a:b@h/x", {"rtmp"}, s1) == "rtmp://h/x" && s1, "userinfo stripped");

	// Profile
	const Ini ini = parse_ini("[General]\nName=Main PC\n[Video]\nBaseCX=1920\nBaseCY=1080\nOutputCX=1280\nOutputCY=720\nFPSType=0\nFPSCommon=59.94\n"
				  "[Output]\nMode=Advanced\nFilenameFormatting=%CCYY-%MM-%DD %hh-%mm-%ss\n[AdvOut]\nEncoder=jim_hevc_nvenc\nTrackIndex=1\nTrack1Bitrate=192\n"
				  "RecFormat2=hybrid_mp4\nRecEncoder=none\nRecTracks=5\nRecFilePath=D:/Rec\n[Audio]\nSampleRate=44100\n");
	OBSDataAutoRelease se = obs_data_create_from_json("{\"bitrate\":6000,\"keyint_sec\":0}");
	OBSDataAutoRelease sv = obs_data_create_from_json(
		"{\"type\":\"rtmp_custom\",\"settings\":{\"server\":\"rtmp://live.example/app\",\"key\":\"LIVEKEY123\",\"use_auth\":true}}");
	Result pr;
	convert_profile(ini, "fallback", se, nullptr, sv, caps, g, true, pr);
	OBSDataAutoRelease v = obs_data_get_obj(pr.video, "x");
	check(obs_data_get_int(pr.video, "fps") == 60000 && obs_data_get_int(pr.video, "fpsDen") == 1001 &&
		      obs_data_get_int(pr.video, "baseWidth") == 1920,
	      "video 59.94 kept as 60000/1001");
	OBSDataAutoRelease sver = obs_data_get_obj(pr.stream, "video");
	check(str(sver, "encoder") == "x264" && obs_data_get_int(sver, "bitrateKbps") == 6000 && obs_data_get_int(sver, "width") == 1280,
	      "HEVC stream encoder falls back to x264 (reported), bitrate and output size taken");
	std::string pj = std::string(obs_data_get_json(pr.stream)) + obs_data_get_json(pr.recording) + obs_data_get_json(pr.audio);
	check(pj.find("LIVEKEY123") == std::string::npos && pj.find("live.example") != std::string::npos, "stream key not carried, server address kept");
	check(str(pr.recording, "container") == "fragmented_mp4" && str(pr.recording, "encoderMode") == "stream" &&
		      str(pr.recording, "fileNamePattern") == "%CCYY-%MM-%DD %hh-%mm-%ss",
	      "recording container, shared encoder, file name pattern");
	OBSDataAutoRelease ra = obs_data_get_obj(pr.recording, "audio");
	OBSDataArrayAutoRelease ta = obs_data_get_array(ra, "tracks");
	check(obs_data_array_count(ta) == 2, "recording tracks from the mask");
	check(obs_data_get_int(pr.audio, "sampleRate") == 48000 && str(pr.audio, "micDevice") == "default", "audio preset");
	bool folder_manual = false;
	for (const auto &e : pr.report.entries)
		folder_manual |= e.status == "manual" && starts_with(e.note, "recording_folder|");
	check(folder_manual, "recording folder is reported, not applied");

	// Damaged input
	OBSDataAutoRelease bad = obs_data_create_from_json("{\"sources\":[]}");
	Result br;
	GlobalAudio bg;
	check(!convert_collection(bad, caps, br, bg) && !br.collection_error.empty(), "empty collection refused with a reason");
	check(parse_ini("garbage\n[X]\na=1\n")["X"]["a"] == "1", "ini parser ignores junk");
	return failures;
}

} // namespace obs_import
