#include "obs_runtime.hpp"

#include "host_log.hpp"

#include <obs.h>
#include <util/base.h>
#include <util/bmem.h>

#include <cstring>

namespace {

using EnumFn = bool (*)(size_t, const char **);

std::vector<std::string> enum_ids(EnumFn fn)
{
	std::vector<std::string> ids;
	const char *id = nullptr;
	for (size_t i = 0; fn(i, &id); ++i)
		ids.emplace_back(id);
	return ids;
}

bool contains(EnumFn fn, const char *wanted)
{
	const char *id = nullptr;
	for (size_t i = 0; fn(i, &id); ++i) {
		if (std::strcmp(id, wanted) == 0)
			return true;
	}
	return false;
}

std::string join(const std::vector<std::string> &items)
{
	std::string out;
	for (const auto &item : items) {
		if (!out.empty())
			out += ',';
		out += item;
	}
	return out;
}

} // namespace

ObsRuntime::~ObsRuntime()
{
	shutdown();
}

bool ObsRuntime::start(const std::string &module_config_dir, const VideoSettings &video, const char *graphics_module,
		       const std::vector<std::string> &allowed_modules, const char *locale, const std::function<void()> &load_more)
{
	// The handler must be installed before obs_startup() so startup logs are captured.
	base_set_log_handler(host_log::libobs_handler, nullptr);

	if (!obs_startup(locale && *locale ? locale : "en-US", module_config_dir.c_str(), nullptr)) {
		host_log::error("obs_startup failed");
		return false;
	}
	started_ = true;
	host_log::info("obs_startup ok, libobs version %s", obs_get_version_string());

	graphics_module_ = graphics_module;
	if (!reset_video(video))
		return false;

	obs_audio_info2 oai = {};
	oai.samples_per_sec = sample_rate_;
	oai.speakers = static_cast<speaker_layout>(speakers_);
	if (low_latency_) { // as OBS' "low latency audio buffering"
		oai.fixed_buffering = true;
		oai.max_buffering_ms = 20;
	}
	if (!obs_reset_audio2(&oai)) {
		host_log::error("obs_reset_audio2 failed");
		return false;
	}
	host_log::info("obs_reset_audio2 ok: %u Hz, %d channel(s)%s", sample_rate_, static_cast<int>(get_audio_channels(oai.speakers)),
		       low_latency_ ? ", low latency" : "");

	// The safe-module list is libobs' allow-list (also used by OBS Safe Mode).
	// Modules not on it are skipped before their DLL is loaded; libobs only
	// reads their PE headers (get_plugin_info), so their dependencies are not needed.
	for (const auto &name : allowed_modules)
		obs_add_safe_module(name.c_str());
	host_log::info("module allow-list: %s", allowed_modules.empty() ? "(none, load all)" : join(allowed_modules).c_str());

	// OBS 33.0: obs_load_all_modules() is deprecated and a no-op.
	// Core (first-party) modules are loaded from ../../core/<name>/ relative
	// to the working directory, in the order compiled into libobs. Every
	// listed module file must exist, or loading stops at the missing one.
	core_modules_ok_ = obs_load_core_modules();
	host_log::info("obs_load_core_modules returned %s", core_modules_ok_ ? "true" : "false");
	if (load_more)
		load_more();
	obs_post_load_modules();
	return true;
}

void ObsRuntime::log_registry() const
{
	struct ModuleList {
		std::vector<std::string> names;
	} modules;
	obs_enum_modules(
		[](void *param, obs_module_t *module) {
			auto *list = static_cast<ModuleList *>(param);
			const char *file = obs_get_module_file_name(module);
			list->names.emplace_back(file ? file : "?");
		},
		&modules);

	const auto sources = enum_ids(obs_enum_source_types);
	const auto encoders = enum_ids(obs_enum_encoder_types);
	const auto outputs = enum_ids(obs_enum_output_types);
	const auto services = enum_ids(obs_enum_service_types);
	host_log::info("registry modules=%zu: %s", modules.names.size(), join(modules.names).c_str());
	host_log::info("registry source_types=%zu: %s", sources.size(), join(sources).c_str());
	host_log::info("registry encoder_types=%zu: %s", encoders.size(), join(encoders).c_str());
	host_log::info("registry output_types=%zu: %s", outputs.size(), join(outputs).c_str());
	host_log::info("registry service_types=%zu: %s", services.size(), join(services).c_str());
}

bool ObsRuntime::has_source_type(const char *id) const
{
	return contains(obs_enum_source_types, id);
}

bool ObsRuntime::has_encoder_type(const char *id) const
{
	return contains(obs_enum_encoder_types, id);
}

bool ObsRuntime::has_output_type(const char *id) const
{
	return contains(obs_enum_output_types, id);
}

long ObsRuntime::shutdown()
{
	if (!started_)
		return 0;
	started_ = false;
	obs_shutdown();
	// libobs allocations still alive after shutdown; > 0 means a leak.
	const long remaining = bnum_allocs();
	host_log::info("obs_shutdown done, bnum_allocs=%ld", remaining);
	return remaining;
}

namespace {

video_format video_format_of(const std::string &name)
{
	return name == "I420"   ? VIDEO_FORMAT_I420
	       : name == "I444" ? VIDEO_FORMAT_I444
	       : name == "P010" ? VIDEO_FORMAT_P010
	       : name == "I010" ? VIDEO_FORMAT_I010
	       : name == "P216" ? VIDEO_FORMAT_P216
	       : name == "P416" ? VIDEO_FORMAT_P416
	       : name == "BGRA" ? VIDEO_FORMAT_BGRA
				: VIDEO_FORMAT_NV12;
}

} // namespace

bool ObsRuntime::reset_video(const VideoSettings &video)
{
	obs_video_info ovi = {};
	ovi.graphics_module = graphics_module_.c_str();
	ovi.fps_num = video.fps;
	ovi.fps_den = video.fps_den ? video.fps_den : 1;
	ovi.base_width = video.base_width;
	ovi.base_height = video.base_height;
	ovi.output_width = video.output_width;
	ovi.output_height = video.output_height;
	ovi.output_format = video_format_of(video.color_format);
	ovi.adapter = 0;
	ovi.gpu_conversion = true;
	ovi.colorspace = video.color_space == "sRGB"     ? VIDEO_CS_SRGB
			 : video.color_space == "601"    ? VIDEO_CS_601
			 : video.color_space == "2100PQ" ? VIDEO_CS_2100_PQ
			 : video.color_space == "2100HLG" ? VIDEO_CS_2100_HLG
							  : VIDEO_CS_709;
	// RGB output has no limited range.
	ovi.range = video.color_range == "full" || video.color_format == "BGRA" ? VIDEO_RANGE_FULL : VIDEO_RANGE_PARTIAL;
	ovi.scale_type = video.scale_filter == "bilinear"  ? OBS_SCALE_BILINEAR
			 : video.scale_filter == "lanczos" ? OBS_SCALE_LANCZOS
			 : video.scale_filter == "area"    ? OBS_SCALE_AREA
							   : OBS_SCALE_BICUBIC;
	const int video_result = obs_reset_video(&ovi);
	if (video_result != OBS_VIDEO_SUCCESS) {
		host_log::error("obs_reset_video failed: %d", video_result);
		return false;
	}
	obs_set_video_levels(static_cast<float>(video.sdr_white), static_cast<float>(video.hdr_peak));
	host_log::info("obs_reset_video ok: base %ux%u output %ux%u fps %u/%u color %s %s %s scale %s", video.base_width,
		       video.base_height, video.output_width, video.output_height, video.fps, ovi.fps_den,
		       video.color_format.c_str(), video.color_space.c_str(), video.color_range.c_str(),
		       video.scale_filter.c_str());
	return true;
}
