// multistream-host: Phase 3 technology-validation program.
// Streams one libobs scene to several RTMP destinations at once with
// independent per-destination control, shared or separate encoders and fault
// isolation. Results are logged with a "[HOST]" prefix for the test scripts.
//
// Run with the working directory set to <runtime>\bin\64bit (libobs resolves
// ../../data/libobs and ../../core/<module> relative to it).

#include "control_panel.hpp"
#include "diag_allocs.hpp"
#include "diag_handles.hpp"
#include "encoder_manager.hpp"
#include "event_queue.hpp"
#include "host_log.hpp"
#include "multistream_controller.hpp"
#include "obs_runtime.hpp"
#include "preview_window.hpp"
#include "scene_builder.hpp"
#include "serial_worker.hpp"

#include <obs.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <map>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace {

struct Options {
	std::string scenario = "shared";
	std::string assets = "../../assets";
	std::string log;
	std::string module_config = "../../config/multistream-host";
	std::string server_a = "rtmp://127.0.0.1:1935/live";
	std::string server_b = "rtmp://127.0.0.1:1936/live";
	std::string server_c = "rtmp://127.0.0.1:1937/live";
	std::string server_proxy = "rtmp://127.0.0.1:19350/live"; // stall proxy in front of server A
	std::string server_dead = "rtmp://127.0.0.1:1938/live";   // nothing listens here
	std::string server_hang = "rtmp://127.0.0.1:19360/live";  // blackhole listener (accepts, never answers)
	std::string modules = "image-source,nv-filters,obs-ffmpeg,obs-filters,obs-nvenc,obs-outputs,obs-qsv11,"
			      "obs-text,obs-transitions,obs-x264,rtmp-services,text-freetype2,win-capture,win-dshow,"
			      "win-wasapi";
	int duration = 30;
	int minutes = 10;
	int repeat = 1;
	int sessions = 6;
	int react_after_s = 5;
	bool preview = false;
	bool force_stop = false;
	bool panel = false; // interactive: Win32 control panel with buttons (direct-run aid)
	// "independent" scenario: profile of destination B
	std::string b_kind = "nvenc";
	int b_width = 1280;
	int b_height = 720;
	int b_divisor = 2;
	int b_bitrate = 3000;
	bool b_cpu_scale = false; // reproduce the NVENC + CPU scaling finding
	// Phase 3.1 diagnostics (not product features)
	bool track_allocs = false;    // record obs.dll allocations, print the ones alive at shutdown
	bool handle_lifetime = false; // handle diff from process start to after obs_shutdown
	std::string experiments;      // handle-probe: comma list (E0..E10), empty = all
	int early_stop_ms = 300;      // early-disconnect: stop this long after Streaming
};

Options parse(int argc, char **argv)
{
	Options o;
	std::map<std::string, std::string *> strings = {
		{"--scenario", &o.scenario},       {"--assets", &o.assets},         {"--log", &o.log},
		{"--module-config", &o.module_config}, {"--server-a", &o.server_a}, {"--server-b", &o.server_b},
		{"--server-c", &o.server_c},       {"--server-proxy", &o.server_proxy}, {"--server-dead", &o.server_dead},
		{"--server-hang", &o.server_hang}, {"--modules", &o.modules},     {"--b-kind", &o.b_kind},
		{"--experiments", &o.experiments}};
	std::map<std::string, int *> ints = {{"--duration", &o.duration}, {"--minutes", &o.minutes},
					     {"--repeat", &o.repeat},     {"--sessions", &o.sessions},
					     {"--react-after", &o.react_after_s}, {"--b-width", &o.b_width},
					     {"--b-height", &o.b_height}, {"--b-divisor", &o.b_divisor},
					     {"--b-bitrate", &o.b_bitrate}, {"--early-stop-ms", &o.early_stop_ms}};
	std::map<std::string, bool *> flags = {{"--preview", &o.preview}, {"--force-stop", &o.force_stop},
					       {"--b-cpu-scale", &o.b_cpu_scale}, {"--track-allocs", &o.track_allocs},
					       {"--handle-lifetime", &o.handle_lifetime}, {"--panel", &o.panel}};
	for (int i = 1; i < argc; ++i) {
		const std::string a = argv[i];
		if (strings.count(a) && i + 1 < argc)
			*strings[a] = argv[++i];
		else if (ints.count(a) && i + 1 < argc)
			*ints[a] = std::atoi(argv[++i]);
		else if (flags.count(a))
			*flags[a] = true;
		else
			host_log::error("unknown argument: %s", a.c_str());
	}
	return o;
}

EncoderProfile profile_1080p60()
{
	return EncoderProfile{}; // nvenc 1920x1080, canvas fps (60), 6000 kbps, CBR, keyint 2 s, p5, AAC 160
}

EncoderProfile profile_720p30()
{
	EncoderProfile p;
	p.width = 1280;
	p.height = 720;
	p.fps_divisor = 2; // 60 / 2 = 30 fps
	p.video_bitrate_kbps = 3000;
	return p;
}

// Member order matters: destroyed in reverse, so the libobs runtime goes last.
class App {
public:
	explicit App(Options o)
		: opt_(std::move(o)),
		  queue_(GetCurrentThreadId()),
		  scenes_(opt_.assets),
		  multi_(queue_, encoders_)
	{
	}
	int run();

private:
	Destination dest(const std::string &id, const std::string &server, const EncoderProfile &profile) const
	{
		Destination d;
		d.id = id;
		d.name = "Destination " + id;
		d.server = server;
		d.key = "bs-ms-" + id; // fake key for the local test server
		d.profile = profile;
		d.use_force_stop = opt_.force_stop && id == "A";
		return d;
	}

	bool pump_until(const std::function<bool()> &done, int timeout_ms);
	void pump_for(int ms) { pump_until([] { return false; }, ms); }
	bool wait_state(const std::string &id, SessionState s, int timeout_ms)
	{
		const bool ok = pump_until([&] { return multi_.state(id) == s; }, timeout_ms);
		if (!ok)
			host_log::error("timeout waiting for %s to reach %s (now %s)", id.c_str(), to_string(s),
					to_string(multi_.state(id)));
		return ok;
	}
	bool wait_settled(const std::string &id, int timeout_ms)
	{
		return pump_until([&] { return multi_.settled(id); }, timeout_ms);
	}
	void run_with_stats(int seconds, int every_s);
	void reset_gap() { max_gap_ms_ = 0.0; }
	void ready(const char *what) { host_log::info("READY %s", what); }
	void handle_console(const std::string &line);
	int teardown(bool ok);

	int scenario_shared();
	int scenario_independent();
	int scenario_individual();
	int scenario_add_remove();
	int scenario_cycle_all();
	int scenario_outage();
	int scenario_blackhole();
	int scenario_stall();
	int scenario_partial();
	int scenario_races();
	int scenario_exit_fault();
	int scenario_endurance();
	int scenario_sessions();
	int scenario_interactive();
	std::string status_table();
	int scenario_idle();
	int scenario_handle_probe();
	int scenario_early_disconnect();

	Options opt_;
	ObsRuntime runtime_;
	EventQueue queue_;
	SceneBuilder scenes_;
	EncoderManager encoders_;
	MultistreamController multi_;
	PreviewWindow preview_;
	ControlPanel panel_;

	Clock::time_point started_at_ = Clock::now();
	Clock::time_point last_tick_{};
	Clock::time_point last_iteration_{};
	double max_gap_ms_ = 0.0;      // longest main-loop stall since reset_gap()
	double max_gap_total_ms_ = 0.0; // longest over the whole run
	bool quit_ = false;
	std::atomic<bool> console_stop_{false};
};

bool App::pump_until(const std::function<bool()> &done, int timeout_ms)
{
	const auto deadline = Clock::now() + std::chrono::milliseconds(timeout_ms);
	while (true) {
		const auto now = Clock::now();
		if (last_iteration_ != Clock::time_point{}) {
			const double gap = std::chrono::duration<double, std::milli>(now - last_iteration_).count();
			max_gap_ms_ = std::max(max_gap_ms_, gap);
			max_gap_total_ms_ = std::max(max_gap_total_ms_, gap);
		}
		last_iteration_ = now;

		MSG msg;
		while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
			if (msg.hwnd == nullptr && msg.message == EventQueue::kWakeMessage)
				continue;
			TranslateMessage(&msg);
			DispatchMessageW(&msg);
		}
		while (auto e = queue_.pop()) {
			if (e->output == "console")
				handle_console(e->detail);
			else
				multi_.handle(*e);
		}
		if (now - last_tick_ > std::chrono::milliseconds(100)) {
			last_tick_ = now;
			multi_.tick();
			scenes_.animate(std::chrono::duration<double>(now - started_at_).count());
		}
		if (done())
			return true;
		if (Clock::now() >= deadline)
			return false;
		MsgWaitForMultipleObjects(0, nullptr, FALSE, 20, QS_ALLINPUT);
	}
}

void App::run_with_stats(int seconds, int every_s)
{
	for (int t = 0; t < seconds; t += every_s) {
		pump_for(std::min(every_s, seconds - t) * 1000);
		multi_.log_stats();
	}
}

int App::teardown(bool ok)
{
	host_log::info("teardown begin");
	const auto t0 = Clock::now();
	console_stop_ = true;
	multi_.stop_all();
	const bool settled = pump_until([this] { return multi_.all_settled(); }, 45000);
	if (!settled)
		host_log::error("not all destinations settled within 45 s");
	const double settle_ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
	multi_.shutdown(); // joins workers
	encoders_.log_state("before release_all");
	encoders_.release_all();
	preview_.destroy_display();
	scenes_.release_all();
	int rounds = 0;
	while (obs_wait_for_destroy_queue())
		++rounds;
	queue_.close();
	const long leaks = runtime_.shutdown();
	if (opt_.track_allocs)
		diag::alloc_tracker_report("after obs_shutdown");
	preview_.destroy_window();
	const double ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
	host_log::info("teardown done in %.0f ms (outputs settled in %.0f ms, destroy rounds %d)", ms, settle_ms, rounds);
	host_log::info("main loop max gap over run: %.0f ms", max_gap_total_ms_);
	ok = ok && settled;
	host_log::info("RESULT %s scenario=%s bnum_allocs=%ld", ok ? "ok" : "fail", opt_.scenario.c_str(), leaks);
	return ok ? 0 : 1;
}

int App::scenario_shared()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	bool ok = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000);
	ok = ok && multi_.start("B") && wait_state("B", SessionState::Streaming, 15000);
	auto *a = multi_.session("A");
	auto *b = multi_.session("B");
	const bool same_video = a && b && a->video_encoder() && a->video_encoder() == b->video_encoder();
	const bool same_audio = a && b && a->audio_encoder() && a->audio_encoder() == b->audio_encoder();
	host_log::info("SHARED video_encoder_same=%s audio_encoder_same=%s users=%zu", same_video ? "true" : "false",
		       same_audio ? "true" : "false", a ? encoders_.users_of(a->video_encoder()) : 0);
	encoders_.log_state("both streaming");
	ready("shared");
	run_with_stats(opt_.duration, 5);
	return teardown(ok && same_video && same_audio);
}

int App::scenario_independent()
{
	EncoderProfile pb;
	pb.video_kind = opt_.b_kind;
	pb.width = static_cast<uint32_t>(opt_.b_width);
	pb.height = static_cast<uint32_t>(opt_.b_height);
	pb.fps_divisor = static_cast<uint32_t>(opt_.b_divisor);
	pb.video_bitrate_kbps = opt_.b_bitrate;
	pb.gpu_scale = !opt_.b_cpu_scale;
	host_log::info("INDEPENDENT B profile %s", pb.video_key().c_str());
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, pb));
	multi_.start_all();
	bool ok = wait_state("A", SessionState::Streaming, 15000) && wait_state("B", SessionState::Streaming, 15000);
	auto *a = multi_.session("A");
	auto *b = multi_.session("B");
	if (a && b && a->video_encoder() && b->video_encoder()) {
		host_log::info("INDEPENDENT A video=%s %ux%u div=%u | B video=%s %ux%u div=%u | audio_same=%s",
			       obs_encoder_get_name(a->video_encoder()), obs_encoder_get_width(a->video_encoder()),
			       obs_encoder_get_height(a->video_encoder()),
			       obs_encoder_get_frame_rate_divisor(a->video_encoder()),
			       obs_encoder_get_name(b->video_encoder()), obs_encoder_get_width(b->video_encoder()),
			       obs_encoder_get_height(b->video_encoder()),
			       obs_encoder_get_frame_rate_divisor(b->video_encoder()),
			       a->audio_encoder() == b->audio_encoder() ? "true" : "false");
		ok = ok && a->video_encoder() != b->video_encoder();
	}
	encoders_.log_state("both streaming");
	ready("independent");
	run_with_stats(opt_.duration, 5);
	return teardown(ok);
}

int App::scenario_individual()
{
	// Phase 3 spec section 8: shared encoder, independent start/stop.
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	bool ok = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000);
	ok = ok && multi_.start("B") && wait_state("B", SessionState::Streaming, 15000);
	encoders_.log_state("step 3: A and B streaming");
	ready("individual");
	pump_for(8000);
	for (int i = 0; i < opt_.repeat && ok; ++i) {
		host_log::info("individual cycle %d/%d", i + 1, opt_.repeat);
		ok = multi_.stop("A") && wait_settled("A", 45000);
		encoders_.log_state("step 4: A stopped");
		multi_.log_stats();
		pump_for(8000); // B alone on the shared encoder
		ok = ok && multi_.start("A") && wait_state("A", SessionState::Streaming, 15000);
		encoders_.log_state("step 6: A restarted");
		pump_for(5000);
		ok = ok && multi_.stop("B") && wait_settled("B", 45000);
		encoders_.log_state("step 7: B stopped");
		multi_.log_stats();
		pump_for(8000); // A alone
		ok = ok && multi_.start("B") && wait_state("B", SessionState::Streaming, 15000);
		encoders_.log_state("B restarted");
		pump_for(5000);
		host_log::info("individual cycle %d result: %s", i + 1, ok ? "ok" : "fail");
	}
	multi_.stop_all();
	ok = ok && pump_until([this] { return multi_.all_settled(); }, 45000);
	encoders_.log_state("step 9: all stopped");
	return teardown(ok);
}

int App::scenario_add_remove()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	bool ok = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000);
	ready("add-remove");
	pump_for(5000);
	for (int i = 0; i < opt_.repeat && ok; ++i) {
		// Alternate shared and independent profiles so encoder creation/release is exercised.
		const bool independent = i % 2 == 1;
		ok = multi_.add(dest("C", opt_.server_c, independent ? profile_720p30() : profile_1080p60()));
		ok = ok && multi_.start("C") && wait_state("C", SessionState::Streaming, 15000);
		encoders_.log_state(independent ? "C added (independent)" : "C added (shared)");
		pump_for(5000);
		multi_.log_stats();
		ok = ok && multi_.remove("C") && pump_until([this] { return !multi_.has("C"); }, 45000);
		encoders_.log_state("C removed");
		host_log::info("add-remove cycle %d/%d: %s", i + 1, opt_.repeat, ok ? "ok" : "fail");
		pump_for(2000);
	}
	multi_.log_stats();
	return teardown(ok);
}

int App::scenario_cycle_all()
{
	// start_all / stop_all repeatedly; --b-* options pick B's profile
	// (default 720p30 = independent encoder; --b-width 1920 --b-height 1080 --b-divisor 1 --b-bitrate 6000 = shared).
	EncoderProfile pb;
	pb.width = static_cast<uint32_t>(opt_.b_width);
	pb.height = static_cast<uint32_t>(opt_.b_height);
	pb.fps_divisor = static_cast<uint32_t>(opt_.b_divisor);
	pb.video_bitrate_kbps = opt_.b_bitrate;
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, pb));
	bool ok = true;
	for (int i = 0; i < opt_.repeat && ok; ++i) {
		multi_.start_all();
		ok = wait_state("A", SessionState::Streaming, 15000) && wait_state("B", SessionState::Streaming, 15000);
		pump_for(4000);
		multi_.stop_all();
		ok = ok && pump_until([this] { return multi_.all_settled(); }, 45000);
		host_log::info("cycle-all %d/%d: %s (video encoders alive in manager: %zu)", i + 1, opt_.repeat,
			       ok ? "ok" : "fail", encoders_.video_encoder_count());
	}
	return teardown(ok);
}

int App::scenario_outage()
{
	// The script stops/restarts server A (possibly several times); this only observes.
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	multi_.start_all();
	bool ok = wait_state("A", SessionState::Streaming, 15000) && wait_state("B", SessionState::Streaming, 15000);
	ready("outage");
	run_with_stats(opt_.duration, 5);
	return teardown(ok);
}

int App::scenario_blackhole()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	multi_.add(dest("C", opt_.server_c, profile_1080p60()));
	multi_.add(dest("X", opt_.server_hang, profile_1080p60()));
	bool ok = multi_.start("A") && multi_.start("B") && wait_state("A", SessionState::Streaming, 15000) &&
		  wait_state("B", SessionState::Streaming, 15000);

	// Part 1: stop while the initial connect hangs (blackhole on X).
	ok = ok && multi_.start("X") && wait_state("X", SessionState::Connecting, 5000);
	pump_for(3000);
	host_log::info("BLACKHOLE part1: stopping X while Connecting");
	multi_.stop("X");
	reset_gap();

	ready("blackhole"); // script: kill server A, start a blackhole on its port
	ok = ok && wait_state("A", SessionState::Reconnecting, 30000);
	pump_for(opt_.react_after_s * 1000);
	host_log::info("BLACKHOLE part2: stopping A while Reconnecting (reconnect attempt hangs)");
	const auto stop_a_at = Clock::now();
	multi_.stop("A");
	pump_for(1000);

	// While A's stop is blocked on its worker: control B and C.
	const auto t_b = Clock::now();
	const bool b_stopped = multi_.stop("B") && wait_settled("B", 10000);
	const double b_stop_ms = std::chrono::duration<double, std::milli>(Clock::now() - t_b).count();
	const auto t_b2 = Clock::now();
	const bool b_restarted = multi_.start("B") && wait_state("B", SessionState::Streaming, 15000);
	const double b_start_ms = std::chrono::duration<double, std::milli>(Clock::now() - t_b2).count();
	const auto t_c = Clock::now();
	const bool c_started = multi_.start("C") && wait_state("C", SessionState::Streaming, 15000);
	const double c_start_ms = std::chrono::duration<double, std::milli>(Clock::now() - t_c).count();
	const bool a_still_stopping = multi_.state("A") == SessionState::Stopping || !multi_.settled("A");
	host_log::info("BLACKHOLE control while A blocked: B stop %s in %.0f ms, B restart %s in %.0f ms, C start %s in "
		       "%.0f ms, A still not settled=%s, main loop max gap %.0f ms",
		       b_stopped ? "ok" : "FAIL", b_stop_ms, b_restarted ? "ok" : "FAIL", b_start_ms,
		       c_started ? "ok" : "FAIL", c_start_ms, a_still_stopping ? "true" : "false", max_gap_ms_);

	const bool a_settled = wait_settled("A", 45000);
	const bool x_settled = wait_settled("X", 45000);
	host_log::info("BLACKHOLE A settled=%s after %.0f ms from stop request; X settled=%s; main loop max gap %.0f ms",
		       a_settled ? "true" : "false",
		       std::chrono::duration<double, std::milli>(Clock::now() - stop_a_at).count(),
		       x_settled ? "true" : "false", max_gap_ms_);
	multi_.log_stats();
	return teardown(ok && b_stopped && b_restarted && c_started && a_settled && x_settled);
}

int App::scenario_stall()
{
	// A goes through a TCP proxy that the script freezes (connection stays
	// open, no data flows); B is direct.
	multi_.add(dest("A", opt_.server_proxy, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	multi_.start_all();
	bool ok = wait_state("A", SessionState::Streaming, 15000) && wait_state("B", SessionState::Streaming, 15000);
	ready("stall");
	run_with_stats(opt_.duration / 2, 2);
	host_log::info("STALL: stopping A (state %s)", to_string(multi_.state("A")));
	reset_gap();
	const auto t0 = Clock::now();
	multi_.stop("A");
	const bool a_settled = wait_settled("A", 45000);
	host_log::info("STALL: A settled=%s in %.0f ms, B state %s, main loop max gap %.0f ms", a_settled ? "true" : "false",
		       std::chrono::duration<double, std::milli>(Clock::now() - t0).count(), to_string(multi_.state("B")),
		       max_gap_ms_);
	run_with_stats(opt_.duration / 2, 2);
	return teardown(ok && a_settled);
}

int App::scenario_partial()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_dead, profile_1080p60()));
	multi_.add(dest("C", opt_.server_c, profile_720p30()));
	const auto requested = multi_.start_all();
	pump_until([this] { return multi_.state("A") == SessionState::Streaming && multi_.state("C") == SessionState::Streaming &&
				  multi_.state("B") == SessionState::Failed; },
		   20000);
	std::string summary;
	for (const auto &id : multi_.ids())
		summary += id + "=" + to_string(multi_.state(id)) + " ";
	host_log::info("PARTIAL start_all result: %s", summary.c_str());
	const bool ok = multi_.state("A") == SessionState::Streaming && multi_.state("C") == SessionState::Streaming &&
			multi_.state("B") == SessionState::Failed;
	ready("partial");
	run_with_stats(opt_.duration, 5);
	// Duplicate requests
	multi_.start("A");
	multi_.stop("B");
	return teardown(ok);
}

int App::scenario_races()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("D", opt_.server_dead, profile_1080p60()));
	bool ok = true;

	host_log::info("RACE 1: stop immediately after start (Starting -> stop)");
	multi_.start("A");
	multi_.stop("A");
	ok = wait_settled("A", 45000) && ok;
	host_log::info("RACE 1 result: state %s", to_string(multi_.state("A")));

	host_log::info("RACE 2: duplicate stop on Idle");
	ok = !multi_.stop("A") && ok;

	host_log::info("RACE 3: start, stop, immediate restart (rejected while stopping), restart after settle");
	ok = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000) && ok;
	multi_.stop("A");
	const bool restart_while_stopping = multi_.start("A");
	host_log::info("RACE 3 restart while stopping accepted=%s", restart_while_stopping ? "true" : "false");
	ok = !restart_while_stopping && ok;
	multi_.stop("A"); // duplicate stop while stopping
	ok = wait_settled("A", 45000) && ok;
	ok = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000) && ok;
	host_log::info("RACE 3 new session generation %llu streaming", static_cast<unsigned long long>(multi_.session("A")->generation()));

	host_log::info("RACE 4: duplicate start while streaming");
	ok = !multi_.start("A") && ok;

	host_log::info("RACE 5: Failed -> Starting on a dead server, twice");
	for (int i = 0; i < 2; ++i) {
		multi_.start("D");
		ok = pump_until([this] { return multi_.state("D") == SessionState::Failed && multi_.settled("D"); }, 20000) && ok;
		host_log::info("RACE 5 attempt %d: state %s", i + 1, to_string(multi_.state("D")));
	}
	host_log::info("RACE 6: rapid stop/start cycles on A");
	for (int i = 0; i < 5; ++i) {
		multi_.stop("A");
		ok = wait_settled("A", 45000) && ok;
		ok = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000) && ok;
	}
	multi_.log_stats();
	return teardown(ok);
}

int App::scenario_exit_fault()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	multi_.start_all();
	bool ok = wait_state("A", SessionState::Streaming, 15000) && wait_state("B", SessionState::Streaming, 15000);
	ready("exit-fault"); // script: kill server A, start a blackhole on its port
	ok = ok && wait_state("A", SessionState::Reconnecting, 30000);
	pump_for(opt_.react_after_s * 1000);
	host_log::info("EXIT-FAULT: requesting full shutdown while A is %s", to_string(multi_.state("A")));
	return teardown(ok);
}

int App::scenario_endurance()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	multi_.add(dest("C", opt_.server_c, profile_720p30()));
	multi_.start_all();
	bool ok = wait_state("A", SessionState::Streaming, 15000) && wait_state("B", SessionState::Streaming, 15000) &&
		  wait_state("C", SessionState::Streaming, 15000);
	encoders_.log_state("endurance start");
	ready("endurance");
	const auto end = Clock::now() + std::chrono::minutes(opt_.minutes);
	while (Clock::now() < end) {
		pump_for(30000);
		multi_.log_stats();
	}
	for (const auto &id : multi_.ids()) {
		if (multi_.state(id) != SessionState::Streaming) {
			host_log::error("endurance: %s not streaming at end (%s)", id.c_str(), to_string(multi_.state(id)));
			ok = false;
		}
	}
	return teardown(ok);
}

int App::scenario_sessions()
{
	// Independent NVENC encoders (unique bitrate each) to find the session limit.
	int streaming = 0, failed = 0;
	for (int i = 1; i <= opt_.sessions; ++i) {
		EncoderProfile p = profile_720p30();
		p.video_bitrate_kbps = 1500 + i; // unique key -> separate encoder
		const std::string id = "S" + std::to_string(i);
		Destination d = dest(id, opt_.server_a, p);
		multi_.add(d);
		multi_.start(id);
		pump_until([&] {
			const auto s = multi_.state(id);
			return s == SessionState::Streaming || s == SessionState::Failed;
		}, 15000);
		const auto s = multi_.state(id);
		if (s == SessionState::Streaming)
			++streaming;
		else
			++failed;
		host_log::info("SESSIONS %s: %s (video encoders created so far %zu)", id.c_str(), to_string(s),
			       encoders_.video_encoder_count());
		pump_for(1500);
	}
	host_log::info("SESSIONS result: streaming=%d failed=%d of %d", streaming, failed, opt_.sessions);
	ready("sessions");
	run_with_stats(opt_.duration, 5);
	return teardown(streaming > 0);
}

void App::handle_console(const std::string &line)
{
	// A UTF-8 BOM can precede the first line when stdin is a pipe from .NET/PowerShell.
	std::istringstream in(line.rfind("\xEF\xBB\xBF", 0) == 0 ? line.substr(3) : line);
	std::string cmd, id;
	in >> cmd >> id;
	if (cmd == "start" && !id.empty())
		multi_.start(id);
	else if (cmd == "stop" && !id.empty())
		multi_.stop(id);
	else if (cmd == "start-all")
		multi_.start_all();
	else if (cmd == "stop-all")
		multi_.stop_all();
	else if (cmd == "status" || cmd == "stats") {
		multi_.log_stats();
		std::string t = status_table();
		for (size_t p; (p = t.find('\r')) != std::string::npos;)
			t.erase(p, 1);
		host_log::info("status table:\n%s", t.c_str());
	}
	else if (cmd == "quit" || cmd == "exit")
		quit_ = true;
	else
		host_log::info("commands: start <id> | stop <id> | start-all | stop-all | status | quit   (ids: A B C)");
}

// Human-readable status table (panel and console). Phase 3.1 direct-run aid.
std::string App::status_table()
{
	std::string out = "ID  STATE         FOR(s)  UPTIME(s)  KBPS   DROP  RECON  VIDEO-ENCODER (shared)  AUDIO  LAST-ERROR\r\n";
	for (const auto &id : multi_.ids()) {
		auto *s = multi_.session(id);
		if (!s)
			continue;
		const auto st = s->stats();
		// Shared = more than one destination uses the encoder right now (the
		// session's own flags only say whether it existed when this session started).
		const bool video_shared_now = s->video_encoder() && encoders_.users_of(s->video_encoder()) > 1;
		const bool audio_shared_now = s->audio_encoder() && encoders_.users_of(s->audio_encoder()) > 1;
		char line[512];
		std::snprintf(line, sizeof(line), "%-3s %-13s %6.1f  %9.1f  %5.0f  %4d  %5d  %-13s (%s)     %-5s  %s\r\n",
			      st.id.c_str(), to_string(st.state), st.state_elapsed_s, st.uptime_s, st.kbps_interval,
			      st.dropped, st.reconnects, st.video_encoder.empty() ? "-" : st.video_encoder.c_str(),
			      st.video_encoder.empty() ? "-" : (video_shared_now ? "yes" : "no"),
			      st.video_encoder.empty() ? "-" : (audio_shared_now ? "shared" : "own"),
			      st.last_error.empty() ? "" : st.last_error.c_str());
		out += line;
	}
	out += "\r\nTargets (localhost test servers only, fake keys):\r\n"
	       "  A rtmp://127.0.0.1:1935/live  1080p60 6000k NVENC\r\n"
	       "  B rtmp://127.0.0.1:1936/live  1080p60 6000k NVENC (shares A's encoder when both run)\r\n"
	       "  C rtmp://127.0.0.1:1937/live  720p30 3000k NVENC (own video encoder, GPU scale)\r\n"
	       "FOR(s) = time in the current state. A stop can take up to about 30 s when a server\r\n"
	       "does not answer (librtmp timeout, known limit O-11); other targets stay controllable.\r\n";
	return out;
}

int App::scenario_interactive()
{
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	multi_.add(dest("C", opt_.server_c, profile_720p30()));
	host_log::info("interactive: nothing is streaming yet. Commands: start A|B|C, stop A|B|C, start-all, stop-all, "
		       "status, quit%s",
		       opt_.panel ? " (or use the control panel buttons)" : "");
	if (opt_.panel && !panel_.create(L"broadcast-studio multistream control (test)", [this](const std::string &cmd) {
		    EngineEvent e;
		    e.output = "console";
		    e.detail = cmd;
		    queue_.push(std::move(e));
	    }))
		host_log::error("control panel could not be created");

	// Console reader: polls with a timeout so it can notice console_stop_ and be
	// joined (never detached). A console handle is waitable; a pipe handle is
	// always signaled, so for a pipe we peek for available bytes instead
	// (otherwise getline blocks forever after "quit" and join hangs).
	HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
	const bool is_pipe = GetFileType(in) == FILE_TYPE_PIPE;
	const bool is_console = GetFileType(in) == FILE_TYPE_CHAR;
	std::thread reader([this, in, is_pipe] {
		while (!console_stop_) {
			if (is_pipe) {
				DWORD avail = 0;
				if (!PeekNamedPipe(in, nullptr, 0, nullptr, &avail, nullptr))
					break; // writer closed the pipe
				if (avail == 0 && std::cin.rdbuf()->in_avail() <= 0) {
					Sleep(200);
					continue;
				}
			} else if (WaitForSingleObject(in, 200) != WAIT_OBJECT_0) {
				continue;
			}
			std::string line;
			if (!std::getline(std::cin, line))
				break;
			if (console_stop_)
				break;
			EngineEvent e;
			e.output = "console";
			e.detail = line;
			queue_.push(std::move(e));
		}
	});
	int tick = 0;
	while (!quit_ && !(preview_.hwnd() && preview_.close_requested()) && !panel_.close_requested()) {
		pump_for(1000);
		++tick;
		if (panel_.hwnd())
			panel_.set_status(status_table());
		if (tick % 10 == 0) {
			std::string summary;
			for (const auto &id : multi_.ids())
				summary += id + "=" + to_string(multi_.state(id)) + " ";
			host_log::info("status: %s", summary.c_str());
		}
	}
	host_log::info("interactive: quit requested, stopping every destination and shutting down");
	console_stop_ = true;
	if (is_console) {
		// A console getline() may be waiting for Enter (any key event wakes the
		// wait above). Inject one Enter so the reader returns and can be joined.
		INPUT_RECORD rec[2] = {};
		for (int i = 0; i < 2; ++i) {
			rec[i].EventType = KEY_EVENT;
			rec[i].Event.KeyEvent.bKeyDown = i == 0;
			rec[i].Event.KeyEvent.wRepeatCount = 1;
			rec[i].Event.KeyEvent.wVirtualKeyCode = VK_RETURN;
			rec[i].Event.KeyEvent.uChar.UnicodeChar = L'\r';
		}
		DWORD written = 0;
		WriteConsoleInputW(in, rec, 2, &written);
	}
	reader.join();
	const int code = teardown(true);
	panel_.destroy();
	return code;
}

int App::scenario_idle()
{
	// libobs init + pattern scene + shutdown, nothing else (handle/alloc baseline).
	pump_for(opt_.duration * 1000);
	return teardown(true);
}

int App::scenario_early_disconnect()
{
	// A stop requested shortly after the output reached Streaming.
	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	bool ok = true;
	for (int i = 0; i < opt_.repeat && ok; ++i) {
		ok = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000);
		pump_for(opt_.early_stop_ms);
		ok = ok && multi_.stop("A") && wait_settled("A", 45000);
		host_log::info("early-disconnect %d/%d (stop %d ms after Streaming): %s", i + 1, opt_.repeat,
			       opt_.early_stop_ms, ok ? "ok" : "fail");
	}
	return teardown(ok);
}

// Phase 3.1 (O-12): each experiment runs a few warm-up iterations, takes a
// handle snapshot, runs --repeat iterations, waits for asynchronous cleanup
// and compares. Only handles that are new and still open are reported, with
// the call stack that created them.
int App::scenario_handle_probe()
{
	diag::handle_tracing_enable();
	const int n = std::max(opt_.repeat, 1);
	std::vector<std::string> only;
	{
		std::stringstream ss(opt_.experiments);
		for (std::string e; std::getline(ss, e, ',');)
			if (!e.empty())
				only.push_back(e);
	}
	const auto want = [&](const char *e) { return only.empty() || std::find(only.begin(), only.end(), e) != only.end(); };
	bool ok = true;
	const auto settle = [this] {
		pump_for(1500);
		while (obs_wait_for_destroy_queue())
			;
		pump_for(300);
	};
	const auto measure = [&](const char *id, const char *label, const std::function<bool()> &once) {
		if (!want(id))
			return;
		host_log::info("PROBE %s %s: warm-up", id, label);
		for (int i = 0; i < 2; ++i)
			ok = once() && ok;
		settle();
		const auto before = diag::handle_snapshot();
		for (int i = 0; i < n; ++i)
			ok = once() && ok;
		settle();
		const auto after = diag::handle_snapshot();
		diag::report_handle_diff((std::string(id) + " " + label).c_str(), before, after, n);
	};

	multi_.add(dest("A", opt_.server_a, profile_1080p60()));
	multi_.add(dest("B", opt_.server_b, profile_1080p60()));
	multi_.add(dest("D", opt_.server_dead, profile_1080p60()));
	ready("handle-probe");

	measure("E0", "control (no operation)", [] { return true; });
	measure("E1", "SerialWorker create/post/join", [] {
		SerialWorker w("probe");
		w.post([] {});
		return true;
	});
	measure("E2", "service create/release", [] {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "server", "rtmp://127.0.0.1:1935/live");
		obs_data_set_string(s, "key", "bs-probe");
		OBSServiceAutoRelease svc = obs_service_create("rtmp_custom", "probe_svc", s, nullptr);
		return svc.Get() != nullptr;
	});
	measure("E3", "output create/release", [] {
		OBSOutputAutoRelease o = obs_output_create("rtmp_output", "probe_out", nullptr, nullptr);
		return o.Get() != nullptr;
	});
	measure("E4", "encoder pair create/release (not started)", [this] {
		EncoderProfile p;
		p.video_bitrate_kbps = 5999; // not shared with anything
		const bool got = encoders_.acquire(p, "probe").has_value();
		encoders_.release("probe");
		return got;
	});
	measure("E5", "output+service+encoders wired, signals connected, not started", [this] {
		EncoderProfile p;
		p.video_bitrate_kbps = 5998;
		auto acq = encoders_.acquire(p, "probe");
		encoders_.release("probe");
		if (!acq)
			return false;
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "server", "rtmp://127.0.0.1:1935/live");
		obs_data_set_string(s, "key", "bs-probe");
		OBSServiceAutoRelease svc = obs_service_create("rtmp_custom", "probe_svc", s, nullptr);
		OBSOutputAutoRelease o = obs_output_create("rtmp_output", "probe_out", nullptr, nullptr);
		OBSSignal sig(obs_output_get_signal_handler(o), "stop", [](void *, calldata_t *) {}, nullptr);
		obs_output_set_video_encoder(o, acq->video);
		obs_output_set_audio_encoder(o, acq->audio, 0);
		obs_output_set_service(o, svc);
		return true;
	});
	measure("E6", "OutputSession add/remove (worker thread), no start", [this] {
		multi_.add(dest("P", opt_.server_a, profile_1080p60()));
		multi_.remove("P");
		return pump_until([this] { return !multi_.has("P"); }, 5000);
	});
	measure("E7", "single output: start -> Streaming 1 s -> stop", [this] {
		bool r = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000);
		pump_for(1000);
		return multi_.stop("A") && wait_settled("A", 45000) && r;
	});
	measure("E8", "single output: start fails (nothing listens) -> Failed", [this] {
		multi_.start("D");
		return pump_until([this] { return multi_.state("D") == SessionState::Failed && multi_.settled("D"); }, 20000);
	});
	measure("E9", "two outputs, shared encoders: start A,B -> 1 s -> stop both", [this] {
		bool r = multi_.start("A") && multi_.start("B") && wait_state("A", SessionState::Streaming, 15000) &&
			 wait_state("B", SessionState::Streaming, 15000);
		pump_for(1000);
		multi_.stop_all();
		return pump_until([this] { return multi_.all_settled(); }, 45000) && r;
	});
	measure("E10", "single output: start -> stop right after Streaming", [this] {
		bool r = multi_.start("A") && wait_state("A", SessionState::Streaming, 15000);
		return multi_.stop("A") && wait_settled("A", 45000) && r;
	});
	return teardown(ok);
}

int App::run()
{
	host_log::info("multistream-host scenario=%s", opt_.scenario.c_str());
	VideoSettings video;
	video.fps = 60; // canvas 1080p60; 30 fps destinations use an encoder fps divisor of 2
	std::vector<std::string> allowed;
	std::stringstream ss(opt_.modules);
	for (std::string m; std::getline(ss, m, ',');)
		if (!m.empty())
			allowed.push_back(m);
	if (!runtime_.start(opt_.module_config, video, "libobs-d3d11", allowed) || !scenes_.build_pattern_scene(false) ||
	    !scenes_.attach_to_output())
		return teardown(false);
	if (opt_.preview && (!preview_.create(960, 540, L"broadcast-studio multistream-host") || !preview_.attach_display()))
		return teardown(false);

	const std::map<std::string, std::function<int()>> scenarios = {
		{"shared", [this] { return scenario_shared(); }},
		{"independent", [this] { return scenario_independent(); }},
		{"individual", [this] { return scenario_individual(); }},
		{"add-remove", [this] { return scenario_add_remove(); }},
		{"cycle-all", [this] { return scenario_cycle_all(); }},
		{"outage", [this] { return scenario_outage(); }},
		{"blackhole", [this] { return scenario_blackhole(); }},
		{"stall", [this] { return scenario_stall(); }},
		{"partial", [this] { return scenario_partial(); }},
		{"races", [this] { return scenario_races(); }},
		{"exit-fault", [this] { return scenario_exit_fault(); }},
		{"endurance", [this] { return scenario_endurance(); }},
		{"sessions", [this] { return scenario_sessions(); }},
		{"interactive", [this] { return scenario_interactive(); }},
		{"idle", [this] { return scenario_idle(); }},
		{"handle-probe", [this] { return scenario_handle_probe(); }},
		{"early-disconnect", [this] { return scenario_early_disconnect(); }}};
	auto it = scenarios.find(opt_.scenario);
	if (it == scenarios.end()) {
		host_log::error("unknown scenario %s", opt_.scenario.c_str());
		return teardown(false);
	}
	return it->second();
}

} // namespace

int main(int argc, char **argv)
{
	Options options = parse(argc, argv);
	if (!options.log.empty())
		host_log::open_file(options.log);
	// Diagnostics must start before libobs creates anything.
	const bool handle_lifetime = options.handle_lifetime;
	diag::HandleSnapshot at_start;
	if (handle_lifetime) {
		diag::handle_tracing_enable();
		at_start = diag::handle_snapshot();
	}
	if (options.track_allocs)
		diag::alloc_tracker_install();
	int code = 1;
	{
		App app(std::move(options));
		code = app.run();
	}
	if (handle_lifetime)
		diag::report_handle_diff("process start -> after obs_shutdown", at_start, diag::handle_snapshot(), 1, 25);
	host_log::close_file();
	return code;
}
