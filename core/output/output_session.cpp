#include "output_session.hpp"
#include "whip_relay.hpp"

#include <algorithm>
#include <atomic>
#include <thread>

#include "encoder_options.hpp"
#include "host_log.hpp"

#include <cstdio>
#include <cstring>

#include <util/platform.h>

const char *to_string(SessionState state)
{
	switch (state) {
	case SessionState::Idle:
		return "Idle";
	case SessionState::Starting:
		return "Starting";
	case SessionState::Connecting:
		return "Connecting";
	case SessionState::Streaming:
		return "Streaming";
	case SessionState::Reconnecting:
		return "Reconnecting";
	case SessionState::Stopping:
		return "Stopping";
	case SessionState::Failed:
		return "Failed";
	}
	return "?";
}

bool record_format_info(const std::string &format, RecordFormat &out)
{
	// OBS 33.0.3: ffmpeg_muxer writes through obs-ffmpeg-mux.exe (MKV, and
	// fragmented MP4/MOV with these movflags, as the OBS frontend does);
	// mp4_output / mov_output are the native "hybrid" muxers (fragmented while
	// writing, made a normal file when the recording stops).
	static const struct {
		const char *format;
		RecordFormat info;
	} kFormats[] = {
		{"mkv", {"ffmpeg_muxer", "", ".mkv"}},
		{"flv", {"ffmpeg_muxer", "", ".flv"}},
		{"mpegts", {"ffmpeg_muxer", "", ".ts"}},
		{"hls", {"ffmpeg_muxer", "", ".m3u8"}}, // playlist plus .ts segments beside it
		{"mp4", {"mp4_output", "", ".mp4"}},
		{"mov", {"mov_output", "", ".mov"}},
		{"fragmented_mp4", {"ffmpeg_muxer", "movflags=frag_keyframe+empty_moov+delay_moov", ".mp4"}},
		{"fragmented_mov", {"ffmpeg_muxer", "movflags=frag_keyframe+empty_moov+delay_moov", ".mov"}},
	};
	for (const auto &f : kFormats)
		if (format == f.format) {
			out = f.info;
			return true;
		}
	return false;
}

bool record_format_supports(const std::string &format, const std::string &video_kind)
{
	// mov_output accepts h264;hevc;prores (mp4-output.c). AV1 in MOV is not offered.
	if (encoder_options::is_av1(video_kind))
		return format == "mkv" || format == "mp4" || format == "fragmented_mp4";
	// FLV and MPEG-TS: what ffmpeg can put there without the enhanced-FLV extensions.
	if (format == "flv")
		return !encoder_options::is_av1(video_kind) && video_kind.find("hevc") == std::string::npos;
	RecordFormat f;
	return record_format_info(format, f);
}

bool record_format_takes_audio(const std::string &format, const std::string &audio_codec)
{
	if (audio_codec == "aac")
		return true;
	if (audio_codec == "opus")
		return format == "mkv" || format == "mp4" || format == "fragmented_mp4";
	if (audio_codec == "flac")
		return format == "mkv" || format == "mp4";
	if (audio_codec == "alac")
		return format == "mkv" || format == "mp4" || format == "mov";
	return (audio_codec == "pcm" || audio_codec == "pcm24" || audio_codec == "pcm32f") && (format == "mkv" || format == "mov");
}

namespace {

// The same rule as platform_adapters::protocol_of (core does not see the app).
bool is_hls(std::string server)
{
	for (char &c : server)
		c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
	return server.find(".m3u8") != std::string::npos;
}

// libobs stop code -> coarse class (obs-defs.h, 33.0.3). Only what the code itself says.
std::string error_kind_of(int code)
{
	switch (code) {
	case OBS_OUTPUT_BAD_PATH:
		return "bad_path";
	case OBS_OUTPUT_CONNECT_FAILED:
		return "connect_failed";
	case OBS_OUTPUT_INVALID_STREAM:
		return "rejected";
	case OBS_OUTPUT_DISCONNECTED:
		return "disconnected";
	case OBS_OUTPUT_UNSUPPORTED:
		return "unsupported";
	case OBS_OUTPUT_NO_SPACE:
		return "no_space";
	case OBS_OUTPUT_ENCODE_ERROR:
		return "encode_error";
	default:
		return "error";
	}
}

constexpr const char *kSignals[] = {"starting", "start", "activate", "reconnect", "reconnect_success",
				    "stopping", "stop",  "deactivate"};
// Declared only by the recording muxers / the replay buffer.
constexpr const char *kRecordSignals[] = {"file_changed"};
constexpr const char *kReplaySignals[] = {"saved"};

// Watchdog thresholds: report only, never force anything.
constexpr double kStopOverdueMs = 5000;
constexpr double kConnectOverdueMs = 15000;
constexpr double kReconnectOverdueMs = 30000;

void push_host_event(EventQueue *queue, const std::string &dest, uint64_t generation, const char *signal,
		     double value = 0.0, std::string detail = {})
{
	EngineEvent e;
	e.output = dest;
	e.signal = signal;
	e.session = generation;
	e.value = value;
	e.detail = std::move(detail);
	e.source_thread = GetCurrentThreadId();
	queue->push(std::move(e));
}

// OBS plugin error texts carry markup ("<br>"); ours are plain text.
std::string plain_text(const char *text)
{
	std::string s = text;
	for (size_t i = s.find("<br>"); i != std::string::npos; i = s.find("<br>", i))
		s.replace(i, 4, " ");
	return s;
}

} // namespace

OutputSession::OutputSession(Destination destination, EventQueue &queue, EncoderManager &encoders)
	: destination_(std::move(destination)),
	  queue_(queue),
	  encoders_(encoders),
	  worker_(destination_.id)
{
}

OutputSession::~OutputSession()
{
	worker_.shutdown();
}

void OutputSession::on_signal(void *data, calldata_t *cd)
{
	// libobs thread: copy and return immediately.
	auto *b = static_cast<SessionRuntime::Binding *>(data);
	EngineEvent e;
	e.output = b->destination;
	e.signal = b->signal;
	e.session = b->generation;
	e.source_thread = GetCurrentThreadId();
	if (std::strcmp(b->signal, "stop") == 0)
		e.code = calldata_int(cd, "code");
	if (std::strcmp(b->signal, "file_changed") == 0) {
		const char *next = calldata_string(cd, "next_file");
		e.detail = next ? next : "";
	}
	b->queue->push(std::move(e));
}

double OutputSession::ms_since(Clock::time_point t) const
{
	return std::chrono::duration<double, std::milli>(Clock::now() - t).count();
}

void OutputSession::set_state(SessionState next, const char *reason)
{
	if (state_ == next)
		return;
	host_log::info("state %s#%llu: %s -> %s (%s, %.0f ms in previous state)", destination_.id.c_str(),
		       static_cast<unsigned long long>(generation_), to_string(state_), to_string(next), reason,
		       ms_since(state_since_));
	state_ = next;
	state_since_ = Clock::now();
}

bool OutputSession::start()
{
	if (state_ != SessionState::Idle && state_ != SessionState::Failed) {
		host_log::info("start %s rejected: state is %s", destination_.id.c_str(), to_string(state_));
		return false;
	}
	if (runtime_ || releasing_) {
		host_log::info("start %s rejected: previous session still releasing", destination_.id.c_str());
		return false;
	}

	const bool record = destination_.kind == "record";
	const bool replay = destination_.kind == "replay";
	RecordFormat format{};
	if ((record || replay) && !record_format_info(destination_.record_format, format)) {
		last_error_ = "unsupported recording format";
		set_state(SessionState::Failed, "unsupported recording format");
		return false;
	}
	auto acquired = encoders_.acquire(destination_.profile, destination_.id, destination_.extra_audio_tracks);
	if (!acquired) {
		last_error_ = "encoder create failed";
		error_kind_ = "encoder";
		set_state(SessionState::Failed, "encoder create failed");
		return false;
	}

	// WHIP simulcast, as OBS builds it: layer i of n has i/n of the size and of the bitrate.
	std::vector<obs_encoder_t *> layers;
	const int total = record || replay ? 1 : destination_.simulcast_layers;
	for (int i = total - 1; i > 0; --i) {
		EncoderProfile p = destination_.profile;
		p.width = destination_.profile.width / total * i;
		p.height = destination_.profile.height / total * i;
		p.width -= p.width % 2;
		p.height -= p.height % 2;
		p.video_bitrate_kbps -= destination_.profile.video_bitrate_kbps / total * (total - i);
		auto layer = encoders_.acquire(p, layer_user(i), {});
		if (!layer) {
			release_encoders();
			last_error_ = "encoder create failed";
			error_kind_ = "encoder";
			set_state(SessionState::Failed, "encoder create failed");
			return false;
		}
		layers.push_back(layer->video);
	}

	++generation_;
	reconnect_attempt_ = 0;
	last_stop_code_ = 0;
	error_kind_.clear();
	auto rt = std::make_shared<SessionRuntime>();
	rt->generation = generation_;
	rt->video_encoder = acquired->video;
	rt->audio_encoder = acquired->audio;
	rt->extra_audio = acquired->audio_extra;
	video_shared_ = acquired->video_shared;
	audio_shared_ = acquired->audio_shared;

	const std::string base = "ms_" + destination_.id + "_" + std::to_string(generation_);
	if (record || replay) {
		OBSDataAutoRelease os = obs_data_create();
		if (*format.muxer_settings)
			obs_data_set_string(os, "muxer_settings", format.muxer_settings);
		// Following files of a split recording and saved replays are named by libobs.
		const size_t slash = destination_.record_path.find_last_of("/\\");
		if (replay || destination_.split) {
			const std::string dir = replay ? destination_.record_path : destination_.record_path.substr(0, slash);
			obs_data_set_string(os, "directory", dir.c_str());
			obs_data_set_string(os, "format", destination_.split_pattern.c_str());
			obs_data_set_string(os, "extension", format.extension + 1);
			obs_data_set_bool(os, "allow_spaces", true);
			obs_data_set_bool(os, "allow_overwrite", false);
		}
		if (replay) {
			obs_data_set_int(os, "max_time_sec", destination_.replay_seconds);
			obs_data_set_int(os, "max_size_mb", destination_.replay_mb);
		} else {
			obs_data_set_string(os, "path", destination_.record_path.c_str());
			// Always on for a split preset: "split now" works without an automatic limit too.
			obs_data_set_bool(os, "split_file", destination_.split);
			obs_data_set_int(os, "max_time_sec", destination_.split ? destination_.split_minutes * 60 : 0);
			obs_data_set_int(os, "max_size_mb", destination_.split ? destination_.split_mb : 0);
		}
		OBSOutputAutoRelease output =
			obs_output_create(replay ? "replay_buffer" : format.output_id, base.c_str(), os, nullptr);
		rt->output = output.Get();
	} else if (destination_.server.rfind("http", 0) == 0 && !is_hls(destination_.server)) {
		// WHIP: the key is the bearer token. whip_output takes Opus (the profile asks for it).
		// The plugin would send the token wherever the server redirects, so it only gets a
		// local relay address; the relay holds the token and keeps it at the typed origin.
		rt->whip = std::make_unique<WhipRelay>();
		if (!rt->whip->start(destination_.server, destination_.key)) {
			release_encoders();
			last_error_ = "output/service create failed";
			set_state(SessionState::Failed, "output create failed");
			return false;
		}
		OBSDataAutoRelease ss = obs_data_create();
		obs_data_set_string(ss, "server", rt->whip->url().c_str());
		OBSServiceAutoRelease service = obs_service_create("whip_custom", (base + "_svc").c_str(), ss, nullptr);
		OBSOutputAutoRelease output = obs_output_create("whip_output", base.c_str(), nullptr, nullptr);
		rt->service = service.Get();
		rt->output = output.Get();
	} else {
		OBSDataAutoRelease ss = obs_data_create();
		obs_data_set_string(ss, "server", destination_.server.c_str());
		obs_data_set_string(ss, "key", destination_.key.c_str());
		if (!destination_.auth_password.empty()) {
			obs_data_set_bool(ss, "use_auth", true);
			obs_data_set_string(ss, "username", destination_.auth_user.c_str());
			obs_data_set_string(ss, "password", destination_.auth_password.c_str());
		}
		OBSServiceAutoRelease service = obs_service_create("rtmp_custom", (base + "_svc").c_str(), ss, nullptr);
		OBSDataAutoRelease network = obs_data_create();
		obs_data_set_bool(network, "dyn_bitrate", destination_.dynamic_bitrate);
		obs_data_set_bool(network, "new_socket_loop_enabled", destination_.low_latency);
		obs_data_set_bool(network, "low_latency_mode_enabled", destination_.low_latency);
		if (!destination_.ip_family.empty())
			obs_data_set_string(network, "ip_family", destination_.ip_family.c_str());
		if (!destination_.bind_ip.empty())
			obs_data_set_string(network, "bind_ip", destination_.bind_ip.c_str());
		// SRT: MPEG-TS through ffmpeg; the key is the stream id.
		// RIST likewise; an http address here is an HLS upload (WHIP was taken above).
		const std::string &to = destination_.server;
		const char *id = to.rfind("srt://", 0) == 0 || to.rfind("rist://", 0) == 0 ? "ffmpeg_mpegts_muxer"
				 : to.rfind("http", 0) == 0                              ? "ffmpeg_hls_muxer"
											 : "rtmp_output";
		OBSOutputAutoRelease output = obs_output_create(id, base.c_str(), network, nullptr);
		rt->service = service.Get(); // OBSService copy adds a reference; the AutoRelease drops the creation one
		rt->output = output.Get();
	}
	if ((!record && !replay && !rt->service) || !rt->output) {
		release_encoders();
		last_error_ = "output/service create failed";
		set_state(SessionState::Failed, "output create failed");
		return false;
	}
	signal_handler_t *handler = obs_output_get_signal_handler(rt->output);
	const auto connect = [&](const char *name) {
		rt->bindings.push_back(std::make_unique<SessionRuntime::Binding>(
			SessionRuntime::Binding{&queue_, destination_.id, generation_, name}));
		rt->signals.emplace_back(handler, name, on_signal, rt->bindings.back().get());
	};
	for (const char *name : kSignals)
		connect(name);
	if (record)
		for (const char *name : kRecordSignals)
			connect(name);
	if (replay)
		for (const char *name : kReplaySignals)
			connect(name);
	obs_output_set_video_encoder(rt->output, rt->video_encoder);
	for (size_t i = 0; i < layers.size(); ++i)
		obs_output_set_video_encoder2(rt->output, layers[i], i + 1);
	obs_output_set_audio_encoder(rt->output, rt->audio_encoder, 0);
	for (size_t i = 0; i < rt->extra_audio.size(); ++i)
		obs_output_set_audio_encoder(rt->output, rt->extra_audio[i], i + 1);
	if (!record && !replay) {
		obs_output_set_service(rt->output, rt->service);
		obs_output_set_reconnect_settings(rt->output, destination_.retry_count, destination_.retry_delay_s);
		if (destination_.delay_sec > 0)
			obs_output_set_delay(rt->output, static_cast<uint32_t>(destination_.delay_sec),
					     destination_.delay_preserve ? OBS_OUTPUT_DELAY_PRESERVE : 0);
	}
	files_.clear();
	if (record)
		files_.push_back(destination_.record_path);
	last_replay_.clear();
	delay_forced_ = false;

	runtime_ = rt;
	stop_requested_ = false;
	stop_returned_ = false;
	start_requested_at_ = Clock::now();
	warned_stop_ = warned_connect_ = warned_reconnect_ = false;
	set_state(SessionState::Starting, "start requested");
	host_log::info("start %s#%llu -> %s (key not logged), video=%s audio=%s%s", destination_.id.c_str(),
		       static_cast<unsigned long long>(generation_),
		       record   ? (std::string("local recording ") + destination_.record_format).c_str()
		       : replay ? "replay buffer"
				: destination_.server.c_str(),
		       obs_encoder_get_name(rt->video_encoder), obs_encoder_get_name(rt->audio_encoder),
		       rt->extra_audio.empty() ? "" : (" +" + std::to_string(rt->extra_audio.size()) + " track(s)").c_str());

	EventQueue *q = &queue_;
	const std::string dest = destination_.id;
	worker_.post([rt, q, dest]() {
		// The "starting" signal fires synchronously inside this call.
		if (!obs_output_start(rt->output)) {
			const char *err = obs_output_get_last_error(rt->output);
			push_host_event(q, dest, rt->generation, "host.start_failed", 0.0, err ? plain_text(err) : "(no error text)");
		}
	});
	return true;
}

// libobs leaves an output in "stopping" for good when it is resumed or stopped within the video frame in
// which it was paused (the pause window of the encoders is then empty). Wait until the video has moved past
// that frame (a few frames at most; the limit only covers a stalled video thread).
// With a divided frame rate the pause boundary is on the encoder's own, longer interval, so wait longer.
// libobs takes the pause boundary from the clock, not from the last rendered frame, so a lagging render needs the
// clock waited for as well (25 ms covers one audio buffer, which must not hold both ends of the pause).
static void wait_past_pause(uint64_t paused_frame, uint64_t paused_ns, obs_encoder_t *video)
{
	if (!paused_frame)
		return;
	const uint32_t divisor = video ? std::max(obs_encoder_get_frame_rate_divisor(video), 1u) : 1u;
	const uint64_t until = paused_frame + (2 * divisor + 1) * obs_get_frame_interval_ns();
	const uint64_t until_ns = paused_ns + 3 * divisor * obs_get_frame_interval_ns() + 25000000ULL;
	const auto deadline = Clock::now() + std::chrono::milliseconds(700);
	while ((obs_get_video_frame_time() < until || os_gettime_ns() < until_ns) && Clock::now() < deadline)
		std::this_thread::sleep_for(std::chrono::milliseconds(1));
}

bool OutputSession::stop()
{
	if (state_ == SessionState::Idle || state_ == SessionState::Failed) {
		host_log::info("stop %s ignored: state is %s", destination_.id.c_str(), to_string(state_));
		return false;
	}
	if (stop_requested_) {
		if (destination_.delay_sec > 0 && !delay_forced_ && runtime_) {
			delay_forced_ = true;
			auto rt = runtime_;
			worker_.post([rt]() { obs_output_force_stop(rt->output); });
			host_log::info("stop %s: delayed stream forced to stop now", destination_.id.c_str());
			return true;
		}
		host_log::info("stop %s ignored: stop already requested (state %s)", destination_.id.c_str(),
			       to_string(state_));
		return false;
	}
	stop_requested_ = true;
	stop_requested_at_ = Clock::now();
	const SessionState from = state_;
	set_state(SessionState::Stopping, "stop requested");

	auto rt = runtime_;
	EventQueue *q = &queue_;
	const std::string dest = destination_.id;
	// Before the "start" signal the output is not "active" yet, and
	// obs_output_stop() returns without doing anything (obs-output.c:
	// `if (!active && !reconnecting) return`), so a connection that succeeds
	// later would keep streaming. obs_output_force_stop() calls the RTMP stop
	// directly, which joins the connect thread and then signals "stop".
	const bool before_active = from == SessionState::Starting || from == SessionState::Connecting;
	const bool force = destination_.use_force_stop || before_active;
	worker_.post([rt, q, dest, force, from, paused_frame = pause_frame_,
		      paused_ns = pause_ns_]() {
		wait_past_pause(paused_frame, paused_ns, rt->video_encoder); // obs_output_stop resumes a paused output itself
		const auto t0 = Clock::now();
		if (force)
			obs_output_force_stop(rt->output);
		else
			obs_output_stop(rt->output);
		const double ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
		host_log::info("%s(%s#%llu) returned after %.1f ms (state was %s)",
			       force ? "obs_output_force_stop" : "obs_output_stop", dest.c_str(),
			       static_cast<unsigned long long>(rt->generation), ms, to_string(from));
		push_host_event(q, dest, rt->generation, "host.stop_returned", ms);
	});
	return true;
}

void OutputSession::handle(const EngineEvent &e)
{
	if (e.signal == "host.released") {
		releasing_ = false;
		host_log::info("session %s#%llu released by worker", destination_.id.c_str(),
			       static_cast<unsigned long long>(e.session));
		return;
	}
	if (e.session != generation_) {
		host_log::info("stale event dropped: %s.%s from session #%llu (current #%llu)", e.output.c_str(),
			       e.signal.c_str(), static_cast<unsigned long long>(e.session),
			       static_cast<unsigned long long>(generation_));
		return;
	}
	if (!runtime_) {
		host_log::info("late event ignored: %s#%llu.%s arrived after the session was finalized", e.output.c_str(),
			       static_cast<unsigned long long>(e.session), e.signal.c_str());
		return;
	}
	host_log::info("signal %s#%llu.%s%s (thread %lu)", e.output.c_str(), static_cast<unsigned long long>(e.session),
		       e.signal.c_str(), e.signal == "stop" ? (" code=" + std::to_string(e.code)).c_str() : "",
		       e.source_thread);

	obs_output_t *o = runtime_->output;
	const std::string &s = e.signal;
	if (s == "starting") {
		if (state_ == SessionState::Starting)
			set_state(SessionState::Connecting, "starting signal");
	} else if (s == "start") {
		last_connect_ms_ = ms_since(start_requested_at_);
		// An encoder that has had no frame yet has no frame grid, and a pause taken then never ends: the first
		// pause waits from here as a resume waits from its pause.
		pause_frame_ = obs_get_video_frame_time();
		pause_ns_ = os_gettime_ns();
		if (streaming_since_ == Clock::time_point{})
			streaming_since_ = Clock::now();
		if (!stop_requested_)
			set_state(SessionState::Streaming, "start signal");
	} else if (s == "reconnect") {
		++reconnect_attempt_; // libobs emits this once per attempt
		if (state_ == SessionState::Streaming) {
			bytes_at_disconnect_ = obs_output_get_total_bytes(o);
			++reconnects_;
		}
		if (!stop_requested_)
			set_state(SessionState::Reconnecting, "reconnect signal");
	} else if (s == "reconnect_success") {
		reconnect_attempt_ = 0;
		bytes_before_reconnects_ += bytes_at_disconnect_;
		bytes_at_disconnect_ = 0;
		if (!stop_requested_)
			set_state(SessionState::Streaming, "reconnect_success");
	} else if (s == "file_changed") {
		if (!e.detail.empty()) {
			destination_.record_path = e.detail;
			files_.push_back(e.detail);
			host_log::info("%s: recording continues in a new file (%zu so far)", destination_.id.c_str(),
				       files_.size());
		}
	} else if (s == "saved") {
		calldata_t cd = {0};
		if (proc_handler_call(obs_output_get_proc_handler(o), "get_last_replay", &cd)) {
			const char *path = calldata_string(&cd, "path");
			last_replay_ = path ? path : "";
			++replays_saved_;
		}
		calldata_free(&cd);
	} else if (s == "stopping") {
		set_state(SessionState::Stopping, "stopping signal");
	} else if (s == "stop") {
		if (e.code == OBS_OUTPUT_SUCCESS) {
			set_state(SessionState::Idle, "stop code 0");
		} else {
			const char *err = obs_output_get_last_error(o);
			last_stop_code_ = static_cast<int>(e.code);
			error_kind_ = error_kind_of(last_stop_code_);
			last_error_ = "code " + std::to_string(e.code) + (err ? ": " + plain_text(err) : "");
			host_log::error("%s stopped with %s", destination_.id.c_str(), last_error_.c_str());
			set_state(SessionState::Failed, "stop with error code");
		}
	} else if (s == "host.start_failed") {
		last_error_ = e.detail;
		error_kind_ = "start_failed";
		host_log::error("%s obs_output_start returned false: %s", destination_.id.c_str(), e.detail.c_str());
		set_state(SessionState::Failed, "obs_output_start returned false");
	} else if (s == "host.stop_returned") {
		stop_returned_ = true;
		last_stop_ms_ = e.value;
	}
	try_finalize();
}

void OutputSession::try_finalize()
{
	if (!runtime_)
		return;
	if (state_ != SessionState::Idle && state_ != SessionState::Failed)
		return;
	if (stop_requested_ && !stop_returned_)
		return; // obs_output_stop is still running on the worker

	// Hand the last references to the worker: signals disconnect first, then
	// output/service/encoders are released off the main thread.
	auto rt = std::move(runtime_);
	releasing_ = true;
	release_encoders();
	streaming_since_ = {};
	EventQueue *q = &queue_;
	const std::string dest = destination_.id;
	worker_.post([rt = std::move(rt), q, dest]() mutable {
		const uint64_t generation = rt->generation;
		rt->signals.clear();
		rt.reset();
		push_host_event(q, dest, generation, "host.released");
	});
}

bool OutputSession::settled() const
{
	return (state_ == SessionState::Idle || state_ == SessionState::Failed) && !runtime_ && !releasing_;
}

void OutputSession::watchdog(Clock::time_point now)
{
	const auto since = [now](Clock::time_point t) { return std::chrono::duration<double, std::milli>(now - t).count(); };
	if (state_ == SessionState::Stopping && !warned_stop_ && since(stop_requested_at_) > kStopOverdueMs) {
		warned_stop_ = true;
		host_log::info("WATCHDOG %s#%llu: stop overdue (%.0f ms, worker pending tasks %zu)", destination_.id.c_str(),
			       static_cast<unsigned long long>(generation_), since(stop_requested_at_), worker_.pending());
	}
	if ((state_ == SessionState::Starting || state_ == SessionState::Connecting) && !warned_connect_ &&
	    since(start_requested_at_) > kConnectOverdueMs) {
		warned_connect_ = true;
		host_log::info("WATCHDOG %s#%llu: connect overdue (%.0f ms)", destination_.id.c_str(),
			       static_cast<unsigned long long>(generation_), since(start_requested_at_));
	}
	if (state_ == SessionState::Reconnecting && !warned_reconnect_ && since(state_since_) > kReconnectOverdueMs) {
		warned_reconnect_ = true;
		host_log::info("WATCHDOG %s#%llu: reconnecting for %.0f ms", destination_.id.c_str(),
			       static_cast<unsigned long long>(generation_), since(state_since_));
	}
}

OutputSession::Stats OutputSession::stats()
{
	Stats s;
	s.id = destination_.id;
	s.name = destination_.name;
	s.kind = destination_.kind;
	s.session = generation_;
	s.state = state_;
	s.state_elapsed_s = state_since_ == Clock::time_point{} ? 0.0 : ms_since(state_since_) / 1000.0;
	if (runtime_) {
		obs_output_t *o = runtime_->output;
		s.bytes_current = obs_output_get_total_bytes(o);
		s.frames = obs_output_get_total_frames(o);
		s.dropped = obs_output_get_frames_dropped(o);
		s.congestion = obs_output_get_congestion(o);
		s.connect_ms_libobs = obs_output_get_connect_time_ms(o);
		s.video_encoder = obs_encoder_get_name(runtime_->video_encoder);
	}
	s.bytes_total = bytes_before_reconnects_ + (state_ == SessionState::Reconnecting ? bytes_at_disconnect_ : s.bytes_current);

	const auto now = Clock::now();
	if (last_stats_at_ != Clock::time_point{} && s.bytes_total >= last_stats_bytes_) {
		const double secs = std::chrono::duration<double>(now - last_stats_at_).count();
		if (secs > 0)
			s.kbps_interval = (s.bytes_total - last_stats_bytes_) * 8.0 / 1000.0 / secs;
	}
	last_stats_bytes_ = s.bytes_total;
	last_stats_at_ = now;
	s.uptime_s = streaming_since_ == Clock::time_point{} ? 0.0
							     : std::chrono::duration<double>(now - streaming_since_).count();
	s.reconnects = reconnects_;
	s.start_to_streaming_ms = last_connect_ms_;
	s.last_stop_ms = last_stop_ms_;
	s.video_shared = video_shared_;
	s.audio_shared = audio_shared_;
	s.last_error = last_error_;
	s.reconnect_attempt = state_ == SessionState::Reconnecting ? reconnect_attempt_ : 0;
	s.retry_max = destination_.retry_count;
	s.stop_code = last_stop_code_;
	s.error_kind = error_kind_;
	return s;
}

std::string OutputSession::stats_json()
{
	const Stats s = stats();
	char buf[1024];
	std::snprintf(buf, sizeof(buf),
		      "{\"id\":\"%s\",\"session\":%llu,\"state\":\"%s\",\"state_elapsed_s\":%.1f,\"uptime_s\":%.1f,"
		      "\"bytes_total\":%llu,\"bytes_current_connection\":%llu,\"kbps_interval\":%.0f,"
		      "\"frames_current_connection\":%d,\"dropped_frames\":%d,\"congestion\":%.3f,"
		      "\"reconnects\":%d,\"connect_time_ms_libobs\":%d,\"start_to_streaming_ms\":%.0f,"
		      "\"last_stop_ms\":%.1f,\"video_shared\":%s,\"audio_shared\":%s,\"last_error\":\"%s\"}",
		      s.id.c_str(), static_cast<unsigned long long>(s.session), to_string(s.state), s.state_elapsed_s,
		      s.uptime_s, static_cast<unsigned long long>(s.bytes_total),
		      static_cast<unsigned long long>(s.bytes_current), s.kbps_interval, s.frames, s.dropped, s.congestion,
		      s.reconnects, s.connect_ms_libobs, s.start_to_streaming_ms, s.last_stop_ms,
		      s.video_shared ? "true" : "false", s.audio_shared ? "true" : "false", s.last_error.c_str());
	return buf;
}

bool OutputSession::set_record_path(const std::string &path, const std::string &split_pattern)
{
	if (!settled() || (destination_.kind != "record" && destination_.kind != "replay"))
		return false;
	destination_.record_path = path;
	destination_.split_pattern = split_pattern;
	return true;
}

bool OutputSession::can_pause() const
{
	// A paused output pauses its encoders, so they must not feed a stream now. A stream started during the
	// pause gets its own (EncoderManager); the replay buffer may share and stands still during the pause.
	if (destination_.kind != "record" || !runtime_ ||
	    state_ != SessionState::Streaming)
		return false;
	const std::set<std::string> allowed = {destination_.id, "REPLAY"};
	return encoders_.only_used_by(runtime_->video_encoder, allowed) &&
	       encoders_.only_used_by(runtime_->audio_encoder, allowed) && obs_output_can_pause(runtime_->output);
}

bool OutputSession::paused() const
{
	return runtime_ && obs_output_paused(runtime_->output);
}

bool OutputSession::encoder_paused() const
{
	return runtime_ && runtime_->video_encoder && obs_encoder_paused(runtime_->video_encoder);
}

bool OutputSession::set_paused(bool paused)
{
	if (!runtime_ || (paused && !can_pause()) || (!paused && !this->paused()))
		return false;
	wait_past_pause(pause_frame_, pause_ns_, runtime_->video_encoder);
	const bool ok = obs_output_pause(runtime_->output, paused);
	if (ok && paused) {
		pause_frame_ = obs_get_video_frame_time();
		pause_ns_ = os_gettime_ns();
	}
	return ok;
}

bool OutputSession::split_now()
{
	if (!runtime_ || destination_.kind != "record" || !destination_.split || state_ != SessionState::Streaming)
		return false;
	calldata_t cd = {0};
	const bool ok = proc_handler_call(obs_output_get_proc_handler(runtime_->output), "split_file", &cd) &&
			calldata_bool(&cd, "split_file_enabled");
	calldata_free(&cd);
	return ok;
}

// Chapter markers exist in the hybrid MP4/MOV writers only.
std::string OutputSession::layer_user(int layer) const
{
	return destination_.id + "#" + std::to_string(layer);
}

void OutputSession::release_encoders()
{
	encoders_.release(destination_.id);
	for (int i = 1; i < destination_.simulcast_layers; ++i)
		encoders_.release(layer_user(i));
}

bool OutputSession::add_chapter(const std::string &name)
{
	if (!runtime_ || destination_.kind != "record" || state_ != SessionState::Streaming ||
	    (destination_.record_format != "mp4" && destination_.record_format != "mov"))
		return false;
	calldata_t cd = {0};
	calldata_set_string(&cd, "chapter_name", name.c_str());
	const bool ok = proc_handler_call(obs_output_get_proc_handler(runtime_->output), "add_chapter", &cd);
	calldata_free(&cd);
	return ok;
}

bool OutputSession::save_replay()
{
	if (!runtime_ || destination_.kind != "replay" || state_ != SessionState::Streaming)
		return false;
	// libobs overwrites an existing replay file and names it by the second: every save after the first of
	// this run gets a number (libobs reads the format when it writes the file).
	static std::atomic<unsigned> saves{0};
	if (const unsigned n = saves++) {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "format", (destination_.split_pattern + "-" + std::to_string(n + 1)).c_str());
		obs_output_update(runtime_->output, s);
	}
	calldata_t cd = {0};
	const bool ok = proc_handler_call(obs_output_get_proc_handler(runtime_->output), "save", &cd);
	calldata_free(&cd);
	return ok;
}
