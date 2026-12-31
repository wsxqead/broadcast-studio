#include "source_filters.hpp"

#include "host_log.hpp"

#include <algorithm>
#include <list>
#include <cwchar>
#include <cwctype>
#include <filesystem>
#include <utility>

namespace source_filters {
namespace {

// Allow-list (versioned libobs ids, checked in the OBS 33.0.3 sources
// plugins/obs-filters). Video: opacity is part of color correction
// ("opacity"), crop and padding is crop_filter, image mask/blend is
// mask_filter_v2, LUT is clut_filter, render delay gpu_delay, lip-sync delay
// async_delay_filter (async sources only). VST 2.x (obs-vst) runs DLLs inside this process: only those in
// the standard VST folders (the plugin's own list) can be chosen. The NVIDIA video effects are registered by
// nv-filters only when NVIDIA's Video Effects SDK is installed; without it they are not listed at all.
struct Entry {
	const char *id;
	Kind kind;
};
constexpr Entry kTypes[] = {
	{"gain_filter", Kind::Audio},       {"noise_suppress_filter_v2", Kind::Audio}, {"noise_gate_filter", Kind::Audio},
	{"compressor_filter", Kind::Audio}, {"limiter_filter", Kind::Audio},           {"expander_filter", Kind::Audio},
	{"chroma_key_filter_v2", Kind::Video}, {"color_key_filter_v2", Kind::Video},  {"color_filter_v2", Kind::Video},
	{"mask_filter_v2", Kind::Video},    {"crop_filter", Kind::Video},              {"scale_filter", Kind::Video},
	{"sharpness_filter_v2", Kind::Video},
	// WP2: the rest of obs-filters.
	{"luma_key_filter_v2", Kind::Video}, {"clut_filter", Kind::Video},             {"scroll_filter", Kind::Video},
	{"gpu_delay", Kind::Video},          {"async_delay_filter", Kind::Video},      {"hdr_tonemap_filter", Kind::Video},
	{"sdr_on_hdr_filter", Kind::Video},
	{"basic_eq_filter", Kind::Audio},    {"upward_compressor_filter", Kind::Audio}, {"invert_polarity_filter", Kind::Audio},
	{"vst_filter", Kind::Audio},
	{"nv_greenscreen_filter", Kind::Video}, {"nv_blur_filter", Kind::Video}, {"nv_background_blur_filter", Kind::Video},
};

// Types of approved plugins (a list: entries stay where they are while names point into them).
std::list<std::pair<std::string, Entry>> &plugin_entries()
{
	static std::list<std::pair<std::string, Entry>> list;
	return list;
}

const Entry *entry(const std::string &id)
{
	for (const auto &e : kTypes)
		if (id == e.id)
			return &e;
	for (const auto &e : plugin_entries())
		if (id == e.first)
			return &e.second;
	return nullptr;
}

std::string fail(const char *reason, const std::string &detail = "")
{
	return std::string(reason) + "|" + detail;
}

bool valid_filter_name(const std::string &n)
{
	if (n.empty() || n.size() > 128)
		return false;
	for (unsigned char c : n)
		if (c < 0x20 || c == 0x7F)
			return false;
	return true;
}

} // namespace

const char *kind_name(Kind k)
{
	return k == Kind::Video ? "video" : "audio";
}

void allow_plugin_type(const std::string &id, bool video)
{
	if (entry(id))
		return;
	auto &added = plugin_entries().emplace_back(id, Entry{nullptr, video ? Kind::Video : Kind::Audio});
	added.second.id = added.first.c_str();
}

std::vector<FilterType> filter_types()
{
	std::vector<FilterType> out;
	std::vector<Entry> all(std::begin(kTypes), std::end(kTypes));
	for (const auto &e : plugin_entries())
		all.push_back(e.second);
	for (const auto &e : all) {
		FilterType t;
		t.id = e.id;
		t.kind = e.kind;
		const char *name = obs_source_get_display_name(e.id);
		t.available = name != nullptr;
		if (!t.available && std::string(t.id).rfind("nv_", 0) == 0)
			continue; // needs an SDK this PC does not have
		t.name = name ? name : e.id;
		out.push_back(std::move(t));
	}
	return out;
}

bool filter_type_allowed(const std::string &id)
{
	return entry(id) != nullptr;
}

bool applies(obs_source_t *source, const std::string &type)
{
	const Entry *e = entry(type);
	if (!e || !source || !obs_source_get_display_name(type.c_str()))
		return false;
	const uint32_t flags = obs_source_get_output_flags(source);
	// An async video filter only sees the frames of an async source (media, camera). Video only: libobs
	// marks audio filters as async too.
	if (e->kind == Kind::Video && (obs_get_source_output_flags(type.c_str()) & OBS_SOURCE_ASYNC) && !(flags & OBS_SOURCE_ASYNC))
		return false;
	return e->kind == Kind::Video ? (flags & OBS_SOURCE_VIDEO) != 0 : (flags & OBS_SOURCE_AUDIO) != 0;
}

std::vector<FilterInfo> filters(obs_source_t *source)
{
	std::vector<FilterInfo> out;
	// obs_source_enum_filters runs from the filter nearest to the source
	// (applied first) to the last one: the order a user reads top to bottom.
	obs_source_enum_filters(
		source,
		[](obs_source_t *, obs_source_t *filter, void *param) {
			FilterInfo f;
			f.name = obs_source_get_name(filter);
			f.type = obs_source_get_id(filter);
			const char *dn = obs_source_get_display_name(f.type.c_str());
			f.type_name = dn ? dn : f.type;
			f.enabled = obs_source_enabled(filter);
			static_cast<std::vector<FilterInfo> *>(param)->push_back(std::move(f));
		},
		&out);
	return out;
}

// The folders obs-vst lists (obs-vst.cpp fill_out_plugins), which only an administrator can write to.
bool vst_path_allowed(const std::string &path)
{
	namespace fs = std::filesystem;
	const auto folded = [](const fs::path &p) {
		std::wstring s = p.lexically_normal().make_preferred().wstring();
		std::transform(s.begin(), s.end(), s.begin(), [](wchar_t c) { return static_cast<wchar_t>(std::towlower(c)); });
		return s;
	};
	const std::wstring file = folded(fs::u8path(path));
	static const std::pair<const wchar_t *, const wchar_t *> kFolders[] = {
		{L"ProgramFiles", L"Steinberg\\VstPlugins"},       {L"ProgramFiles", L"VSTPlugins"},
		{L"CommonProgramFiles", L"Steinberg\\Shared Components"}, {L"CommonProgramFiles", L"VST2"},
		{L"CommonProgramFiles", L"Steinberg\\VST2"},        {L"CommonProgramFiles", L"VSTPlugins"},
	};
	for (const auto &[variable, sub] : kFolders) {
		const wchar_t *root = _wgetenv(variable);
		if (!root || !*root)
			continue;
		const std::wstring folder = folded(fs::path(root) / sub) + L'\\';
		if (file.size() > folder.size() && file.compare(0, folder.size(), folder) == 0)
			return true;
	}
	return false;
}

obs_source_t *find_filter(obs_source_t *source, const std::string &name)
{
	obs_source_t *f = obs_source_get_filter_by_name(source, name.c_str()); // adds a reference
	obs_source_release(f); // the source keeps the filter alive (main thread is the only remover)
	return f;
}

bool add_filter(obs_source_t *source, const std::string &type, const std::string &name, std::string &error)
{
	if (!filter_type_allowed(type) || !obs_source_get_display_name(type.c_str())) {
		error = fail("unsupported_type", type);
		return false;
	}
	if (!applies(source, type)) {
		error = fail("not_applicable", type); // a video filter on an audio-only source, or the other way
		return false;
	}
	if (!valid_filter_name(name)) {
		error = fail("invalid", "name");
		return false;
	}
	if (find_filter(source, name)) {
		error = fail("name_taken", name);
		return false;
	}
	if (obs_source_filter_count(source) >= kMaxFilters) {
		error = fail("limit", std::to_string(kMaxFilters));
		return false;
	}
	OBSSourceAutoRelease f = obs_source_create(type.c_str(), name.c_str(), nullptr, nullptr);
	if (!f) {
		error = fail("create_failed", type);
		return false;
	}
	obs_source_filter_add(source, f); // added after the existing ones (applied last)
	host_log::info("filters: '%s' (%s) added to '%s'", name.c_str(), type.c_str(), obs_source_get_name(source));
	return true;
}

bool remove_filter(obs_source_t *source, const std::string &name, std::string &error)
{
	obs_source_t *f = find_filter(source, name);
	if (!f) {
		error = fail("not_found", "filter");
		return false;
	}
	obs_source_filter_remove(source, f);
	host_log::info("filters: '%s' removed from '%s'", name.c_str(), obs_source_get_name(source));
	return true;
}

bool set_filter_enabled(obs_source_t *source, const std::string &name, bool enabled, std::string &error)
{
	obs_source_t *f = find_filter(source, name);
	if (!f) {
		error = fail("not_found", "filter");
		return false;
	}
	obs_source_set_enabled(f, enabled);
	return true;
}

bool move_filter(obs_source_t *source, const std::string &name, size_t index, std::string &error)
{
	obs_source_t *f = find_filter(source, name);
	if (!f) {
		error = fail("not_found", "filter");
		return false;
	}
	const size_t n = obs_source_filter_count(source);
	if (index >= n) {
		error = fail("invalid", "index");
		return false;
	}
	// UI index 0 = applied first = the last element of libobs' array.
	obs_source_filter_set_index(source, f, n - 1 - index);
	return true;
}

bool rename_filter(obs_source_t *source, const std::string &name, const std::string &new_name, std::string &error)
{
	obs_source_t *f = find_filter(source, name);
	if (!f) {
		error = fail("not_found", "filter");
		return false;
	}
	if (!valid_filter_name(new_name)) {
		error = fail("invalid", "name");
		return false;
	}
	if (new_name != name && find_filter(source, new_name)) {
		error = fail("name_taken", new_name);
		return false;
	}
	obs_source_set_name(f, new_name.c_str());
	return true;
}

obs_data_array_t *save_filters(obs_source_t *source)
{
	obs_data_array_t *arr = obs_data_array_create();
	for (const auto &info : filters(source)) {
		if (!filter_type_allowed(info.type))
			continue;
		obs_source_t *f = find_filter(source, info.name);
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "type", info.type.c_str());
		obs_data_set_string(d, "name", info.name.c_str());
		obs_data_set_bool(d, "enabled", info.enabled);
		obs_source_save(f); // some filters (VST) write their state into the settings only when asked
		OBSDataAutoRelease settings = obs_source_get_settings(f);
		obs_data_set_obj(d, "settings", settings);
		obs_data_array_push_back(arr, d);
	}
	return arr;
}

void load_filters(obs_source_t *source, obs_data_array_t *arr)
{
	for (size_t i = 0; arr && i < obs_data_array_count(arr) && obs_source_filter_count(source) < kMaxFilters; ++i) {
		OBSDataAutoRelease d = obs_data_array_item(arr, i);
		const std::string type = obs_data_get_string(d, "type");
		const std::string name = obs_data_get_string(d, "name");
		if (!applies(source, type) || !valid_filter_name(name) || find_filter(source, name)) {
			host_log::info("filters: stored filter '%s' (%s) skipped", name.c_str(), type.c_str());
			continue;
		}
		OBSDataAutoRelease settings = obs_data_get_obj(d, "settings");
		OBSDataAutoRelease copy = obs_data_create_from_json(settings ? obs_data_get_json(settings) : "{}");
		// A stored or restored file must not get a DLL of its own choosing loaded into the program.
		if (const std::string dll = obs_data_get_string(copy, "plugin_path");
		    type == "vst_filter" && !dll.empty() && !vst_path_allowed(dll)) {
			obs_data_erase(copy, "plugin_path");
			host_log::info("filters: '%s': plugin outside the VST folders not loaded", name.c_str());
		}
		OBSSourceAutoRelease f = obs_source_create(type.c_str(), name.c_str(), copy, nullptr);
		if (!f)
			continue;
		obs_source_set_enabled(f, !obs_data_has_user_value(d, "enabled") || obs_data_get_bool(d, "enabled"));
		obs_source_filter_add(source, f);
	}
}

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s source_filters: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	check(filter_type_allowed("gain_filter") && filter_type_allowed("color_filter_v2") && !filter_type_allowed("nvidia_audiofx_filter") &&
		      !filter_type_allowed("color_filter"), // the obsolete v1 id is not offered
	      "allow-list (versioned ids only)");
	const wchar_t *common = _wgetenv(L"CommonProgramFiles");
	const std::string root = common ? std::filesystem::path(common).string() : "";
	check(vst_path_allowed(root + "\\VST2\\a.dll") && vst_path_allowed(root + "/vstplugins/sub/a.dll") &&
		      !vst_path_allowed(root + "\\VST2\\..\\..\\a.dll") && !vst_path_allowed("C:\\elsewhere\\a.dll") &&
		      !vst_path_allowed(root + "\\VST2x\\a.dll") && !vst_path_allowed(""),
	      "VST plugins only from the standard folders");
	// (libobs is not started in --selftest: only the table, no display names.)
	size_t audio = 0, video = 0;
	for (const auto &e : kTypes)
		(e.kind == Kind::Video ? video : audio) += 1;
	check(audio == 10 && video == 17, "10 audio and 17 video filter types (3 of them need NVIDIA's SDK)");
	return failures;
}

} // namespace source_filters
