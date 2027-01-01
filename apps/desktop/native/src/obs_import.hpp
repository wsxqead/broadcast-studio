#pragma once

// OBS Studio settings import (Phase 6.2, docs/34, D-74). Main thread.
//
// Reads an OBS configuration folder READ-ONLY and converts what this program
// supports into its own documents (scene collection, recording/stream/audio
// presets, profile video settings). Nothing here writes to disk: the result is a
// set of in-memory documents plus a report; ConfigService saves them as NEW
// items (it never overwrites existing settings).
//
// Safety rules (checked by --selftest and the import scenario):
//  - stream keys, tokens, passwords are never read into a document: service.json
//    contributes only the server address of an rtmp_custom/rtmp_common service;
//    any settings key that looks like a secret is removed from source settings;
//  - plugins, scripts and executables are never loaded or run; sources and
//    filters are copied only when this program has the same type (allow-list);
//  - URLs are restricted (browser: http/https, media input: network schemes),
//    user:password@ parts are removed; nothing is opened during the import;
//  - the OBS files are opened for reading only; a damaged file fails alone.

#include <obs.hpp>

#include <filesystem>
#include <functional>
#include <map>
#include <string>
#include <vector>

namespace obs_import {

// Row of the conversion report. area: profile, video, encoder, audio, recording,
// service, transition, scene, source, filter, media, device, plugin.
// status: ok, partial (converted with a change), unsupported (left out), manual
// (the user must set it up). note: stable key + optional detail ("key|detail").
struct Entry {
	std::string area, status, item, note;
};

struct Report {
	std::vector<Entry> entries;
	int ok = 0, partial = 0, unsupported = 0, manual = 0;
	bool truncated = false;
	void add(const std::string &area, const std::string &status, const std::string &item, const std::string &note = "");
};

// What this runtime offers (from the engine) so the converter never emits a
// document the engine or the settings validator would refuse.
struct Capabilities {
	// OBS source id ("color_source_v3", "text_gdiplus_v3") -> this program's input type id, "" = none/unavailable.
	std::function<std::string(const std::string &)> source_type;
	std::function<bool(const std::string &)> filter_allowed;     // filter id (exact, e.g. "gain_filter")
	std::function<bool(const std::string &)> encoder_available;  // "nvenc", "x264", "hevc", "av1"
	std::function<bool(bool input, const std::string &)> device_exists; // WASAPI endpoint id; may be empty (unknown)
	std::function<bool(const std::string &)> file_exists;        // may be empty (unknown)
	std::string id_tag; // put into the new ids, so a binding to them never hits an item of another collection
};

// A shortcut of the OBS files in this program's terms; added only when the user asks for it.
struct Hotkey {
	std::string action, arg, code;
	bool ctrl = false, alt = false, shift = false;
};

struct Candidate {
	std::string name;           // display name (profile name from basic.ini, collection name from the file)
	std::filesystem::path path; // profile folder / collection file
};

struct Scan {
	std::filesystem::path root; // folder that holds basic\profiles and basic\scenes ("" = not an OBS folder)
	std::vector<Candidate> profiles, collections;
	std::string error; // "reason|detail" when nothing usable was found
};

// Where OBS keeps its configuration by default (%APPDATA%\obs-studio); `override_dir` (tests) replaces it.
std::filesystem::path default_root(const std::filesystem::path &override_dir);
// `where` may be the OBS folder, its `basic` folder, one profile folder or one scene collection file.
// Only lists directory entries and reads each profile's basic.ini name / collection name (read only).
Scan scan(const std::filesystem::path &where);

struct GlobalAudio {
	struct Channel {
		std::string slot; // "desktop", "desktop2", "mic" ... "mic4"
		std::string device;
		double db = 0;
		bool muted = false;
		OBSData holder; // {filters:[...]} of that device
	};
	std::vector<Channel> channels;
	const Channel *find(const std::string &slot) const
	{
		for (const auto &c : channels)
			if (c.slot == slot)
				return &c;
		return nullptr;
	}
};

struct Result {
	// Documents in this program's formats; ids inside are bundle-local ("stream-1").
	OBSDataAutoRelease collection;   // sceneCollection (null when not selected/failed)
	OBSDataAutoRelease stream;       // streamPreset
	OBSDataAutoRelease recording;    // recordingPreset
	OBSDataAutoRelease audio;        // audioPreset
	OBSDataAutoRelease video;        // profile.video {baseWidth, baseHeight, fps}
	std::string profile_name;
	std::string collection_name;
	bool has_profile = false;
	Report report;
	std::vector<Hotkey> hotkeys;
	int scenes = 0, sources = 0;
	std::string profile_error, collection_error; // "reason|detail" when that selected part could not be converted
};

// Convert one OBS scene collection document (already parsed JSON).
bool convert_collection(obs_data_t *obs, const Capabilities &caps, Result &out, GlobalAudio &global);
// Convert one profile: `ini` = parsed basic.ini, the JSONs may be null. `service` is used for the server address only.
using Ini = std::map<std::string, std::map<std::string, std::string>>;
Ini parse_ini(const std::string &text);
bool convert_profile(const Ini &ini, const std::string &fallback_name, obs_data_t *stream_encoder, obs_data_t *record_encoder,
		     obs_data_t *service, const Capabilities &caps, const GlobalAudio &global, bool has_collection, Result &out);

// Files -> Result (reads the selected profile folder / collection file; every file read is read-only and size limited).
Result load(const Candidate *profile, const Candidate *collection, const Capabilities &caps);

// Custom browser docks OBS remembers (user.ini / global.ini): title and address, at most 8.
std::vector<std::pair<std::string, std::string>> browser_docks(const std::filesystem::path &root);

int self_test();

} // namespace obs_import
