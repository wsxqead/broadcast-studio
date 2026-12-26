#pragma once
// Phase 6 (D-69): Platform Adapter catalog + stream preset checks.
// Platform-specific knowledge lives only here (CLAUDE.md §6); the engine and
// the output code only ever see "server + key". Every entry says what was
// verified against an official source and what was not.
#include <obs.hpp>
#include <string>

namespace platform_adapters {

// True for adapter ids in the catalog ("custom-rtmp", "youtube", ...).
bool known(const std::string &adapter);

// Catalog for the UI: [{id, name, verified, source, checked, note}].
obs_data_array_t *catalog(); // caller releases

// Server address rules shared by sanitize() and check(): rtmp(s)://host[:port]/path,
// no spaces, no user:password@ and no query string (those could carry a key into
// the settings file, an export or a log). Returns "" if fine, else the reason code.
// H.264 goes everywhere; HEVC and AV1 only to a custom server or YouTube (Enhanced RTMP).
bool codec_allowed(obs_data_t *preset, const std::string &video_kind);
// "rtmp" (also RTMPS), "srt" or "whip", by the address.
bool protocol_allowed(const std::string &protocol, const std::string &adapter);
std::string protocol_of(const std::string &server);
std::string server_problem(const std::string &server);

// Findings for a (draft) stream preset: [{level: error|warn|info, code, a, b}].
// `others_with_same_encoder`: other enabled destinations of the active profile
// whose video encoder settings are identical (they would share one encoder).
// `canvas_fps`: the canvas frame rate (0 = unknown).
obs_data_array_t *check(obs_data_t *preset, bool has_key, int others_with_same_encoder, int canvas_fps); // caller releases

} // namespace platform_adapters
