#include "source_filters.hpp"

#include "host_log.hpp"

#include <algorithm>

namespace source_filters {
namespace {

// Allow-list (versioned libobs ids, checked in the OBS 33.0.3 sources
// plugins/obs-filters). Video: opacity is part of color correction
// ("opacity"), crop and padding is crop_filter, image mask/blend is
// mask_filter_v2, LUT is clut_filter, render delay gpu_delay, lip-sync delay
// async_delay_filter (async sources only). Not offered: VST (loads outside
// DLLs) and the NVIDIA effects (need NVIDIA's SDKs).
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
	{"basic_eq_filter", Kind::Audio},    {"upward_compressor_filter", Kind::Audio}, {"invert_polarity_filter", Kind::Audio},
};

const Entry *entry(const std::string &id)
{
	for (const auto &e : kTypes)
		if (id == e.id)
			return &e;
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

std::vector<FilterType> filter_types()
{
	std::vector<FilterType> out;
	for (const auto &e : kTypes) {
		FilterType t;
		t.id = e.id;
		t.kind = e.kind;
		const char *name = obs_source_get_display_name(e.id);
		t.available = name != nullptr;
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
	check(filter_type_allowed("gain_filter") && filter_type_allowed("color_filter_v2") && !filter_type_allowed("vst_filter") &&
		      !filter_type_allowed("color_filter"), // the obsolete v1 id is not offered
	      "allow-list (versioned ids only)");
	// (libobs is not started in --selftest: only the table, no display names.)
	size_t audio = 0, video = 0;
	for (const auto &e : kTypes)
		(e.kind == Kind::Video ? video : audio) += 1;
	check(audio == 9 && video == 13, "9 audio and 13 video filter types");
	return failures;
}

} // namespace source_filters
