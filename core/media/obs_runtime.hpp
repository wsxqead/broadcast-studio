#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

struct VideoSettings {
	uint32_t base_width = 1920;
	uint32_t base_height = 1080;
	uint32_t output_width = 1920;
	uint32_t output_height = 1080;
	uint32_t fps = 30; // numerator; the rate is fps / fps_den (29.97 = 30000 / 1001)
	uint32_t fps_den = 1;
	// Names as the profile stores them (video_rules.hpp lists them); defaults are OBS's.
	std::string color_format = "NV12";
	std::string color_space = "709";
	std::string color_range = "partial";
	std::string scale_filter = "bicubic"; // canvas -> output
	uint32_t sdr_white = 300;             // nits
	uint32_t hdr_peak = 1000;             // nits, HLG / PQ nominal peak
	uint32_t rounded_fps() const { return fps_den ? (fps + fps_den / 2) / fps_den : fps; }
	bool operator==(const VideoSettings &) const = default;
};

// Owns the libobs process-wide lifetime: obs_startup() ... obs_shutdown().
// libobs is a process singleton, so only one ObsRuntime may exist at a time.
// If start() fails part-way, the destructor still shuts down what was started.
class ObsRuntime {
public:
	ObsRuntime() = default;
	~ObsRuntime();
	ObsRuntime(const ObsRuntime &) = delete;
	ObsRuntime &operator=(const ObsRuntime &) = delete;

	// module_config_dir: where plugins may store their own config files.
	// graphics_module: normally "libobs-d3d11"; an invalid name is used to
	// test cleanup after a partial initialization failure.
	// allowed_modules: core modules to load (obs_add_safe_module allow-list).
	// OBS 33.0.3 compiles its core module list into obs.dll and some entries
	// (frontend-tools, obs-websocket, ...) require the OBS Qt frontend; an
	// allow-list keeps them from loading. An empty list loads every module.
	// locale: libobs/plugin text language (e.g. "ko-KR"), fixed until shutdown.
	// Applied when start() resets the audio engine; a change needs a restart.
	void set_audio_format(uint32_t sample_rate, int speakers, bool low_latency)
	{
		sample_rate_ = sample_rate, speakers_ = speakers, low_latency_ = low_latency;
	}
	bool start(const std::string &module_config_dir, const VideoSettings &video, const char *graphics_module,
		   const std::vector<std::string> &allowed_modules, const char *locale = "en-US",
		   const std::function<void()> &load_more = {}); // after the core modules, before post-load

	// Logs loaded modules and the registered source/encoder/output/service ids.
	void log_registry() const;
	bool has_source_type(const char *id) const;
	bool has_encoder_type(const char *id) const;
	bool has_output_type(const char *id) const;

	// Re-creates the video pipeline with new canvas settings (Phase 5.1: profile
	// change). libobs refuses (false) while any output is active; encoders made
	// for the old video must be released by the caller first.
	bool reset_video(const VideoSettings &video);

	// Explicit shutdown; returns libobs' remaining allocation count (bnum_allocs).
	long shutdown();

	bool core_modules_ok() const { return core_modules_ok_; }

private:
	bool started_ = false;
	std::string graphics_module_;
	bool core_modules_ok_ = false;
	uint32_t sample_rate_ = 48000;
	int speakers_ = 2; // speaker_layout (SPEAKERS_STEREO)
	bool low_latency_ = false;
};
