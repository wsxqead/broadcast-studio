#pragma once

// Filters of a source (Phase 5.4 audio, Phase 5.5 video). Main thread only.
//
// An allow-list of libobs filters (versioned ids, OBS 33.0.3 obs-filters),
// attached to a source and identified by their name (libobs keeps filter
// names unique per source). A filter type is offered only when a loaded
// module registered it, and only for sources it applies to: video filters on
// sources with video, audio filters on sources with audio.

#include <obs.hpp>

#include <string>
#include <vector>

namespace source_filters {

enum class Kind { Audio, Video };

struct FilterType {
	std::string id;   // libobs (versioned) id
	std::string name; // plugin display name (libobs locale)
	Kind kind = Kind::Audio;
	bool available = false; // registered by a loaded module
};
struct FilterInfo {
	std::string name;
	std::string type;
	std::string type_name;
	bool enabled = true;
};
constexpr size_t kMaxFilters = 16;

const char *kind_name(Kind k); // "audio" | "video"
// A filter type registered by a plugin the user approved.
void allow_plugin_type(const std::string &id, bool video);
std::vector<FilterType> filter_types(); // the whole allow-list
bool filter_type_allowed(const std::string &id);
bool vst_path_allowed(const std::string &path); // a file inside one of the standard VST folders
// The type is allowed, registered and applies to this source (video/audio flags).
bool applies(obs_source_t *source, const std::string &type);
std::vector<FilterInfo> filters(obs_source_t *source); // top (first applied) first
obs_source_t *find_filter(obs_source_t *source, const std::string &name); // borrowed (nullptr if none)
// Errors: "reason|detail" (reason keys the UI translates).
bool add_filter(obs_source_t *source, const std::string &type, const std::string &name, std::string &error);
bool remove_filter(obs_source_t *source, const std::string &name, std::string &error);
bool set_filter_enabled(obs_source_t *source, const std::string &name, bool enabled, std::string &error);
bool move_filter(obs_source_t *source, const std::string &name, size_t index, std::string &error);
bool rename_filter(obs_source_t *source, const std::string &name, const std::string &new_name, std::string &error);
// Document form: [{type, name, enabled, settings}] (allow-listed types only).
obs_data_array_t *save_filters(obs_source_t *source); // caller releases
void load_filters(obs_source_t *source, obs_data_array_t *filters);

int self_test(); // allow-list and kinds

} // namespace source_filters
