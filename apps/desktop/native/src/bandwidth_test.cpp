#include "bandwidth_test.hpp"

#include "host_log.hpp"

#include <obs.h>

#include <algorithm>
#include <cstring>

#include <windows.h>

namespace {

constexpr int kAudioKbps = 64;

bool silence(void *, uint64_t start, uint64_t, uint64_t *out_ts, uint32_t, struct audio_output_data *)
{
	*out_ts = start; // the mix buffers are handed in zeroed
	return true;
}

} // namespace

bool BandwidthTest::start(const BandwidthTarget &target, int bitrate_kbps, DoneFn done, std::string &error)
{
	if (active()) {
		error = "bw_busy|";
		return false;
	}
	release(); // anything an earlier run left behind
	target_ = std::clamp(bitrate_kbps, 500, 51000);
	connected_ = false;
	stopped_ = false;
	connected_ms_ = measure_ms_ = 0;
	congestion_ = 0.0f;

	std::string key = target.key;
	if (target.twitch) // Twitch takes such a stream without going live
		key += key.find('?') == std::string::npos ? "?bandwidthtest=true" : "&bandwidthtest=true";
	OBSDataAutoRelease service = obs_data_create();
	obs_data_set_string(service, "server", target.server.c_str());
	obs_data_set_string(service, "key", key.c_str());
	obs_data_set_bool(service, "use_auth", !target.user.empty());
	obs_data_set_string(service, "username", target.user.c_str());
	obs_data_set_string(service, "password", target.password.c_str());
	service_ = obs_service_create("rtmp_custom", "bandwidth-test", service, nullptr);

	OBSDataAutoRelease video = obs_data_create();
	obs_data_set_int(video, "bitrate", target_);
	obs_data_set_string(video, "rate_control", "CBR"); // filled up to the rate whatever the picture
	obs_data_set_string(video, "preset", "veryfast");
	obs_data_set_int(video, "keyint_sec", 2);
	video_encoder_ = obs_video_encoder_create("obs_x264", "bandwidth-test-video", video, nullptr);
	OBSDataAutoRelease audio = obs_data_create();
	obs_data_set_int(audio, "bitrate", kAudioKbps);
	audio_encoder_ = obs_audio_encoder_create("ffmpeg_aac", "bandwidth-test-audio", audio, 0, nullptr);
	output_ = obs_output_create("rtmp_output", "bandwidth-test", nullptr, nullptr);

	// A picture and a sound of its own: an empty view and a silent audio line.
	obs_video_info ovi = {};
	obs_audio_info oai = {};
	video_t *picture = nullptr;
	if (obs_get_video_info(&ovi) && obs_get_audio_info(&oai)) {
		ovi.base_width = ovi.output_width = 1280;
		ovi.base_height = ovi.output_height = 720;
		ovi.fps_num = 30;
		ovi.fps_den = 1;
		view_ = obs_view_create();
		picture = obs_view_add2(view_, &ovi);
		audio_output_info info = {};
		info.name = "bandwidth-test";
		info.samples_per_sec = oai.samples_per_sec;
		info.format = AUDIO_FORMAT_FLOAT_PLANAR;
		info.speakers = SPEAKERS_STEREO;
		info.input_callback = silence;
		if (audio_output_open(&audio_, &info) != AUDIO_OUTPUT_SUCCESS)
			audio_ = nullptr;
	}
	bool ok = service_ && video_encoder_ && audio_encoder_ && output_ && picture && audio_;
	if (ok) {
		obs_encoder_set_video(video_encoder_, picture);
		obs_encoder_set_audio(audio_encoder_, audio_);
		obs_output_set_video_encoder(output_, video_encoder_);
		obs_output_set_audio_encoder(output_, audio_encoder_, 0);
		obs_output_set_service(output_, service_);
		obs_output_set_reconnect_settings(output_, 0, 0);
		OBSDataAutoRelease settings = obs_data_create();
		obs_data_set_string(settings, "bind_ip", target.bind_ip.empty() ? "default" : target.bind_ip.c_str());
		if (!target.ip_family.empty())
			obs_data_set_string(settings, "ip_family", target.ip_family.c_str());
		obs_output_update(output_, settings);
		signal_handler_t *signals = obs_output_get_signal_handler(output_);
		signal_handler_connect(signals, "start", on_started, this);
		signal_handler_connect(signals, "stop", on_stopped, this);
		ok = obs_output_start(output_);
	}
	if (!ok) {
		release();
		error = "bw_start|";
		return false;
	}
	begun_ms_ = GetTickCount64();
	done_ = std::move(done);
	return true;
}

void BandwidthTest::on_started(void *self, calldata_t *)
{
	static_cast<BandwidthTest *>(self)->connected_ = true;
}

void BandwidthTest::on_stopped(void *self, calldata_t *)
{
	static_cast<BandwidthTest *>(self)->stopped_ = true;
}

void BandwidthTest::tick()
{
	if (!active())
		return;
	const uint64_t now = GetTickCount64();
	if (stopped_) // refused, or the connection was lost half way: nothing was measured
		return finish(connected_ ? "lost" : "connect");
	if (!connected_) {
		if (now - begun_ms_ > kConnectMs)
			finish("connect");
		return;
	}
	if (!connected_ms_)
		connected_ms_ = now;
	if (!measure_ms_) {
		if (now - connected_ms_ < kWarmupMs) // the socket buffers fill first
			return;
		measure_ms_ = now;
		base_bytes_ = obs_output_get_total_bytes(output_);
		base_dropped_ = obs_output_get_frames_dropped(output_);
		base_frames_ = obs_output_get_total_frames(output_);
		return;
	}
	congestion_ = std::max(congestion_, obs_output_get_congestion(output_));
	if (now - measure_ms_ >= kMeasureMs)
		finish("");
}

void BandwidthTest::finish(const char *error, const std::string &detail)
{
	OBSDataAutoRelease result = obs_data_create();
	obs_data_set_int(result, "targetKbps", target_);
	const bool measured = !*error && measure_ms_;
	obs_data_set_bool(result, "ok", measured);
	if (measured) {
		const double seconds = (GetTickCount64() - measure_ms_) / 1000.0;
		const int kbps = static_cast<int>((obs_output_get_total_bytes(output_) - base_bytes_) * 8 / 1000 / seconds);
		const int dropped = std::max(0, obs_output_get_frames_dropped(output_) - base_dropped_);
		const int frames = std::max(0, obs_output_get_total_frames(output_) - base_frames_);
		// Limited only when the link showed it; a low number without that says nothing about the link.
		const bool limited = dropped > 0 || congestion_ > 0.5f;
		const bool reached = !limited && kbps >= target_ * 9 / 10;
		obs_data_set_int(result, "measuredKbps", kbps);
		obs_data_set_int(result, "droppedFrames", dropped);
		obs_data_set_int(result, "totalFrames", frames);
		obs_data_set_string(result, "verdict", limited ? "limited" : reached ? "ok" : "unclear");
		if (limited) // three quarters of what got through, less the sound, in hundreds
			obs_data_set_int(result, "suggestedKbps", std::max(0, (kbps * 3 / 4 - kAudioKbps) / 100 * 100));
		host_log::info("bandwidth test: target=%d measured=%d kbps, dropped=%d/%d, congestion=%.2f", target_, kbps, dropped,
			       frames, congestion_);
	} else {
		const char *why = output_ ? obs_output_get_last_error(output_) : nullptr;
		obs_data_set_string(result, "error", error);
		host_log::info("bandwidth test: %s %s", error, why ? why : detail.c_str());
	}
	release();
	DoneFn done = std::move(done_);
	done_ = nullptr;
	if (done)
		done(result);
}

void BandwidthTest::release()
{
	if (output_) {
		signal_handler_t *signals = obs_output_get_signal_handler(output_);
		signal_handler_disconnect(signals, "start", on_started, this);
		signal_handler_disconnect(signals, "stop", on_stopped, this);
		obs_output_force_stop(output_);
	}
	// The output goes first (it waits for its threads), then the encoders, then what fed them.
	output_ = nullptr;
	for (int i = 0; i < 300 && ((video_encoder_ && obs_encoder_active(video_encoder_)) ||
				    (audio_encoder_ && obs_encoder_active(audio_encoder_)));
	     ++i)
		Sleep(10);
	video_encoder_ = nullptr;
	audio_encoder_ = nullptr;
	service_ = nullptr;
	if (audio_) {
		audio_output_close(audio_);
		audio_ = nullptr;
	}
	if (view_) {
		obs_view_remove(view_);
		obs_view_destroy(view_);
		view_ = nullptr;
	}
}

void BandwidthTest::abort()
{
	release();
	done_ = nullptr;
}
