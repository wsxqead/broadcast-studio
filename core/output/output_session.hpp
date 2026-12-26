#pragma once

#include "encoder_manager.hpp"
#include "event_queue.hpp"
#include "serial_worker.hpp"

#include "whip_relay.hpp"

#include <obs.hpp>

#include <chrono>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

// A destination the user registered. The stream key is a secret: it is only
// handed to the libobs service and never logged.
struct Destination {
	std::string id;
	std::string name;
	std::string server; // rtmp://host:port/app
	std::string key;    // test key for the local server; never logged
	std::string auth_user;     // RTMP account name (not secret)
	std::string auth_password; // RTMP account password or SRT passphrase; never logged
	EncoderProfile profile;
	int retry_count = 25;
	int retry_delay_s = 2;
	bool enabled = true;
	bool use_force_stop = false; // experiment: obs_output_force_stop instead of obs_output_stop
	// Phase 4: a local recording uses the same session/state machine.
	// kind "rtmp" (default) streams to server/key; kind "record" writes a
	// file to record_path (no service, no reconnect).
	std::string kind = "rtmp";
	std::string record_path;
	// Phase 5.4 recording options. Format: mkv | mp4 (hybrid, mp4_output) |
	// mov (hybrid, mov_output) | fragmented_mp4 | fragmented_mov (ffmpeg muxer).
	std::string record_format = "mp4";
	std::vector<size_t> extra_audio_tracks; // mixer indices besides profile.audio_track (recording, VOD track)
	int simulcast_layers = 1;               // WHIP: pictures of the same scene, each smaller
	// WP2: automatic file splitting (0 = that limit is off) and remux to MP4 afterwards.
	bool split = false;
	int split_minutes = 0;
	int split_mb = 0;
	bool auto_remux = false;
	std::string split_pattern; // strftime name of the following files; set with record_path
	// kind "replay": the last `replay_seconds` are kept in memory and written on request.
	int replay_seconds = 20;
	int replay_mb = 512;
	// kind "rtmp": stream delay (0 = off). preserve: keep the delayed part over a reconnect.
	int delay_sec = 0;
	bool delay_preserve = true;
	// kind "rtmp", OBS's advanced network options. Dynamic bitrate changes the video encoder while on air, so
	// it is only set for a destination with its own encoder.
	bool dynamic_bitrate = false;
	bool low_latency = false; // new socket loop + low-latency mode
	std::string ip_family;    // "" (any) | "IPv4" | "IPv6"
	std::string bind_ip;      // "" = the system's choice, else a local address
};

// libobs output id and muxer settings of a recording format, the file
// extension, and whether the format can hold the video codec of `video_kind`.
struct RecordFormat {
	const char *output_id;
	const char *muxer_settings; // ffmpeg muxer only, may be empty
	const char *extension;      // ".mkv"
};
bool record_format_info(const std::string &format, RecordFormat &out);
bool record_format_supports(const std::string &format, const std::string &video_kind);
// Which audio codecs a recording container takes here: AAC everywhere, the others only where players cope.
bool record_format_takes_audio(const std::string &format, const std::string &audio_codec);

enum class SessionState { Idle, Starting, Connecting, Streaming, Reconnecting, Stopping, Failed };
const char *to_string(SessionState state);

using Clock = std::chrono::steady_clock;

// libobs objects of one session (one start). Shared between the main thread
// and the destination's worker; the worker drops the last reference, so a
// destroy that may block never runs on the main thread.
struct SessionRuntime {
	std::unique_ptr<WhipRelay> whip; // first member: destroyed after the output that uses it
	struct Binding {
		EventQueue *queue;
		std::string destination;
		uint64_t generation;
		const char *signal;
	};
	uint64_t generation = 0;
	OBSOutput output;
	OBSService service;
	OBSEncoder video_encoder;
	OBSEncoder audio_encoder;
	std::vector<OBSEncoder> extra_audio; // recordings with more than one audio track
	// Bindings are declared before signals: members are destroyed in reverse
	// order, and the worker clears `signals` explicitly before anything else.
	std::vector<std::unique_ptr<Binding>> bindings;
	std::vector<OBSSignal> signals;
};

// One destination: its configuration, its current session and its worker.
// All methods run on the main thread except the tasks posted to `worker_`.
class OutputSession {
public:
	OutputSession(Destination destination, EventQueue &queue, EncoderManager &encoders);
	~OutputSession();
	OutputSession(const OutputSession &) = delete;
	OutputSession &operator=(const OutputSession &) = delete;

	bool start();
	// WP2 recording controls (main thread). False = not possible right now.
	bool set_paused(bool paused);
	bool paused() const;
	bool can_pause() const; // running, and no encoder shared with another output
	bool split_now();       // closes the current file and continues in a new one
	std::string layer_user(int layer) const;
	void release_encoders();
	bool add_chapter(const std::string &name); // hybrid MP4/MOV; "" = numbered by libobs
	bool save_replay();
	bool encoder_paused() const; // shared with a paused recording: nothing is encoded
	// Files written by the current or last recording session, oldest first.
	const std::vector<std::string> &files() const { return files_; }
	const std::string &last_replay() const { return last_replay_; }
	uint64_t replays_saved() const { return replays_saved_; }
	// Recording sessions: file for the next start. Only while settled.
	bool set_record_path(const std::string &path, const std::string &split_pattern = {});
	bool stop();
	void handle(const EngineEvent &event);
	void watchdog(Clock::time_point now);

	// Idle/Failed and no session resources left (safe to remove or exit).
	bool settled() const;
	SessionState state() const { return state_; }
	const Destination &destination() const { return destination_; }
	uint64_t generation() const { return generation_; }
	obs_encoder_t *video_encoder() const { return runtime_ ? runtime_->video_encoder.Get() : nullptr; }
	obs_encoder_t *audio_encoder() const { return runtime_ ? runtime_->audio_encoder.Get() : nullptr; }
	size_t worker_pending() const { return worker_.pending(); }

	// Values for a status display. Calling it advances the kbps interval.
	struct Stats {
		std::string id;
		std::string name;
		std::string kind; // "rtmp" | "record"
		uint64_t session = 0;
		SessionState state = SessionState::Idle;
		double state_elapsed_s = 0.0; // time in the current state (e.g. how long Stopping has taken, O-11)
		double uptime_s = 0.0;
		uint64_t bytes_total = 0;
		uint64_t bytes_current = 0;
		double kbps_interval = 0.0;
		int frames = 0;
		int dropped = 0;
		float congestion = 0.0f;
		int reconnects = 0;
		int connect_ms_libobs = -1;
		double start_to_streaming_ms = 0.0;
		double last_stop_ms = 0.0;
		bool video_shared = false;
		bool audio_shared = false;
		std::string video_encoder; // libobs encoder name, empty when idle
		std::string last_error;
		// Phase 13 (D-98): reconnect progress and a coarse error class. libobs only
		// separates the cases below; "rejected" is NOT proof of a wrong key (the
		// server also refuses while an old session of the same key is still open).
		int reconnect_attempt = 0; // attempts made in the current outage (0 = none)
		int retry_max = 0;         // configured limit (0 = automatic reconnect off)
		int stop_code = 0;         // last libobs stop code (0 = none / success)
		std::string error_kind;    // "" | bad_path | connect_failed | rejected | disconnected | encode_error | ...
	};
	Stats stats();
	// One JSON object per destination (shape intended for a future UI).
	std::string stats_json();
	// Joins the worker; may block if a libobs call is still running.
	void shutdown_worker() { worker_.shutdown(); }

private:
	static void on_signal(void *data, calldata_t *cd);
	void set_state(SessionState next, const char *reason);
	void try_finalize();
	double ms_since(Clock::time_point t) const;

	Destination destination_;
	EventQueue &queue_;
	EncoderManager &encoders_;
	SerialWorker worker_;

	std::shared_ptr<SessionRuntime> runtime_;
	uint64_t generation_ = 0;
	SessionState state_ = SessionState::Idle;
	bool stop_requested_ = false;
	bool stop_returned_ = false;
	bool delay_forced_ = false; // second stop of a delayed stream: drop what is still waiting
	std::vector<std::string> files_;
	std::string last_replay_;
	uint64_t replays_saved_ = 0;
	uint64_t pause_frame_ = 0; // video frame time of the start or the last pause
	uint64_t pause_ns_ = 0;    // and the clock then
	bool releasing_ = false;
	bool video_shared_ = false;
	bool audio_shared_ = false;

	// Statistics (host-computed values are marked in stats_json)
	Clock::time_point start_requested_at_{};
	Clock::time_point stop_requested_at_{};
	Clock::time_point streaming_since_{};
	Clock::time_point state_since_{};
	uint64_t bytes_before_reconnects_ = 0;
	uint64_t bytes_at_disconnect_ = 0;
	uint64_t last_stats_bytes_ = 0;
	Clock::time_point last_stats_at_{};
	int reconnects_ = 0;
	int reconnect_attempt_ = 0;
	int last_stop_code_ = 0;
	std::string error_kind_;
	double last_stop_ms_ = 0.0;
	double last_connect_ms_ = 0.0;
	std::string last_error_;
	bool warned_stop_ = false;
	bool warned_connect_ = false;
	bool warned_reconnect_ = false;
};
