#include "ffmpeg_custom.hpp"

#include "host_log.hpp"

#include <algorithm>
#include <cctype>
#include <cstring>
#include <ctime>
#include <filesystem>

namespace ffmpeg_custom {
namespace {

namespace fs = std::filesystem;

struct Format {
	const char *name, *extension;
	bool folder; // writes several files: they go into a new folder
};
constexpr Format kFormats[] = {
	{"matroska", "mkv", false}, {"mp4", "mp4", false},    {"mov", "mov", false},   {"webm", "webm", false},
	{"mpegts", "ts", false},    {"flv", "flv", false},    {"avi", "avi", false},   {"mxf", "mxf", false},
	{"nut", "nut", false},      {"ogg", "ogg", false},    {"wav", "wav", false},   {"mp3", "mp3", false},
	{"flac", "flac", false},    {"adts", "aac", false},   {"ipod", "m4a", false},  {"gif", "gif", false},
	{"hls", "m3u8", true},      {"dash", "mpd", true},    {"rtp_mpegts", "ts", false}, {"rtsp", "sdp", false},
};

constexpr const char *kSchemes[] = {"rtmp", "rtmps", "srt", "rist", "udp", "rtp", "tcp", "rtsp", "http", "https"};

// Parts of an option name that mean "another file, program or destination".
constexpr const char *kRefused[] = {"file",   "path",   "stats",     "dump",      "log",     "clbin",
				    "url",    "proxy",  "header",    "whitelist", "blacklist", "segment_filename",
				    "seg_name", "master_pl", "base_url", "method",   "cert",    "tls_verify",
				    "tee",    "report",  "master_name", "listen", "csv",      "analysis",
				    "recon",  "cqm",     "dhdr",        "table",  "scaling-list"};

const Format *format_of(const std::string &name)
{
	for (const Format &f : kFormats)
		if (name == f.name)
			return &f;
	return nullptr;
}

std::string lower(std::string s)
{
	std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	return s;
}

bool printable(const std::string &s, size_t max)
{
	return s.size() <= max && std::none_of(s.begin(), s.end(), [](unsigned char c) { return c < 0x20 || c == 0x7F; });
}

bool word(const std::string &s, size_t max)
{
	return !s.empty() && s.size() <= max &&
	       std::all_of(s.begin(), s.end(), [](unsigned char c) { return std::isalnum(c) || c == '_' || c == '-' || c == ':'; });
}

bool refused_name(const std::string &name)
{
	const std::string n = lower(name);
	return std::any_of(std::begin(kRefused), std::end(kRefused), [&](const char *part) { return n.find(part) != std::string::npos; });
}

bool secret_name(const std::string &name)
{
	const std::string n = lower(name);
	for (const char *part : {"pass", "secret", "token", "streamid", "playpath", "auth", "password"})
		if (n.find(part) != std::string::npos)
			return true;
	return n == "key" || n == "stream_key" || n == "srt_passphrase";
}

// A value may not point anywhere else either.
bool value_ok(const std::string &v)
{
	if (!printable(v, 1024) || v.find("://") != std::string::npos || v.find('\\') != std::string::npos ||
	    v.find("..") != std::string::npos || lower(v).find("listen") != std::string::npos ||
	    lower(v).find("rendezvous") != std::string::npos)
		return false;
	if (!v.empty() && (v[0] == '/' || (v.size() > 1 && v[1] == ':' && std::isalpha(static_cast<unsigned char>(v[0])))))
		return false;
	return true;
}

bool option_ok(const Option &o)
{
	if (!word(o.key, 64) || refused_name(o.key) || !value_ok(o.value))
		return false;
	if (secret_name(o.key) && o.value != "{key}")
		return false; // secrets are typed in the key box, never stored in the settings
	// x264-params and its likes carry their own "name=value:name=value" list.
	if (lower(o.key).find("param") != std::string::npos || lower(o.key).find("opts") != std::string::npos) {
		for (size_t at = 0; at <= o.value.size();) {
			const size_t end = std::min(o.value.find(':', at), o.value.size());
			const std::string one = o.value.substr(at, end - at);
			if (refused_name(one.substr(0, one.find('='))))
				return false;
			at = end + 1;
		}
	}
	return true;
}

bool options_from(obs_data_t *in, const char *key, std::vector<Option> &out, std::string &error, bool spaces)
{
	if (!obs_data_has_user_value(in, key))
		return true;
	OBSDataArrayAutoRelease list = obs_data_get_array(in, key);
	const size_t count = list ? obs_data_array_count(list) : 0;
	if (!list || count > 64) {
		error = std::string("invalid|") + key;
		return false;
	}
	out.clear();
	for (size_t i = 0; i < count; ++i) {
		OBSDataAutoRelease row = obs_data_array_item(list, i);
		Option o{obs_data_get_string(row, "key"), obs_data_get_string(row, "value")};
		if (!option_ok(o) || (!spaces && o.value.find(' ') != std::string::npos)) {
			error = "option|" + (word(o.key, 64) ? o.key : std::string("?"));
			return false;
		}
		out.push_back(std::move(o));
	}
	return true;
}

bool url_ok(const std::string &url)
{
	if (url.empty())
		return true; // a draft
	if (!printable(url, 1024) || url.find(' ') != std::string::npos)
		return false;
	const size_t colon = url.find("://");
	if (colon == std::string::npos)
		return false;
	const std::string scheme = lower(url.substr(0, colon));
	if (std::none_of(std::begin(kSchemes), std::end(kSchemes), [&](const char *s) { return scheme == s; }))
		return false;
	const std::string rest = url.substr(colon + 3);
	const std::string authority = rest.substr(0, rest.find_first_of("/?#"));
	if (authority.empty() || authority.find('@') != std::string::npos)
		return false;
	// A secret in the query is written as {key}.
	for (size_t at = url.find('?'); at != std::string::npos; at = url.find('&', at + 1)) {
		const size_t end = std::min(url.find('&', at + 1), url.size());
		const std::string pair = url.substr(at + 1, end - at - 1);
		const size_t eq = pair.find('=');
		const std::string name = pair.substr(0, eq), value = eq == std::string::npos ? "" : pair.substr(eq + 1);
		if (refused_name(name) || !value_ok(value == "{key}" ? "" : value))
			return false;
		if (secret_name(name) && value != "{key}")
			return false;
	}
	return true;
}

bool local_host(const std::string &rest) // what follows "http://"
{
	std::string host = lower(rest.substr(0, rest.find_first_of("/?#")));
	if (const size_t colon = host.rfind(':'); colon != std::string::npos && host.find(']', colon) == std::string::npos)
		host.erase(colon);
	return host == "127.0.0.1" || host == "localhost" || host == "[::1]";
}

// Codec options: obs-ffmpeg splits at spaces and the first "=", with no escapes (values hold no space).
std::string plain(const std::vector<Option> &options, const std::string &secret)
{
	std::string out;
	for (const Option &o : options)
		out += (out.empty() ? "" : " ") + o.key + "=" + (o.value == "{key}" ? secret : o.value);
	return out;
}

// av_dict_parse_string: "key=value key=value", with backslash escapes.
std::string joined(const std::vector<Option> &options, const std::string &secret)
{
	std::string out;
	for (const Option &o : options) {
		if (!out.empty())
			out += ' ';
		out += o.key + "=";
		for (char c : o.value == "{key}" ? secret : o.value) {
			if (c == ' ' || c == '=' || c == '\\' || c == '\'')
				out += '\\';
			out += c;
		}
	}
	return out;
}

std::string stamp()
{
	const std::time_t now = std::time(nullptr);
	std::tm tm{};
	localtime_s(&tm, &now);
	char text[32];
	std::strftime(text, sizeof(text), "%Y-%m-%d %H-%M-%S", &tm);
	return text;
}

fs::path utf8_path(const std::string &s)
{
	return fs::path(std::u8string(s.begin(), s.end()));
}

std::string utf8(const fs::path &p)
{
	const std::u8string s = p.generic_u8string();
	return std::string(s.begin(), s.end());
}

void replace_key(std::string &text, const std::string &with)
{
	for (size_t at = 0; (at = text.find("{key}", at)) != std::string::npos; at += with.size())
		text.replace(at, 5, with);
}

} // namespace

const std::vector<std::string> &formats()
{
	static const std::vector<std::string> names = [] {
		std::vector<std::string> out;
		for (const Format &f : kFormats)
			out.push_back(f.name);
		return out;
	}();
	return names;
}

bool from_json(obs_data_t *in, Settings &s, std::string &error)
{
	const auto text = [&](const char *key, std::string &out) {
		if (obs_data_has_user_value(in, key))
			out = obs_data_get_string(in, key);
	};
	const auto number = [&](const char *key, int &out, int lo, int hi) {
		if (!obs_data_has_user_value(in, key))
			return true;
		const long long v = obs_data_get_int(in, key);
		if (v < lo || v > hi) {
			error = std::string("invalid|") + key;
			return false;
		}
		out = static_cast<int>(v);
		return true;
	};
	const auto bad = [&](const char *key) {
		error = std::string("invalid|") + key;
		return false;
	};
	text("target", s.target);
	text("folder", s.folder);
	text("name", s.name);
	text("url", s.url);
	text("format", s.format);
	text("videoEncoder", s.video_encoder);
	text("audioEncoder", s.audio_encoder);
	if (s.target != "file" && s.target != "network")
		return bad("target");
	if (!format_of(s.format))
		return bad("format");
	if (!word(s.video_encoder, 64) || s.video_encoder.find(':') != std::string::npos)
		return bad("videoEncoder");
	if (!word(s.audio_encoder, 64) || s.audio_encoder.find(':') != std::string::npos)
		return bad("audioEncoder");
	if (s.name.empty() || !printable(s.name, 100) || s.name.find_first_of("<>:\"/\\|?*%") != std::string::npos ||
	    s.name.find("..") != std::string::npos || s.name.back() == '.' || s.name.back() == ' ')
		return bad("name");
	if (!s.folder.empty() && (!printable(s.folder, 1024) || !utf8_path(s.folder).is_absolute() ||
				  s.folder.rfind("\\\\", 0) == 0 || s.folder.rfind("//", 0) == 0 || s.folder.find('%') != std::string::npos))
		return bad("folder");
	if (!url_ok(s.url))
		return bad("url");
	if (!number("videoBitrate", s.video_bitrate, 0, 500000) || !number("audioBitrate", s.audio_bitrate, 0, 2000) ||
	    !number("gop", s.gop, 0, 10000) || !number("width", s.width, 0, 8192) || !number("height", s.height, 0, 8192) ||
	    !number("track", s.track, 1, 6))
		return false;
	if ((s.width == 0) != (s.height == 0) || s.width % 2 || s.height % 2)
		return bad("width");
	return options_from(in, "videoOptions", s.video_options, error, false) &&
	       options_from(in, "audioOptions", s.audio_options, error, false) &&
	       options_from(in, "muxerOptions", s.muxer_options, error, true);
}

obs_data_t *to_json(const Settings &s)
{
	obs_data_t *d = obs_data_create();
	const auto text = [&](const char *key, const std::string &v) { obs_data_set_string(d, key, v.c_str()); };
	text("target", s.target);
	text("folder", s.folder);
	text("name", s.name);
	text("url", s.url);
	text("format", s.format);
	text("videoEncoder", s.video_encoder);
	text("audioEncoder", s.audio_encoder);
	for (const auto &[key, v] : {std::pair<const char *, int>{"videoBitrate", s.video_bitrate},
				     {"audioBitrate", s.audio_bitrate},
				     {"gop", s.gop},
				     {"width", s.width},
				     {"height", s.height},
				     {"track", s.track}})
		obs_data_set_int(d, key, v);
	for (const auto &[key, list] : {std::pair<const char *, const std::vector<Option> *>{"videoOptions", &s.video_options},
					{"audioOptions", &s.audio_options},
					{"muxerOptions", &s.muxer_options}}) {
		OBSDataArrayAutoRelease a = obs_data_array_create();
		for (const Option &o : *list) {
			OBSDataAutoRelease row = obs_data_create();
			obs_data_set_string(row, "key", o.key.c_str());
			obs_data_set_string(row, "value", o.value.c_str());
			obs_data_array_push_back(a, row);
		}
		obs_data_set_array(d, key, a);
	}
	return d;
}

bool resolve(const Settings &s, const std::string &secret, const std::string &default_folder, Resolved &out, std::string &error)
{
	const Format *format = format_of(s.format);
	const bool needs_key = s.url.find("{key}") != std::string::npos ||
			       std::any_of(s.muxer_options.begin(), s.muxer_options.end(), [](const Option &o) { return o.value == "{key}"; });
	if (needs_key && secret.empty()) {
		error = "custom_no_key";
		return false;
	}
	if (std::any_of(secret.begin(), secret.end(), [](unsigned char c) { return c <= 0x20 || c == 0x7F || c == '&' || c == '#'; })) {
		error = "invalid|key";
		return false;
	}
	out.muxer = joined(s.muxer_options, secret);
	out.video = plain(s.video_options, secret);
	out.audio = plain(s.audio_options, secret);
	if (s.target == "network") {
		if (s.url.empty()) {
			error = "invalid|url";
			return false;
		}
		// A secret is not sent over plain HTTP to another computer.
		if (needs_key && lower(s.url.substr(0, 7)) == "http://" && !local_host(s.url.substr(7))) {
			error = "invalid|url";
			return false;
		}
		out.address = out.shown = s.url;
		replace_key(out.address, secret);
		return true;
	}
	std::error_code ec;
	const fs::path folder = utf8_path(s.folder.empty() ? default_folder : s.folder);
	fs::create_directories(folder, ec);
	if (!fs::is_directory(folder, ec)) {
		error = "custom_folder";
		return false;
	}
	const std::string base = s.name + " " + stamp();
	const std::string extension = std::string(".") + format->extension;
	for (int n = 1; n < 1000; ++n) {
		const std::string name = n == 1 ? base : base + " (" + std::to_string(n) + ")";
		if (format->folder) {
			const fs::path dir = folder / utf8_path(name);
			if (!fs::create_directory(dir, ec)) // false when it exists
				continue;
			out.address = out.shown = utf8(dir / utf8_path("index" + extension));
			return true;
		}
		const fs::path file = folder / utf8_path(name + extension);
		if (fs::exists(file, ec))
			continue;
		out.address = out.shown = utf8(file);
		return true;
	}
	error = "custom_folder";
	return false;
}

void Runner::on_start(void *data, calldata_t *)
{
	static_cast<Runner *>(data)->started_ = true;
}

void Runner::on_stop(void *data, calldata_t *params)
{
	auto *self = static_cast<Runner *>(data);
	const int code = static_cast<int>(calldata_int(params, "code"));
	const char *error = calldata_string(params, "last_error");
	{
		std::lock_guard<std::mutex> lock(self->mutex_);
		self->error_ = code != OBS_OUTPUT_SUCCESS ? (error && *error ? host_log::masked(error) : "code " + std::to_string(code)) : "";
	}
	self->code_ = code;
	self->ended_ = true;
}

bool Runner::start(const Settings &s, const Resolved &r, std::string &error)
{
	if (active()) {
		error = "custom_busy";
		return false;
	}
	release();
	OBSDataAutoRelease os = obs_data_create();
	obs_data_set_string(os, "url", r.address.c_str());
	obs_data_set_string(os, "format_name", s.format.c_str());
	obs_data_set_string(os, "muxer_settings", r.muxer.c_str());
	obs_data_set_string(os, "video_encoder", s.video_encoder.c_str());
	obs_data_set_string(os, "video_settings", r.video.c_str());
	obs_data_set_int(os, "video_bitrate", s.video_bitrate);
	obs_data_set_string(os, "audio_encoder", s.audio_encoder.c_str());
	obs_data_set_string(os, "audio_settings", r.audio.c_str());
	obs_data_set_int(os, "audio_bitrate", s.audio_bitrate);
	obs_data_set_int(os, "gop_size", s.gop);
	obs_data_set_int(os, "scale_width", s.width);
	obs_data_set_int(os, "scale_height", s.height);
	output_ = obs_output_create("ffmpeg_output", "custom_ffmpeg", os, nullptr);
	if (!output_) {
		error = "custom_failed";
		return false;
	}
	signal_handler_t *handler = obs_output_get_signal_handler(output_);
	start_signal_.Connect(handler, "start", on_start, this);
	stop_signal_.Connect(handler, "stop", on_stop, this);
	obs_output_set_media(output_, obs_get_video(), obs_get_audio());
	obs_output_set_mixers(output_, static_cast<size_t>(1) << (s.track - 1));
	shown_ = r.shown;
	started_ = ended_ = stopping_ = false;
	code_ = 0;
	since_ = std::chrono::steady_clock::now();
	if (!obs_output_start(output_)) {
		const char *why = obs_output_get_last_error(output_);
		std::lock_guard<std::mutex> lock(mutex_);
		error_ = why && *why ? host_log::masked(why) : "";
		ended_ = true;
		code_ = OBS_OUTPUT_ERROR;
		error = "custom_failed";
		return false;
	}
	host_log::info("custom ffmpeg output: started (%s, %s, %s + %s)", s.target.c_str(), s.format.c_str(),
		       s.video_encoder.c_str(), s.audio_encoder.c_str());
	return true;
}

void Runner::stop()
{
	if (output_ && active()) {
		stopping_ = true;
		obs_output_stop(output_); // ignored while connecting: tick() asks again once it runs
	}
}

void Runner::tick()
{
	if (output_ && stopping_ && !ended_ && obs_output_active(output_))
		obs_output_stop(output_);
}

void Runner::release()
{
	if (!output_)
		return;
	if (!ended_)
		obs_output_force_stop(output_);
	start_signal_.Disconnect();
	stop_signal_.Disconnect();
	output_ = nullptr; // waits for the output's threads
}

bool Runner::active() const
{
	return output_ && !ended_;
}

Status Runner::status() const
{
	Status s;
	s.address = shown_;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		s.error = error_;
	}
	if (!output_)
		return s;
	s.bytes = obs_output_get_total_bytes(output_);
	if (ended_) {
		s.state = code_ == OBS_OUTPUT_SUCCESS ? "idle" : "failed";
		return s;
	}
	s.state = stopping_ ? "stopping" : started_ ? "running" : "starting";
	s.seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - since_).count();
	return s;
}

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s custom ffmpeg: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	check(option_ok({"preset", "veryfast"}), "an ordinary option");
	check(!option_ok({"hls_segment_filename", "x%d.ts"}), "an option naming files is refused");
	check(!option_ok({"x264-params", "keyint=60:stats=a.log"}), "a file inside x264-params is refused");
	check(!option_ok({"passphrase", "plain"}), "a secret in an option is refused");
	check(url_ok("srt://127.0.0.1:9000?passphrase={key}"), "a secret as {key}");
	check(!url_ok("file:///c:/x") && !url_ok("rtmp://user:pw@host/live") && !url_ok("srt://h:1?passphrase=abc"),
	      "file, user info and plain secrets are refused");
	check(joined({{"title", "a b=c"}}, "") == "title=a\\ b\\=c", "values are escaped");
	check(plain({{"x264-params", "keyint=60:bframes=0"}}, "") == "x264-params=keyint=60:bframes=0", "codec options are not escaped");
	check(!option_ok({"hls_master_name", "x.txt"}) && !option_ok({"title", "../x"}) && !option_ok({"rtsp_flags", "listen"}) &&
		      !option_ok({"x265-params", "csv=a"}) && !url_ok("tcp://0.0.0.0:9?listen=1") && !url_ok("srt://h:1?mode=listener"),
	      "other files and listening sockets are refused");
	check(local_host("127.0.0.1:8/x") && !local_host("127.0.0.1.example.com/") && !local_host("localhost.example.com"),
	      "only this computer counts as local");
	return failures;
}

} // namespace ffmpeg_custom
