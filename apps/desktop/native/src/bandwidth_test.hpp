#pragma once

// Upload measurement for the setup wizard (ENV-11). It sends a black picture and silence, never the program,
// to the server of one of the user's channels for a few seconds: Twitch in its bandwidth test mode, or a server
// of the user's own. Nothing is measured without such a server and no number is made up. Main thread only,
// driven by the 100 ms tick; started only by the user.

#include <obs.hpp>

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>

struct BandwidthTarget {
	std::string server, key, user, password, ip_family, bind_ip;
	bool twitch = false;
};

class BandwidthTest {
public:
	using DoneFn = std::function<void(obs_data_t *result)>;
	static constexpr uint64_t kConnectMs = 15000, kWarmupMs = 3000, kMeasureMs = 8000;

	~BandwidthTest() { abort(); }

	bool active() const { return static_cast<bool>(done_); }
	bool start(const BandwidthTarget &target, int bitrate_kbps, DoneFn done, std::string &error);
	void tick();
	void abort(); // releases everything; no result is reported

private:
	void finish(const char *error, const std::string &detail = "");
	void release();
	static void on_started(void *self, calldata_t *);
	static void on_stopped(void *self, calldata_t *data);

	obs_view_t *view_ = nullptr;
	audio_t *audio_ = nullptr;
	OBSServiceAutoRelease service_;
	OBSOutputAutoRelease output_;
	OBSEncoderAutoRelease video_encoder_, audio_encoder_;
	std::atomic<bool> connected_{false}, stopped_{false};
	uint64_t begun_ms_ = 0, connected_ms_ = 0, measure_ms_ = 0;
	uint64_t base_bytes_ = 0;
	int base_dropped_ = 0, base_frames_ = 0, target_ = 0;
	float congestion_ = 0.0f;
	DoneFn done_;
};
