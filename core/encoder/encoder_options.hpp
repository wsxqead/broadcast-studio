#pragma once

// Encoder settings beyond bitrate and keyframe interval (WP2), taken from the properties each
// libobs encoder reports. Nothing is listed here by hand: what a plugin and the GPU offer is shown.

#include <obs.hpp>

#include <string>

namespace encoder_options {

// Kinds: nvenc | hevc | av1 | x264 | qsv | qsv_hevc | qsv_av1 | amf | amf_hevc | amf_av1
bool known(const std::string &kind);
const char *encoder_id(const std::string &kind); // unknown = NVENC H.264
bool registered(const std::string &kind);        // this runtime and GPU have it
bool is_nvenc(const std::string &kind);
bool is_h264(const std::string &kind);
bool is_av1(const std::string &kind);

// Our rate control name ("cbr", "vbr", "cqp", "cqvbr", "lossless", "abr") as the plugin spells it.
const char *rate_control_value(const std::string &kind, const std::string &rate_control);
bool rate_control_offered(const std::string &kind, const std::string &rate_control);

// Sets rate control, quality level and bitrates on the encoder settings.
void apply_rate(obs_data_t *settings, const std::string &kind, const std::string &rate_control, int cq_level,
		int bitrate_kbps);

// {properties:[...], rateControls:[...]} with the chosen values filled in. Caller releases.
obs_data_t *describe(const std::string &kind, const std::string &rate_control, obs_data_t *chosen);
// Accepts only keys the encoder offers, with values it offers. Result in `out`.
bool check(const std::string &kind, obs_data_t *chosen, obs_data_t *out, std::string &code, std::string &message);
// Drops the keys that the preset fields own (needs no encoder, so it also works before OBS starts).
void strip_reserved(obs_data_t *settings);
// Same settings, same string (part of the encoder key). Empty for no settings.
std::string canonical(obs_data_t *chosen);

} // namespace encoder_options
