#pragma once

#include <cstdint>
#include <string>
#include <vector>

struct VideoSettings {
	uint32_t base_width = 1920;
	uint32_t base_height = 1080;
	uint32_t output_width = 1920;
	uint32_t output_height = 1080;
	uint32_t fps = 30;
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
	bool start(const std::string &module_config_dir, const VideoSettings &video, const char *graphics_module,
		   const std::vector<std::string> &allowed_modules);

	// Logs loaded modules and the registered source/encoder/output/service ids.
	void log_registry() const;
	bool has_source_type(const char *id) const;
	bool has_encoder_type(const char *id) const;
	bool has_output_type(const char *id) const;

	// Explicit shutdown; returns libobs' remaining allocation count (bnum_allocs).
	long shutdown();

	bool core_modules_ok() const { return core_modules_ok_; }

private:
	bool started_ = false;
	bool core_modules_ok_ = false;
};
