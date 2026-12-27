#pragma once

// Short local encoder trial for the setup wizard (WP2 bundle 4): each given
// H.264 encoder encodes the current program picture at the requested size for a
// few seconds into libobs' null output. Nothing is written to disk and nothing
// is sent anywhere. Main thread only; driven by the 100 ms tick.

#include <obs.hpp>

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include <util/platform.h>

class EncoderTest {
public:
	using DoneFn = std::function<void(obs_data_t *result)>;
	static constexpr uint64_t kRunMs = 4000;

	~EncoderTest() { abort(); }

	bool active() const { return static_cast<bool>(done_); }
	// `ids`: libobs video encoder ids. Runs them one after another.
	bool start(const std::vector<std::string> &ids, int width, int height, int bitrate_kbps, DoneFn done, std::string &error);
	void tick();
	void abort(); // releases everything; no result is reported

private:
	struct Row {
		std::string id;
		bool ok = false;
		std::string error;
		int frames = 0, skipped = 0, lagged = 0;
		double cpu = 0;
	};
	void begin_next();
	void release();
	void report();

	std::vector<std::string> ids_;
	std::vector<Row> rows_;
	size_t index_ = 0;
	int width_ = 0, height_ = 0, bitrate_ = 0;
	OBSOutputAutoRelease output_;
	OBSEncoderAutoRelease video_, audio_;
	uint64_t started_ms_ = 0, stop_ms_ = 0;
	uint32_t skipped_base_ = 0, lagged_base_ = 0;
	os_cpu_usage_info_t *cpu_ = nullptr;
	DoneFn done_;
};
