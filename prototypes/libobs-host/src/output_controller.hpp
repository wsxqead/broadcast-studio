#pragma once

#include "event_queue.hpp"

#include <obs.hpp>

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <thread>
#include <vector>

enum class OutputState { Idle, Starting, Active, Reconnecting, Stopping, Failed };
const char *to_string(OutputState state);

struct EncoderConfig {
	std::string kind = "nvenc"; // nvenc | hevc | x264
	int video_bitrate_kbps = 6000;
	int audio_bitrate_kbps = 160;
	int keyint_sec = 2;
};

// Owns encoders and outputs and tracks each output's state from libobs
// signals. Threading:
//  - libobs signal callbacks (any thread) only copy data into EventQueue.
//  - handle() runs on the main thread and is the only place state changes.
//  - stop() runs obs_output_stop() on a worker thread, because in OBS 33.0.3
//    stopping a reconnecting output joins the reconnect thread
//    (obs_output_actual_stop -> pthread_join) and may block for a connect attempt.
class OutputController {
public:
	explicit OutputController(EventQueue &queue) : queue_(queue) {}
	~OutputController() { release_all(); }
	OutputController(const OutputController &) = delete;
	OutputController &operator=(const OutputController &) = delete;

	bool create_encoders(const EncoderConfig &config);
	bool start_recording(const std::string &path);
	bool start_streaming(const std::string &server, const std::string &key, int retry_count, int retry_sec);
	void stop(const std::string &label);

	void handle(const EngineEvent &event);
	OutputState state(const std::string &label) const;
	bool all_idle() const;
	void log_stats(const std::string &label) const;
	long long last_stop_code(const std::string &label) const;
	double last_stop_call_ms(const std::string &label) const;

	// Joins stop workers, disconnects signals and releases outputs, service
	// and encoders. Outputs must already be stopped (call stop + wait first).
	void release_all();

private:
	struct SignalBinding {
		EventQueue *queue;
		std::string label;
		const char *signal;
	};
	struct ManagedOutput {
		std::string label;
		OBSOutputAutoRelease output;
		// Bindings must outlive the connections, so they are declared first
		// (members are destroyed in reverse order: signals disconnect first).
		std::vector<std::unique_ptr<SignalBinding>> bindings;
		std::vector<OBSSignal> signals;
		OutputState state = OutputState::Idle;
		long long last_stop_code = 0;
		std::thread stopper;
		std::atomic<double> last_stop_call_ms{0.0};
		// libobs restarts total_bytes after a reconnect. bytes_before_reconnects
		// holds what earlier connections sent; bytes_at_disconnect is the counter
		// frozen when the connection dropped (added once reconnect succeeds).
		uint64_t bytes_before_reconnects = 0;
		uint64_t bytes_at_disconnect = 0;
	};

	static void on_signal(void *data, calldata_t *cd);
	ManagedOutput *find(const std::string &label) const;
	ManagedOutput *add_output(const std::string &label, obs_output_t *output);
	void set_state(ManagedOutput &out, OutputState next, const char *reason);
	bool start_output(ManagedOutput &out);

	EventQueue &queue_;
	OBSEncoderAutoRelease video_encoder_;
	OBSEncoderAutoRelease audio_encoder_;
	OBSServiceAutoRelease service_;
	std::vector<std::unique_ptr<ManagedOutput>> outputs_;
};
