#include "encoder_test.hpp"

#include "host_log.hpp"

#include <obs.h>

#include <algorithm>
#include <cstring>

#include <windows.h>

bool EncoderTest::start(const std::vector<std::string> &ids, int width, int height, int bitrate_kbps, DoneFn done, std::string &error)
{
	if (active()) {
		error = "a test is already running";
		return false;
	}
	ids_.clear();
	for (const std::string &id : ids) {
		const char *codec = obs_get_encoder_codec(id.c_str());
		if (codec && std::strcmp(codec, "h264") == 0 && obs_get_encoder_type(id.c_str()) == OBS_ENCODER_VIDEO &&
		    ids_.size() < 6)
			ids_.push_back(id);
	}
	if (ids_.empty()) {
		error = "no H.264 encoder to test";
		return false;
	}
	width_ = std::clamp(width, 128, 4096) & ~1;
	height_ = std::clamp(height, 128, 4096) & ~1;
	bitrate_ = std::clamp(bitrate_kbps, 500, 100000);
	rows_.clear();
	index_ = 0;
	done_ = std::move(done);
	begin_next();
	return true;
}

void EncoderTest::begin_next()
{
	Row row;
	row.id = ids_[index_];
	OBSDataAutoRelease settings = obs_data_create();
	obs_data_set_int(settings, "bitrate", bitrate_);
	obs_data_set_string(settings, "rate_control", "CBR");
	obs_data_set_int(settings, "keyint_sec", 2);
	video_ = obs_video_encoder_create(row.id.c_str(), "wizard-test-video", settings, nullptr);
	audio_ = obs_audio_encoder_create("ffmpeg_aac", "wizard-test-audio", nullptr, 0, nullptr);
	output_ = obs_output_create("null_output", "wizard-test", nullptr, nullptr);
	bool ok = video_ && audio_ && output_;
	if (ok) {
		obs_encoder_set_video(video_, obs_get_video());
		obs_encoder_set_scaled_size(video_, static_cast<uint32_t>(width_), static_cast<uint32_t>(height_));
		obs_encoder_set_gpu_scale_type(video_, OBS_SCALE_BICUBIC);
		obs_encoder_set_audio(audio_, obs_get_audio());
		obs_output_set_video_encoder(output_, video_);
		obs_output_set_audio_encoder(output_, audio_, 0);
		skipped_base_ = video_output_get_skipped_frames(obs_get_video());
		lagged_base_ = obs_get_lagged_frames();
		cpu_ = os_cpu_usage_info_start();
		ok = obs_output_start(output_);
	}
	rows_.push_back(row);
	if (!ok) {
		const char *why = output_ ? obs_output_get_last_error(output_) : nullptr;
		rows_.back().error = why && *why ? why : "the encoder could not start";
		host_log::info("encoder test: %s failed to start", row.id.c_str());
		started_ms_ = 0;
		stop_ms_ = GetTickCount64(); // released and followed by the next one at the next tick
		return;
	}
	started_ms_ = GetTickCount64();
	stop_ms_ = 0;
}

void EncoderTest::tick()
{
	if (!active())
		return;
	const uint64_t now = GetTickCount64();
	Row &row = rows_.back();
	if (!stop_ms_) {
		const bool died = !obs_output_active(output_) && now - started_ms_ > 500;
		if (!died && now - started_ms_ < kRunMs)
			return;
		row.frames = obs_output_get_total_frames(output_);
		row.skipped = static_cast<int>(video_output_get_skipped_frames(obs_get_video()) - skipped_base_);
		row.lagged = static_cast<int>(obs_get_lagged_frames() - lagged_base_);
		row.cpu = cpu_ ? os_cpu_usage_info_query(cpu_) : 0.0;
		row.ok = !died && row.frames > 0;
		if (!row.ok)
			row.error = "the encoder stopped";
		host_log::info("encoder test: %s frames=%d skipped=%d lagged=%d cpu=%.1f%%", row.id.c_str(), row.frames, row.skipped,
			       row.lagged, row.cpu);
		obs_output_stop(output_);
		stop_ms_ = now;
		return;
	}
	// Wait for the output to end (forced after two seconds) before releasing it.
	if (output_ && obs_output_active(output_)) {
		if (now - stop_ms_ > 2000)
			obs_output_force_stop(output_);
		return;
	}
	release();
	if (++index_ < ids_.size())
		begin_next();
	else
		report();
}

void EncoderTest::release()
{
	output_ = nullptr;
	video_ = nullptr;
	audio_ = nullptr;
	os_cpu_usage_info_destroy(cpu_);
	cpu_ = nullptr;
}

void EncoderTest::report()
{
	OBSDataAutoRelease result = obs_data_create();
	obs_video_info ovi = {};
	obs_data_set_int(result, "width", width_);
	obs_data_set_int(result, "height", height_);
	obs_data_set_double(result, "fps", obs_get_video_info(&ovi) && ovi.fps_den ? static_cast<double>(ovi.fps_num) / ovi.fps_den : 0.0);
	obs_data_set_int(result, "bitrateKbps", bitrate_);
	obs_data_set_int(result, "seconds", static_cast<long long>(kRunMs / 1000));
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const Row &r : rows_) {
		OBSDataAutoRelease one = obs_data_create();
		obs_data_set_string(one, "id", r.id.c_str());
		obs_data_set_bool(one, "ok", r.ok);
		obs_data_set_string(one, "error", r.error.c_str());
		obs_data_set_int(one, "frames", r.frames);
		obs_data_set_int(one, "skippedFrames", r.skipped);
		obs_data_set_int(one, "laggedFrames", r.lagged);
		obs_data_set_double(one, "cpuPercent", r.cpu);
		obs_data_array_push_back(arr, one);
	}
	obs_data_set_array(result, "results", arr);
	DoneFn done = std::move(done_);
	done_ = nullptr;
	if (done)
		done(result);
}

void EncoderTest::abort()
{
	if (!active())
		return;
	if (output_)
		obs_output_force_stop(output_);
	release();
	done_ = nullptr;
}
