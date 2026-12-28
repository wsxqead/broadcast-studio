#include "scene_switcher.hpp"

#include "host_log.hpp"

#include <util/platform.h>

#include <windows.h>

#include <algorithm>

namespace {

constexpr size_t kMaxRules = 50;
constexpr size_t kMaxText = 256;
constexpr int kMinInterval = 100, kMaxInterval = 10000;

std::wstring wide(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring out(static_cast<size_t>(std::max(n, 0)), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), n);
	return out;
}

std::string utf8(const std::filesystem::path &p)
{
	const auto s = p.u8string();
	return std::string(s.begin(), s.end());
}

std::wstring foreground_title()
{
	wchar_t title[512] = L"";
	const HWND w = GetForegroundWindow();
	const int n = w ? GetWindowTextW(w, title, 512) : 0;
	return std::wstring(title, static_cast<size_t>(std::max(n, 0)));
}

} // namespace

SceneSwitcher::SceneSwitcher(std::filesystem::path settings_file, CallFn call)
	: file_(std::move(settings_file)), call_(std::move(call))
{
	OBSDataAutoRelease d = obs_data_create_from_json_file(utf8(file_).c_str());
	std::string error;
	if (d && !parse(d, error))
		host_log::error("switcher: stored settings ignored (%s)", error.c_str());
}

bool SceneSwitcher::parse(obs_data_t *d, std::string &error)
{
	std::vector<Rule> rules;
	OBSDataArrayAutoRelease arr = obs_data_get_array(d, "rules");
	const size_t n = arr ? obs_data_array_count(arr) : 0;
	if (n > kMaxRules) {
		error = "limit|" + std::to_string(kMaxRules);
		return false;
	}
	for (size_t i = 0; i < n; ++i) {
		OBSDataAutoRelease r = obs_data_array_item(arr, i);
		Rule rule;
		rule.window = obs_data_get_string(r, "window");
		rule.scene = obs_data_get_string(r, "scene");
		if (rule.window.empty() || rule.scene.empty() || rule.window.size() > kMaxText || rule.scene.size() > kMaxText) {
			error = "invalid|rule";
			return false;
		}
		try {
			rule.pattern.emplace(wide(rule.window));
		} catch (const std::regex_error &) {
			rule.pattern.reset();
		}
		rules.push_back(std::move(rule));
	}
	const long long interval = obs_data_has_user_value(d, "intervalMs") ? obs_data_get_int(d, "intervalMs") : 500;
	const std::string otherwise = obs_data_get_string(d, "otherwise");
	if (interval < kMinInterval || interval > kMaxInterval || otherwise.size() > kMaxText) {
		error = "invalid|interval";
		return false;
	}
	rules_ = std::move(rules);
	interval_ms_ = static_cast<int>(interval);
	otherwise_ = otherwise;
	enabled_ = obs_data_get_bool(d, "enabled");
	applied_.clear();
	return true;
}

obs_data_t *SceneSwitcher::json() const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_bool(d, "enabled", enabled_);
	obs_data_set_int(d, "intervalMs", interval_ms_);
	obs_data_set_string(d, "otherwise", otherwise_.c_str());
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const Rule &r : rules_) {
		OBSDataAutoRelease o = obs_data_create();
		obs_data_set_string(o, "window", r.window.c_str());
		obs_data_set_string(o, "scene", r.scene.c_str());
		obs_data_array_push_back(arr, o);
	}
	obs_data_set_array(d, "rules", arr);
	return d;
}

bool SceneSwitcher::save() const
{
	OBSDataAutoRelease d = json();
	return obs_data_save_json_safe(d, utf8(file_).c_str(), "tmp", "bak");
}

std::string SceneSwitcher::wanted(const std::wstring &title) const
{
	if (title.empty())
		return "";
	for (const Rule &r : rules_) // exact titles first, as OBS does
		if (wide(r.window) == title)
			return r.scene;
	for (const Rule &r : rules_)
		try {
			if (r.pattern && std::regex_match(title, *r.pattern))
				return r.scene;
		} catch (const std::regex_error &) { // an expression too costly for this title
		}
	return otherwise_;
}

void SceneSwitcher::select(const std::string &scene_name)
{
	OBSDataAutoRelease none = obs_data_create(), list, out;
	protocol::Error err;
	if (!call_("scene.list", none, list, err))
		return;
	OBSDataArrayAutoRelease arr = obs_data_get_array(list, "scenes");
	std::string id;
	for (size_t i = 0; arr && i < obs_data_array_count(arr) && id.empty(); ++i) {
		OBSDataAutoRelease s = obs_data_array_item(arr, i);
		if (scene_name == obs_data_get_string(s, "name"))
			id = obs_data_get_string(s, "id");
	}
	OBSDataAutoRelease studio = obs_data_get_obj(list, "studio");
	const bool studio_on = studio && obs_data_get_bool(studio, "enabled");
	if (id.empty() || id == obs_data_get_string(list, "currentSceneId"))
		return;
	OBSDataAutoRelease p = obs_data_create();
	obs_data_set_string(p, "sceneId", id.c_str());
	// In studio mode the Program changes, so the scene goes through Preview.
	if (!call_(studio_on ? "studio.setPreview" : "scene.select", p, out, err))
		return;
	if (studio_on)
		call_("studio.transition", none, out, err);
}

void SceneSwitcher::tick()
{
	if (!active())
		return;
	const uint64_t now = os_gettime_ns() / 1000000ULL;
	if (now - last_ < static_cast<uint64_t>(interval_ms_))
		return;
	last_ = now;
	const std::string scene = wanted(foreground_title());
	if (scene.empty() || scene == applied_)
		return;
	applied_ = scene;
	select(scene);
}

bool SceneSwitcher::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd == "switcher.set") {
		OBSDataAutoRelease before = json();
		std::string error;
		if (!parse(req.params, error)) {
			err = {"invalid_params", error};
			return false;
		}
		if (!save()) {
			parse(before, error);
			err = {"internal", "save_failed|scene-switcher.json"};
			return false;
		}
		last_ = 0;
	} else if (req.cmd != "switcher.get") {
		err = {"unknown_command", "not handled by the scene switcher: " + req.cmd};
		return false;
	}
	result = json();
	return true;
}

int SceneSwitcher::self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s switcher: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	SceneSwitcher s(std::filesystem::path(), {});
	std::string error;
	OBSDataAutoRelease d = obs_data_create_from_json(
		R"({"enabled":true,"otherwise":"C","rules":[{"window":".*Editor","scene":"A"},{"window":"Game (x64","scene":"B"}]})");
	check(s.parse(d, error) && s.active(), "rules accepted, an invalid expression included");
	check(s.wanted(L"My Editor") == "A", "expression match");
	check(s.wanted(L"Game (x64") == "B", "exact match of a title that is no valid expression");
	check(s.wanted(L"Other") == "C" && s.wanted(L"").empty(), "no match goes to the fallback, no title stays");
	OBSDataAutoRelease bad = obs_data_create_from_json(R"({"intervalMs":10,"rules":[]})");
	check(!s.parse(bad, error) && s.wanted(L"My Editor") == "A", "a refused list leaves the old one");
	return failures;
}
