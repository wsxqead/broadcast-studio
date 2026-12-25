#pragma once

// Custom FFmpeg output (OBS' "Custom FFmpeg output"): the Program picture and one audio track to a
// local file or a network address, with the user's container, codecs and options. Everything runs
// inside this process through libobs' ffmpeg_output: no command line, no shell. The settings are a
// structured document that is checked here:
//  - only containers that write the given address (HLS/DASH beside it, in a folder made for them);
//  - only network schemes for addresses, no user:password, secrets only as {key} (kept in the
//    Windows credential store and never logged);
//  - options that name other files, programs or destinations are refused;
//  - a file output never replaces an existing file.
// Main thread only; the output's signals arrive on other threads.

#include <obs.hpp>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

namespace ffmpeg_custom {

struct Option {
	std::string key, value;
};

struct Settings {
	std::string target = "file"; // "file" | "network"
	std::string folder, name = "custom", url;
	std::string format = "matroska";
	std::string video_encoder = "libx264", audio_encoder = "aac";
	int video_bitrate = 6000, audio_bitrate = 160, gop = 120, width = 0, height = 0, track = 1;
	std::vector<Option> video_options, audio_options, muxer_options;
};

// false: `error` = "invalid|<field>" (options: "option|<key>").
bool from_json(obs_data_t *in, Settings &out, std::string &error);
obs_data_t *to_json(const Settings &s); // caller releases
// Formats the program accepts.
const std::vector<std::string> &formats();

// What the output gets. `secret` replaces {key}; `default_folder` when no folder is chosen.
struct Resolved {
	std::string address;   // file path or network address, secret filled in
	std::string shown;     // the same without the secret, for the UI
	std::string muxer, video, audio; // "key=value key=value"
};
bool resolve(const Settings &s, const std::string &secret, const std::string &default_folder, Resolved &out,
	     std::string &error);

struct Status {
	const char *state = "idle"; // idle | starting | running | stopping | failed
	std::string error, address;
	uint64_t bytes = 0;
	double seconds = 0;
};

class Runner {
public:
	Runner() = default;
	~Runner() { release(); }
	Runner(const Runner &) = delete;
	Runner &operator=(const Runner &) = delete;

	bool start(const Settings &s, const Resolved &r, std::string &error);
	void stop();
	void tick(); // every 100 ms: finishes a stop asked while connecting
	void release(); // before obs_shutdown; waits for the output to end
	bool active() const;
	Status status() const;

private:
	static void on_start(void *data, calldata_t *);
	static void on_stop(void *data, calldata_t *params);

	OBSOutputAutoRelease output_;
	OBSSignal start_signal_, stop_signal_;
	std::string shown_;
	std::atomic<bool> started_{false}, ended_{false}, stopping_{false};
	std::atomic<int> code_{0};
	mutable std::mutex mutex_;
	std::string error_;
	std::chrono::steady_clock::time_point since_{};
};

int self_test();

} // namespace ffmpeg_custom
