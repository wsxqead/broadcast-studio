#pragma once
// Phase 13 (D-94): resolution / frame-rate rules shared by the settings
// validation (config_service) and the read-only `video.check` command.
// Pure functions: no libobs state, so they are covered by --selftest.
#include <obs.hpp>
#include <string>

namespace video_rules {

constexpr long long kCanvasMinDim = 240;   // canvas (scene layout) side, px
constexpr long long kOutputMinDim = 144;   // output / encoded side, px
constexpr long long kMaxDim = 4096;        // NVENC H.264 limit class; the cap of every encoded (per channel) size
constexpr long long kMaxPixels = 4096LL * 2160LL; // 8,847,360 px: 4K UHD (3840x2160) and 2160x3840 portrait fit
// The profile's canvas and output are composed on the GPU and only encoded after a channel scales them: up to 8K.
constexpr long long kProfileMaxDim = 8192;
constexpr long long kProfileMaxPixels = 8192LL * 4320LL;

// "" if fine, else a reason code: size_odd | size_range | size_pixels.
// `canvas`: the smallest side of a canvas is larger. `profile`: the 8K limits.
std::string size_problem(long long w, long long h, bool canvas, bool profile = false);

// Profile color settings (ADV-03), by the names the profile stores.
bool color_format_known(const std::string &v); // NV12 I420 I444 P010 I010 P216 P416 BGRA
bool color_space_known(const std::string &v);  // sRGB 709 601 2100PQ 2100HLG
bool high_depth(const std::string &format);    // more than 8 bits
bool hdr(const std::string &space);
// An 8-bit picture cannot carry HDR; true = the pair cannot be used.
bool color_conflict(const std::string &format, const std::string &space);
// Needs a 10-bit capable encoder (HEVC or AV1): H.264 cannot take these pictures.
bool needs_high_depth_encoder(const std::string &format, const std::string &space);
// Effective frame rate limits of a profile: 1..240, denominator 1..1001.
bool fps_valid(long long num, long long den);

// "landscape" | "portrait" | "square" (|w-h| within 1 %).
const char *orientation(long long w, long long h);

// Reduced ratio text, e.g. "16:9", "9:16", "21:9" (known ratios by tolerance), else "w:h" reduced.
std::string ratio_text(long long w, long long h);

// Findings [{level, code, a?, b?}] for a canvas/output pair.
// out_w/out_h = 0 means "same as the canvas". encoder: nvenc | x264 | hevc | av1 | "".
obs_data_array_t *check(long long base_w, long long base_h, long long out_w, long long out_h, long long fps,
			const std::string &encoder); // caller releases

int self_test();

} // namespace video_rules
