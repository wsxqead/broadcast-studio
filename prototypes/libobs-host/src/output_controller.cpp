#include "output_controller.hpp"

#include "host_log.hpp"

#include <chrono>
#include <cstring>

const char *to_string(OutputState state)
{
	switch (state) {
	case OutputState::Idle:
		return "Idle";
	case OutputState::Starting:
		return "Starting";
	case OutputState::Active:
		return "Active";
	case OutputState::Reconnecting:
		return "Reconnecting";
	case OutputState::Stopping:
		return "Stopping";
	case OutputState::Failed:
		return "Failed";
	}
	return "?";
}

namespace {

constexpr const char *kSignals[] = {"starting", "start", "activate", "reconnect", "reconnect_success",
				    "stopping", "stop",  "deactivate"};

const char *video_encoder_id(const std::string &kind)
{
	if (kind == "hevc")
		return "obs_nvenc_hevc_tex";
	if (kind == "x264")
		return "obs_x264";
	return "obs_nvenc_h264_tex";
}

} // namespace

bool OutputController::create_encoders(const EncoderConfig &config)
{
	const char *video_id = video_encoder_id(config.kind);
	OBSDataAutoRelease vs = obs_data_create();
	obs_data_set_int(vs, "bitrate", config.video_bitrate_kbps);
	obs_data_set_int(vs, "keyint_sec", config.keyint_sec);
	if (config.kind == "x264") {
		obs_data_set_string(vs, "rate_control", "CBR");
		obs_data_set_string(vs, "preset", "veryfast");
	} else {
		obs_data_set_string(vs, "rate_control", "cbr");
		obs_data_set_string(vs, "preset", "p5");
	}
	video_encoder_ = obs_video_encoder_create(video_id, "bs_video", vs, nullptr);
	if (!video_encoder_) {
		host_log::error("video encoder create failed: %s", video_id);
		return false;
	}
	obs_encoder_set_video(video_encoder_, obs_get_video());

	OBSDataAutoRelease as = obs_data_create();
	obs_data_set_int(as, "bitrate", config.audio_bitrate_kbps);
	audio_encoder_ = obs_audio_encoder_create("ffmpeg_aac", "bs_audio", as, 0, nullptr);
	if (!audio_encoder_) {
		host_log::error("audio encoder create failed: ffmpeg_aac");
		return false;
	}
	obs_encoder_set_audio(audio_encoder_, obs_get_audio());
	host_log::info("encoders created: video=%s %d kbps keyint=%ds, audio=ffmpeg_aac %d kbps", video_id,
		       config.video_bitrate_kbps, config.keyint_sec, config.audio_bitrate_kbps);
	return true;
}

OutputController::ManagedOutput *OutputController::add_output(const std::string &label, obs_output_t *output)
{
	auto managed = std::make_unique<ManagedOutput>();
	managed->label = label;
	managed->output = output; // take ownership
	signal_handler_t *handler = obs_output_get_signal_handler(output);
	for (const char *name : kSignals) {
		managed->bindings.push_back(std::make_unique<SignalBinding>(SignalBinding{&queue_, label, name}));
		managed->signals.emplace_back(handler, name, on_signal, managed->bindings.back().get());
	}
	outputs_.push_back(std::move(managed));
	return outputs_.back().get();
}

void OutputController::on_signal(void *data, calldata_t *cd)
{
	// libobs thread: copy what we need and return immediately.
	auto *binding = static_cast<SignalBinding *>(data);
	EngineEvent event;
	event.output = binding->label;
	event.signal = binding->signal;
	if (std::strcmp(binding->signal, "stop") == 0)
		event.code = calldata_int(cd, "code");
	event.source_thread = GetCurrentThreadId();
	binding->queue->push(std::move(event));
}

bool OutputController::start_output(ManagedOutput &out)
{
	if (out.stopper.joinable())
		out.stopper.join();
	obs_output_set_video_encoder(out.output, video_encoder_);
	obs_output_set_audio_encoder(out.output, audio_encoder_, 0);
	set_state(out, OutputState::Starting, "start requested");
	if (!obs_output_start(out.output)) {
		const char *err = obs_output_get_last_error(out.output);
		host_log::error("obs_output_start(%s) failed: %s", out.label.c_str(), err ? err : "(no error text)");
		set_state(out, OutputState::Failed, "obs_output_start returned false");
		return false;
	}
	return true;
}

bool OutputController::start_recording(const std::string &path)
{
	ManagedOutput *out = find("record");
	if (!out) {
		OBSDataAutoRelease settings = obs_data_create();
		obs_data_set_string(settings, "path", path.c_str());
		obs_output_t *output = obs_output_create("mp4_output", "bs_record", settings, nullptr);
		if (!output) {
			host_log::error("mp4_output create failed");
			return false;
		}
		out = add_output("record", output);
	} else {
		OBSDataAutoRelease settings = obs_data_create();
		obs_data_set_string(settings, "path", path.c_str());
		obs_output_update(out->output, settings);
	}
	host_log::info("recording to %s", path.c_str());
	return start_output(*out);
}

bool OutputController::start_streaming(const std::string &server, const std::string &key, int retry_count,
				       int retry_sec)
{
	ManagedOutput *out = find("stream");
	if (!out) {
		OBSDataAutoRelease ss = obs_data_create();
		obs_data_set_string(ss, "server", server.c_str());
		obs_data_set_string(ss, "key", key.c_str());
		service_ = obs_service_create("rtmp_custom", "bs_service", ss, nullptr);
		obs_output_t *output = obs_output_create("rtmp_output", "bs_stream", nullptr, nullptr);
		if (!service_ || !output) {
			host_log::error("rtmp service/output create failed");
			if (output)
				obs_output_release(output);
			return false;
		}
		out = add_output("stream", output);
		obs_output_set_service(out->output, service_);
		obs_output_set_reconnect_settings(out->output, retry_count, retry_sec);
	}
	// The stream key is a secret in real use: never log it.
	host_log::info("streaming to %s (key not logged), reconnect %d x %ds", server.c_str(), retry_count, retry_sec);
	return start_output(*out);
}

void OutputController::stop(const std::string &label)
{
	ManagedOutput *out = find(label);
	if (!out)
		return;
	if (out->stopper.joinable())
		out->stopper.join();
	if (out->state == OutputState::Idle || out->state == OutputState::Failed)
		return;
	const OutputState from = out->state;
	set_state(*out, OutputState::Stopping, "stop requested");
	OBSOutput keep_alive = out->output.Get(); // extra reference for the worker
	out->stopper = std::thread([out, keep_alive, from]() {
		const auto t0 = std::chrono::steady_clock::now();
		obs_output_stop(keep_alive);
		const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
		out->last_stop_call_ms = ms;
		host_log::info("obs_output_stop(%s) returned after %.1f ms (state was %s)", out->label.c_str(), ms,
			       to_string(from));
	});
}

void OutputController::set_state(ManagedOutput &out, OutputState next, const char *reason)
{
	if (out.state == next)
		return;
	host_log::info("state %s: %s -> %s (%s)", out.label.c_str(), to_string(out.state), to_string(next), reason);
	out.state = next;
}

void OutputController::handle(const EngineEvent &event)
{
	ManagedOutput *out = find(event.output);
	if (!out)
		return;
	host_log::info("signal %s.%s%s (raised on thread %lu, handled on thread %lu)", event.output.c_str(),
		       event.signal.c_str(),
		       event.signal == "stop" ? (" code=" + std::to_string(event.code)).c_str() : "", event.source_thread,
		       GetCurrentThreadId());
	const std::string &s = event.signal;
	if (s == "start") {
		set_state(*out, OutputState::Active, "start");
	} else if (s == "reconnect") {
		// Emitted for every retry; only the first one after Active ends a connection.
		if (out->state == OutputState::Active)
			out->bytes_at_disconnect = obs_output_get_total_bytes(out->output);
		set_state(*out, OutputState::Reconnecting, "reconnect");
	} else if (s == "reconnect_success") {
		out->bytes_before_reconnects += out->bytes_at_disconnect;
		out->bytes_at_disconnect = 0;
		set_state(*out, OutputState::Active, "reconnect_success");
	} else if (s == "stopping") {
		set_state(*out, OutputState::Stopping, "stopping");
	} else if (s == "stop") {
		out->last_stop_code = event.code;
		if (event.code == OBS_OUTPUT_SUCCESS) {
			set_state(*out, OutputState::Idle, "stop code 0");
		} else {
			const char *err = obs_output_get_last_error(out->output);
			host_log::error("%s stopped with code %lld: %s", out->label.c_str(), event.code,
					err ? err : "(no error text)");
			set_state(*out, OutputState::Failed, "stop with error code");
		}
	}
}

OutputState OutputController::state(const std::string &label) const
{
	const ManagedOutput *out = find(label);
	return out ? out->state : OutputState::Idle;
}

bool OutputController::all_idle() const
{
	for (const auto &out : outputs_) {
		if (out->state != OutputState::Idle && out->state != OutputState::Failed)
			return false;
	}
	return true;
}

long long OutputController::last_stop_code(const std::string &label) const
{
	const ManagedOutput *out = find(label);
	return out ? out->last_stop_code : 0;
}

double OutputController::last_stop_call_ms(const std::string &label) const
{
	const ManagedOutput *out = find(label);
	return out ? out->last_stop_call_ms.load() : 0.0;
}

void OutputController::log_stats(const std::string &label) const
{
	const ManagedOutput *out = find(label);
	if (!out)
		return;
	obs_output_t *o = out->output;
	const uint64_t current = obs_output_get_total_bytes(o);
	const uint64_t total = out->bytes_before_reconnects +
			       (out->state == OutputState::Reconnecting ? out->bytes_at_disconnect : current);
	host_log::info("stats %s: state=%s active=%s reconnecting=%s frames=%d dropped=%d bytes=%llu "
		       "bytes_total_incl_reconnects=%llu congestion=%.3f connect_ms=%d",
		       label.c_str(), to_string(out->state), obs_output_active(o) ? "true" : "false",
		       obs_output_reconnecting(o) ? "true" : "false", obs_output_get_total_frames(o),
		       obs_output_get_frames_dropped(o), static_cast<unsigned long long>(current),
		       static_cast<unsigned long long>(total),
		       obs_output_get_congestion(o), obs_output_get_connect_time_ms(o));
}

OutputController::ManagedOutput *OutputController::find(const std::string &label) const
{
	for (const auto &out : outputs_) {
		if (out->label == label)
			return out.get();
	}
	return nullptr;
}

void OutputController::release_all()
{
	for (auto &out : outputs_) {
		if (out->stopper.joinable())
			out->stopper.join();
		if (obs_output_active(out->output) || obs_output_reconnecting(out->output)) {
			host_log::info("release_all: %s still active, force stop", out->label.c_str());
			obs_output_force_stop(out->output);
		}
	}
	outputs_.clear(); // disconnects signals, then releases each output
	service_ = nullptr;
	video_encoder_ = nullptr;
	audio_encoder_ = nullptr;
}
