// libobs-host: Phase 2 technology-validation program.
// Drives libobs directly (no OBS Studio UI, no obs64.exe) through scripted
// scenarios. Every result is logged with a "[HOST]" prefix for test scripts.
//
// Must run with the working directory set to <runtime>\bin\64bit, because
// libobs resolves ../../data/libobs and ../../core/<module> relative to it.

#include "event_queue.hpp"
#include "host_log.hpp"
#include "obs_runtime.hpp"
#include "output_controller.hpp"
#include "preview_window.hpp"
#include "scene_builder.hpp"

#include <obs.h>

#include <psapi.h>

#include <chrono>
#include <cstdlib>
#include <functional>
#include <map>
#include <string>
#include <vector>

namespace {

struct Options {
	std::string scenario = "init";
	std::string assets = "../../assets";
	std::string out = "recording.mp4";
	std::string log;
	std::string module_config = "../../config/libobs-host";
	std::string server = "rtmp://127.0.0.1:1935/live";
	std::string key = "bs-host-a"; // fake test key for the local server
	std::string encoder = "nvenc";
	std::string graphics_module = "libobs-d3d11";
	std::string screenshot_prefix;
	// Comma-separated core module allow-list; "all" disables the allow-list.
	std::string modules = "image-source,nv-filters,obs-ffmpeg,obs-filters,obs-nvenc,obs-outputs,obs-qsv11,"
			      "obs-text,obs-transitions,obs-x264,rtmp-services,text-freetype2,win-capture,win-dshow,"
			      "win-wasapi";
	int width = 1920;
	int height = 1080;
	int fps = 30;
	int duration = 12;
	int repeat = 1;
	int stop_after_reconnecting_s = -1; // outage: stop while still reconnecting
	bool preview = false;
	bool capture = false;
	bool browser = false;
	bool interactive = false;
};

Options parse(int argc, char **argv)
{
	Options o;
	std::map<std::string, std::string *> strings = {
		{"--scenario", &o.scenario}, {"--assets", &o.assets},   {"--out", &o.out},
		{"--log", &o.log},           {"--server", &o.server},   {"--key", &o.key},
		{"--encoder", &o.encoder},   {"--module-config", &o.module_config},
		{"--graphics-module", &o.graphics_module},              {"--screenshot-prefix", &o.screenshot_prefix},
		{"--modules", &o.modules}};
	std::map<std::string, int *> ints = {{"--width", &o.width},       {"--height", &o.height},
					     {"--fps", &o.fps},           {"--duration", &o.duration},
					     {"--repeat", &o.repeat},     {"--stop-after-reconnecting", &o.stop_after_reconnecting_s}};
	std::map<std::string, bool *> flags = {{"--preview", &o.preview},
					       {"--capture", &o.capture},
					       {"--browser", &o.browser},
					       {"--interactive", &o.interactive}};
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

using Clock = std::chrono::steady_clock;

// Everything the scenarios share. Member order matters: runtime is declared
// first so it is destroyed last (libobs objects must go before obs_shutdown).
class Host {
public:
	explicit Host(Options options)
		: opt_(std::move(options)),
		  queue_(GetCurrentThreadId()),
		  outputs_(queue_),
		  scenes_(opt_.assets)
	{
	}

	int run();

private:
	bool start_runtime();
	bool check_required_types();
	bool build_scene();
	bool open_preview();

	// Pumps Win32 messages and engine events on the main thread until
	// `done` returns true or the timeout expires. Never blocks on libobs.
	bool pump_until(const std::function<bool()> &done, int timeout_ms);
	void pump_for(int ms) { pump_until([] { return false; }, ms); }
	void screenshot(const char *tag);
	void log_loaded_modules();
	void log_live_sources(const char *when);
	int teardown(bool ok);

	int scenario_init();
	int scenario_preview();
	int scenario_record();
	int scenario_stream();
	int scenario_outage();
	int scenario_stream_fail();
	int scenario_scene_churn();
	int scenario_view();

	Options opt_;
	ObsRuntime runtime_;
	EventQueue queue_;
	OutputController outputs_;
	SceneBuilder scenes_;
	PreviewWindow preview_;
};

bool Host::start_runtime()
{
	VideoSettings video;
	video.output_width = static_cast<uint32_t>(opt_.width);
	video.output_height = static_cast<uint32_t>(opt_.height);
	video.fps = static_cast<uint32_t>(opt_.fps);
	if (opt_.graphics_module != "libobs-d3d11")
		host_log::info("using graphics module override: %s", opt_.graphics_module.c_str());

	std::vector<std::string> allowed;
	if (opt_.modules != "all") {
		size_t begin = 0;
		while (begin <= opt_.modules.size()) {
			const size_t end = opt_.modules.find(',', begin);
			const std::string name = opt_.modules.substr(begin, end == std::string::npos ? std::string::npos : end - begin);
			if (!name.empty())
				allowed.push_back(name);
			if (end == std::string::npos)
				break;
			begin = end + 1;
		}
		if (opt_.browser)
			allowed.push_back("obs-browser");
	}
	return runtime_.start(opt_.module_config, video, opt_.graphics_module.c_str(), allowed);
}

bool Host::check_required_types()
{
	struct Need {
		const char *kind;
		const char *id;
		bool optional;
	};
	const std::vector<Need> needs = {
		{"source", "color_source_v3", false}, {"source", "image_source", false},
		{"source", "text_gdiplus_v3", false}, {"source", "ffmpeg_source", false},
		{"source", "monitor_capture", false}, {"source", "window_capture", false},
		{"source", "fade_transition", false}, {"source", "browser_source", !opt_.browser},
		{"encoder", "obs_nvenc_h264_tex", false}, {"encoder", "obs_nvenc_hevc_tex", true},
		{"encoder", "obs_x264", false},           {"encoder", "ffmpeg_aac", false},
		{"output", "mp4_output", false},          {"output", "rtmp_output", false}};
	bool ok = true;
	for (const auto &n : needs) {
		bool present = false;
		if (std::string(n.kind) == "source")
			present = runtime_.has_source_type(n.id);
		else if (std::string(n.kind) == "encoder")
			present = runtime_.has_encoder_type(n.id);
		else
			present = runtime_.has_output_type(n.id);
		host_log::info("required %s %s: %s%s", n.kind, n.id, present ? "present" : "MISSING",
			       n.optional ? " (optional)" : "");
		if (!present && !n.optional)
			ok = false;
	}
	return ok;
}

bool Host::build_scene()
{
	if (!scenes_.build_pattern_scene(opt_.browser))
		return false;
	if (opt_.capture && !scenes_.build_capture_scene())
		return false;
	return scenes_.attach_to_output();
}

bool Host::open_preview()
{
	return preview_.create(960, 540, L"broadcast-studio libobs-host preview") && preview_.attach_display();
}

bool Host::pump_until(const std::function<bool()> &done, int timeout_ms)
{
	const auto deadline = Clock::now() + std::chrono::milliseconds(timeout_ms);
	while (true) {
		MSG msg;
		while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
			if (msg.hwnd == nullptr && msg.message == EventQueue::kWakeMessage)
				continue; // wake-up only; events are drained below
			TranslateMessage(&msg);
			DispatchMessageW(&msg);
		}
		while (auto event = queue_.pop())
			outputs_.handle(*event);
		if (done())
			return true;
		const auto now = Clock::now();
		if (now >= deadline)
			return false;
		const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
		MsgWaitForMultipleObjects(0, nullptr, FALSE, static_cast<DWORD>(std::min<long long>(left, 50)),
					  QS_ALLINPUT);
	}
}

void Host::screenshot(const char *tag)
{
	if (opt_.screenshot_prefix.empty() || !preview_.hwnd())
		return;
	preview_.save_screenshot(opt_.screenshot_prefix + "-" + tag + ".bmp");
}

void Host::log_live_sources(const char *when)
{
	// Every source libobs still tracks (inputs, scenes, private transitions);
	// after a full release this must be empty.
	struct Acc {
		std::string names;
		int count = 0;
	} acc;
	obs_enum_all_sources(
		[](void *param, obs_source_t *source) {
			auto *a = static_cast<Acc *>(param);
			a->names += std::string(obs_source_get_name(source)) + (obs_source_removed(source) ? "(removed) " : " ");
			++a->count;
			return true;
		},
		&acc);
	host_log::info("live sources %s: %d %s", when, acc.count, acc.names.c_str());
}

void Host::log_loaded_modules()
{
	// The DLLs actually mapped into this process: ground truth for the
	// minimal runtime analysis (complements static dumpbin dependencies).
	HMODULE modules[1024];
	DWORD needed = 0;
	if (!EnumProcessModules(GetCurrentProcess(), modules, sizeof(modules), &needed))
		return;
	const DWORD count = std::min<DWORD>(needed / sizeof(HMODULE), 1024);
	for (DWORD i = 0; i < count; ++i) {
		char path[MAX_PATH];
		if (GetModuleFileNameExA(GetCurrentProcess(), modules[i], path, MAX_PATH))
			host_log::info("loaded_module %s", path);
	}
	host_log::info("loaded_module_count %lu", count);
}

int Host::teardown(bool ok)
{
	host_log::info("teardown begin");
	const auto t0 = Clock::now();
	if (!outputs_.all_idle()) {
		outputs_.stop("record");
		outputs_.stop("stream");
		if (!pump_until([this] { return outputs_.all_idle(); }, 15000))
			host_log::error("outputs did not reach Idle within 15 s");
	}
	outputs_.release_all();
	preview_.destroy_display();
	log_live_sources("before release");
	scenes_.release_all();
	// libobs destroys sources on a task thread, and destroying a scene queues
	// its child sources again. Wait until the queue stays empty (the OBS
	// frontend loops the same way) before obs_shutdown(); otherwise shutdown
	// frees sources that are still queued -> "Double destroy" and a crash.
	int destroy_rounds = 0;
	while (obs_wait_for_destroy_queue())
		++destroy_rounds;
	host_log::info("destroy queue drained after %d round(s)", destroy_rounds);
	log_live_sources("after release");
	log_loaded_modules();
	queue_.close();
	const long leaks = runtime_.shutdown();
	preview_.destroy_window();
	const double ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
	host_log::info("teardown done in %.0f ms", ms);
	host_log::info("RESULT %s scenario=%s bnum_allocs=%ld", ok ? "ok" : "fail", opt_.scenario.c_str(), leaks);
	return ok ? 0 : 1;
}

int Host::scenario_init()
{
	runtime_.log_registry();
	return teardown(check_required_types());
}

int Host::scenario_preview()
{
	if (!build_scene() || !open_preview())
		return teardown(false);

	uint64_t last_frames = 0;
	auto frames_tick = [&](const char *when) {
		const uint64_t f = preview_.frames_drawn();
		host_log::info("preview frames drawn %llu (+%llu) %s", static_cast<unsigned long long>(f),
			       static_cast<unsigned long long>(f - last_frames), when);
		last_frames = f;
	};

	pump_for(1500);
	frames_tick("after 1.5 s");
	screenshot("1-initial");
	preview_.resize_client(1280, 720);
	pump_for(1000);
	frames_tick("after resize to 1280x720");
	screenshot("2-resized");
	preview_.minimize();
	pump_for(1500);
	frames_tick("while minimized");
	preview_.restore();
	pump_for(1500);
	frames_tick("after restore");
	screenshot("3-restored");
	if (opt_.capture) {
		scenes_.switch_to_capture(300);
		pump_for(3000);
		scenes_.log_sizes();
		screenshot("4-capture");
		scenes_.switch_to_pattern(300);
		pump_for(1000);
	}
	scenes_.exercise_items();
	const bool recreated = scenes_.remove_and_recreate_image();
	pump_for(1000);
	scenes_.log_sizes();
	frames_tick("after item exercise");
	screenshot("5-final");

	if (opt_.interactive) {
		host_log::info("interactive: close the preview window to finish");
		pump_until([this] { return preview_.close_requested(); }, 10 * 60 * 1000);
	}
	return teardown(recreated && preview_.frames_drawn() > 0);
}

// Direct-run preview (Launch.cmd): moving test pattern in a resizable window
// until the user closes it. No streaming, no recording.
int Host::scenario_view()
{
	if (!build_scene() || !open_preview())
		return teardown(false);
	host_log::info("view: preview window open. Resize it freely; close the window to exit.");
	const auto t0 = Clock::now();
	auto last_report = t0;
	while (!preview_.close_requested()) {
		pump_for(100);
		const auto now = Clock::now();
		scenes_.animate(std::chrono::duration<double>(now - t0).count());
		if (now - last_report > std::chrono::seconds(10)) {
			last_report = now;
			host_log::info("view: frames drawn %llu", static_cast<unsigned long long>(preview_.frames_drawn()));
		}
	}
	host_log::info("view: window closed by user, shutting down");
	return teardown(preview_.frames_drawn() > 0);
}

int Host::scenario_record()
{
	if (!build_scene())
		return teardown(false);
	if (opt_.preview && !open_preview())
		return teardown(false);
	EncoderConfig enc;
	enc.kind = opt_.encoder;
	if (!outputs_.create_encoders(enc))
		return teardown(false);

	bool ok = true;
	for (int i = 0; i < opt_.repeat && ok; ++i) {
		scenes_.set_tone_muted(false);
		scenes_.set_tone_volume(1.0f);
		std::string path = opt_.out;
		if (opt_.repeat > 1) {
			const auto dot = path.rfind('.');
			path.insert(dot == std::string::npos ? path.size() : dot, "-" + std::to_string(i + 1));
		}
		host_log::info("record iteration %d/%d", i + 1, opt_.repeat);
		if (!outputs_.start_recording(path)) {
			ok = false;
			break;
		}
		ok = pump_until([this] { return outputs_.state("record") == OutputState::Active; }, 5000);
		const auto t0 = Clock::now();
		auto at = [&](int ms) { pump_until([] { return false; }, static_cast<int>(ms - std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - t0).count())); };
		// Tone level plan inside each recording: 0-6 s full, 6-9 s volume 0.25, 9-12 s muted
		at(6000);
		scenes_.set_tone_volume(0.25f);
		at(9000);
		scenes_.set_tone_muted(true);
		at(opt_.duration * 1000 - 200);
		outputs_.log_stats("record");
		at(opt_.duration * 1000);
		outputs_.stop("record");
		ok = ok && pump_until([this] { return outputs_.state("record") == OutputState::Idle; }, 10000);
		host_log::info("record iteration %d result: %s file=%s", i + 1, ok ? "ok" : "fail", path.c_str());
	}
	return teardown(ok);
}

int Host::scenario_stream()
{
	if (!build_scene())
		return teardown(false);
	EncoderConfig enc;
	enc.kind = opt_.encoder;
	if (!outputs_.create_encoders(enc))
		return teardown(false);

	bool ok = true;
	for (int i = 0; i < opt_.repeat && ok; ++i) {
		host_log::info("stream iteration %d/%d", i + 1, opt_.repeat);
		if (!outputs_.start_streaming(opt_.server, opt_.key, 25, 2))
			return teardown(false);
		ok = pump_until([this] { return outputs_.state("stream") == OutputState::Active; }, 10000);
		for (int t = 0; t < opt_.duration && ok; t += 5) {
			pump_for(std::min(5, opt_.duration - t) * 1000);
			outputs_.log_stats("stream");
		}
		outputs_.stop("stream");
		ok = ok && pump_until([this] { return outputs_.state("stream") == OutputState::Idle; }, 10000);
		host_log::info("stream iteration %d result: %s", i + 1, ok ? "ok" : "fail");
	}
	return teardown(ok);
}

int Host::scenario_outage()
{
	if (!build_scene())
		return teardown(false);
	EncoderConfig enc;
	enc.kind = opt_.encoder;
	if (!outputs_.create_encoders(enc) || !outputs_.start_streaming(opt_.server, opt_.key, 25, 2))
		return teardown(false);
	if (!pump_until([this] { return outputs_.state("stream") == OutputState::Active; }, 10000))
		return teardown(false);

	// The test script stops/restarts the server; this loop only observes.
	const auto t0 = Clock::now();
	auto reconnecting_since = Clock::time_point{};
	bool stopped_while_reconnecting = false;
	while (std::chrono::duration_cast<std::chrono::seconds>(Clock::now() - t0).count() < opt_.duration) {
		pump_for(1000);
		const auto st = outputs_.state("stream");
		if (st == OutputState::Reconnecting && reconnecting_since == Clock::time_point{})
			reconnecting_since = Clock::now();
		if (st != OutputState::Reconnecting)
			reconnecting_since = Clock::time_point{};
		const auto secs = std::chrono::duration_cast<std::chrono::seconds>(Clock::now() - t0).count();
		if (secs % 5 == 0)
			outputs_.log_stats("stream");
		if (opt_.stop_after_reconnecting_s >= 0 && reconnecting_since != Clock::time_point{} &&
		    std::chrono::duration_cast<std::chrono::seconds>(Clock::now() - reconnecting_since).count() >=
			    opt_.stop_after_reconnecting_s) {
			host_log::info("stopping while Reconnecting (after %d s)", opt_.stop_after_reconnecting_s);
			stopped_while_reconnecting = true;
			break;
		}
	}
	outputs_.stop("stream");
	const bool idle = pump_until([this] { return outputs_.state("stream") == OutputState::Idle; }, 30000);
	host_log::info("outage scenario: stopped_while_reconnecting=%s reached_idle=%s stop_call_ms=%.1f",
		       stopped_while_reconnecting ? "true" : "false", idle ? "true" : "false",
		       outputs_.last_stop_call_ms("stream"));
	return teardown(idle);
}

int Host::scenario_stream_fail()
{
	// Run with no server listening: start must fail cleanly and resources be released.
	if (!build_scene())
		return teardown(false);
	EncoderConfig enc;
	enc.kind = opt_.encoder;
	if (!outputs_.create_encoders(enc))
		return teardown(false);
	bool ok = true;
	for (int i = 0; i < opt_.repeat; ++i) {
		const bool started = outputs_.start_streaming(opt_.server, opt_.key, 0, 2);
		const bool settled = pump_until(
			[this] {
				const auto s = outputs_.state("stream");
				return s == OutputState::Failed || s == OutputState::Idle;
			},
			15000);
		host_log::info("stream-fail iteration %d: start_returned=%s final_state=%s code=%lld", i + 1,
			       started ? "true" : "false", to_string(outputs_.state("stream")),
			       outputs_.last_stop_code("stream"));
		ok = ok && settled && outputs_.state("stream") == OutputState::Failed;
	}
	return teardown(ok);
}

int Host::scenario_scene_churn()
{
	// Build, show and release the test scenes repeatedly in one libobs session.
	bool ok = true;
	for (int i = 0; i < opt_.repeat && ok; ++i) {
		ok = build_scene();
		pump_for(500);
		scenes_.release_all();
		while (obs_wait_for_destroy_queue()) {
		}
		host_log::info("scene churn iteration %d: %s", i + 1, ok ? "ok" : "fail");
	}
	return teardown(ok);
}

int Host::run()
{
	host_log::info("libobs-host scenario=%s output=%dx%d@%d encoder=%s", opt_.scenario.c_str(), opt_.width,
		       opt_.height, opt_.fps, opt_.encoder.c_str());
	if (!start_runtime())
		return teardown(false); // partial init: teardown still shuts libobs down
	if (opt_.scenario != "init" && !check_required_types())
		return teardown(false);

	if (opt_.scenario == "init")
		return scenario_init();
	if (opt_.scenario == "preview")
		return scenario_preview();
	if (opt_.scenario == "record")
		return scenario_record();
	if (opt_.scenario == "stream")
		return scenario_stream();
	if (opt_.scenario == "outage")
		return scenario_outage();
	if (opt_.scenario == "stream-fail")
		return scenario_stream_fail();
	if (opt_.scenario == "view")
		return scenario_view();
	if (opt_.scenario == "scene-churn")
		return scenario_scene_churn();
	host_log::error("unknown scenario %s", opt_.scenario.c_str());
	return teardown(false);
}

} // namespace

int main(int argc, char **argv)
{
	Options options = parse(argc, argv);
	if (!options.log.empty())
		host_log::open_file(options.log);
	int code = 1;
	{
		Host host(std::move(options));
		code = host.run();
	}
	host_log::close_file();
	return code;
}
