#pragma once
// Phase 13 (D-94): resolution / frame-rate rules shared by the settings
// validation (config_service) and the read-only `video.check` command.
// Pure functions: no libobs state, so they are covered by --selftest.
#include <obs.hpp>
#include <string>

namespace video_rules {

constexpr long long kCanvasMinDim = 240;   // canvas (scene layout) side, px
constexpr long long kOutputMinDim = 144;   // output / encoded side, px
constexpr long long kMaxDim = 4096;        // NVENC H.264 limit class; also our cap for every encoder
constexpr long long kMaxPixels = 4096LL * 2160LL; // 8,847,360 px: 4K UHD (3840x2160) and 2160x3840 portrait fit

// "" if fine, else a reason code: size_odd | size_range | size_pixels.
std::string size_problem(long long w, long long h, bool canvas);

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
