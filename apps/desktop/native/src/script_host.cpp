#include "script_host.hpp"

#include "host_log.hpp"
#include "source_properties.hpp"

#include <obs-scripting.h>

#include <windows.h>

#include <algorithm>
#include <cctype>
#include <deque>
#include <map>
#include <mutex>

namespace {

constexpr size_t kMaxScripts = 20;
constexpr size_t kLogLines = 50;

std::mutex g_log_mutex;
std::map<const obs_script_t *, std::deque<std::string>> g_logs; // by script

void on_log(void *, obs_script_t *script, int, const char *message)
{
	std::lock_guard<std::mutex> lock(g_log_mutex);
	auto &lines = g_logs[script];
	lines.emplace_back(message ? std::string(message).substr(0, 500) : std::string());
	if (lines.size() > kLogLines)
		lines.pop_front();
}

std::string lowered(std::string s)
{
	std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	return s;
}

std::string utf8(const std::filesystem::path &p) // libobs takes UTF-8; path::string() is the ANSI code page
{
	const auto s = p.u8string();
	return std::string(reinterpret_cast<const char *>(s.data()), s.size());
}

// A local .lua file named by its full path (no network paths: their content can change under us).
bool usable(const std::string &path)
{
	const std::filesystem::path p = std::filesystem::u8path(path);
	std::error_code ec;
	return p.is_absolute() && p.wstring().rfind(L"\\\\", 0) != 0 && p.wstring().rfind(L"//", 0) != 0 &&
	       GetDriveTypeW(p.root_path().c_str()) != DRIVE_REMOTE && // a mapped network drive
	       lowered(utf8(p.extension())) == ".lua" && std::filesystem::is_regular_file(p, ec);
}

using Props = std::unique_ptr<obs_properties_t, decltype(&obs_properties_destroy)>;

// The shared description offers only allow-listed buttons of sources; a script's buttons are its own code.
void allow_buttons(obs_data_array_t *properties)
{
	for (size_t i = 0; i < obs_data_array_count(properties); ++i) {
		OBSDataAutoRelease d = obs_data_array_item(properties, i);
		if (std::string(obs_data_get_string(d, "type")) == "button")
			obs_data_set_bool(d, "allowed", true);
		OBSDataArrayAutoRelease children = obs_data_get_array(d, "children");
		if (children)
			allow_buttons(children);
	}
}

} // namespace

struct ScriptHost::Script {
	std::string id, path;
	obs_script_t *handle = nullptr; // null: the file is missing now (the entry and its settings are kept)
	OBSData settings;
};

ScriptHost::ScriptHost(std::filesystem::path list_file) : file_(std::move(list_file)) {}

ScriptHost::~ScriptHost()
{
	shutdown();
}

bool ScriptHost::load_library()
{
	if (loaded_)
		return true;
	if (!obs_scripting_load()) {
		host_log::error("scripts: the scripting library could not be loaded");
		return false;
	}
	obs_scripting_set_log_callback(on_log, nullptr);
	loaded_ = true;
	return true;
}

bool ScriptHost::create(const std::string &path, obs_data_t *settings)
{
	auto s = std::make_unique<Script>();
	s->id = "script-" + std::to_string(next_++);
	s->path = path;
	OBSDataAutoRelease own = obs_data_create_from_json(settings ? obs_data_get_json(settings) : "{}");
	s->settings = OBSData(own.Get());
	if (usable(path) && load_library())
		s->handle = obs_script_create(path.c_str(), s->settings);
	const bool ok = s->handle && obs_script_loaded(s->handle);
	host_log::info("scripts: '%s' %s", utf8(std::filesystem::u8path(path).filename()).c_str(), ok ? "loaded" : "not loaded");
	scripts_.push_back(std::move(s));
	return ok;
}

void ScriptHost::start()
{
	OBSDataAutoRelease doc = obs_data_create_from_json_file(utf8(file_).c_str());
	OBSDataArrayAutoRelease arr = doc ? obs_data_get_array(doc, "scripts") : nullptr;
	for (size_t i = 0; arr && i < obs_data_array_count(arr) && scripts_.size() < kMaxScripts; ++i) {
		OBSDataAutoRelease d = obs_data_array_item(arr, i);
		OBSDataAutoRelease settings = obs_data_get_obj(d, "settings");
		create(obs_data_get_string(d, "path"), settings);
	}
}

void ScriptHost::save() const
{
	OBSDataAutoRelease doc = obs_data_create();
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &s : scripts_) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "path", s->path.c_str());
		OBSDataAutoRelease now = s->handle ? obs_script_save(s->handle) : nullptr;
		obs_data_set_obj(d, "settings", now ? now.Get() : s->settings.Get());
		obs_data_array_push_back(arr, d);
	}
	obs_data_set_array(doc, "scripts", arr);
	if (!obs_data_save_json_safe(doc, utf8(file_).c_str(), "tmp", "bak"))
		host_log::error("scripts: the script list could not be saved");
}

void ScriptHost::shutdown()
{
	if (!scripts_.empty())
		save();
	for (const auto &s : scripts_)
		if (s->handle)
			obs_script_destroy(s->handle);
	scripts_.clear();
	if (loaded_) {
		obs_scripting_set_log_callback(nullptr, nullptr);
		obs_scripting_unload();
		loaded_ = false;
	}
	std::lock_guard<std::mutex> lock(g_log_mutex);
	g_logs.clear();
}

ScriptHost::Script *ScriptHost::find(const std::string &id) const
{
	for (const auto &s : scripts_)
		if (s->id == id)
			return s.get();
	return nullptr;
}

obs_data_t *ScriptHost::list() const
{
	obs_data_t *out = obs_data_create();
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &s : scripts_) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "id", s->id.c_str());
		obs_data_set_string(d, "path", s->path.c_str());
		const bool loaded = s->handle && obs_script_loaded(s->handle);
		obs_data_set_bool(d, "loaded", loaded);
		const char *about = loaded ? obs_script_get_description(s->handle) : nullptr;
		obs_data_set_string(d, "description", about ? about : "");
		std::string text;
		{
			std::lock_guard<std::mutex> lock(g_log_mutex);
			if (const auto it = g_logs.find(s->handle); s->handle && it != g_logs.end())
				for (const auto &line : it->second)
					text += line + "\n";
		}
		obs_data_set_string(d, "log", text.c_str());
		obs_data_array_push_back(arr, d);
	}
	obs_data_set_array(out, "scripts", arr);
	return out;
}

bool ScriptHost::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	if (c == "script.list") {
		result = list();
		return true;
	}
	if (c == "script.add") {
		std::string path;
		if (!protocol::get_string(p, "path", path, err, 4096))
			return false;
		if (!usable(path)) {
			err = {"invalid_params", "script_path|"};
			return false;
		}
		const std::filesystem::path wanted = std::filesystem::u8path(path);
		for (const auto &s : scripts_) {
			std::error_code ec;
			if (std::filesystem::equivalent(wanted, std::filesystem::u8path(s->path), ec)) {
				err = {"rejected", "script_twice|"};
				return false;
			}
		}
		if (scripts_.size() >= kMaxScripts) {
			err = {"rejected", "limit|" + std::to_string(kMaxScripts)};
			return false;
		}
		create(path, nullptr); // kept even when it fails to load: its log says why
		save();
		result = list();
		return true;
	}
	std::string id;
	if (!protocol::get_string(p, "id", id, err, 32))
		return false;
	Script *s = find(id);
	if (!s) {
		err = {"not_found", "not_found|script"};
		return false;
	}
	if (c == "script.remove") {
		if (s->handle) {
			obs_script_destroy(s->handle);
			std::lock_guard<std::mutex> lock(g_log_mutex);
			g_logs.erase(s->handle);
		}
		std::erase_if(scripts_, [&](const auto &e) { return e.get() == s; });
		save();
		result = list();
		return true;
	}
	if (c == "script.reload") {
		if (s->handle) {
			OBSDataAutoRelease now = obs_script_save(s->handle);
			if (now)
				s->settings = OBSData(now.Get());
			obs_script_reload(s->handle);
		} else if (usable(s->path) && load_library()) {
			s->handle = obs_script_create(s->path.c_str(), s->settings);
		}
		save();
		result = list();
		return true;
	}
	if (!s->handle || !obs_script_loaded(s->handle)) {
		err = {"rejected", "script_not_loaded|"};
		return false;
	}
	Props props(obs_script_get_properties(s->handle), obs_properties_destroy);
	OBSDataAutoRelease settings = obs_script_get_settings(s->handle);
	if (c == "script.setProperties") {
		OBSDataAutoRelease changes, accepted = obs_data_create();
		if (!protocol::get_object(p, "settings", changes, err))
			return false;
		std::string code, message;
		if (!props || !source_properties::check_properties(props.get(), changes, accepted, code, message, true)) {
			err = {code.empty() ? "rejected" : code, message};
			return false;
		}
		obs_data_apply(settings, accepted);
		obs_script_update(s->handle, settings);
		save();
	} else if (c == "script.pressButton") {
		std::string name;
		if (!protocol::get_string(p, "name", name, err, 128))
			return false;
		obs_property_t *button = props ? obs_properties_get(props.get(), name.c_str()) : nullptr;
		if (!button || obs_property_get_type(button) != OBS_PROPERTY_BUTTON ||
		    obs_property_button_type(button) != OBS_BUTTON_DEFAULT) {
			err = {"rejected", "not_found|button"};
			return false;
		}
		obs_property_button_clicked(button, s->handle); // the script's own function, as in OBS
		props = Props(obs_script_get_properties(s->handle), obs_properties_destroy);
	} else if (c != "script.getProperties") {
		err = {"unknown_command", "not handled by the script host: " + c};
		return false;
	}
	result = obs_data_create();
	OBSDataArrayAutoRelease described = props ? source_properties::describe_properties(props.get(), settings) : obs_data_array_create();
	allow_buttons(described);
	obs_data_set_array(result, "properties", described);
	return true;
}
