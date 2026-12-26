#pragma once

#include <obs.hpp>

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

// Everything that decides whether two outputs can share an encoder.
// Video and audio are compared separately: two destinations may share the
// audio encoder while needing different video encoders.
struct EncoderProfile {
	std::string video_kind = "nvenc"; // encoder_options kinds: nvenc | hevc | av1 | x264 | qsv... | amf...
	uint32_t width = 1920;            // encoded size; scaled on the GPU if it differs from the canvas output
	uint32_t height = 1080;
	uint32_t fps_divisor = 1; // libobs only supports integer divisors of the canvas fps
	int video_bitrate_kbps = 6000;
	std::string rate_control = "cbr"; // cbr | vbr | cqp (constant quality) | cqvbr | lossless | abr
	int cq_level = 23;                // cqp only: lower = better quality, bigger file
	int keyint_sec = 2;
	// Further encoder settings chosen by the user (JSON object, encoder_options), and the same in
	// canonical form for the key. Without them: NVENC preset p5, x264 veryfast.
	std::string options_json;
	std::string options_key;
	int audio_bitrate_kbps = 160;
	size_t audio_track = 0; // libobs mixer index
	std::string audio_codec = "aac"; // recordings also take opus | flac | alac | pcm | pcm24 | pcm32f
	// Scale on the GPU (obs_encoder_set_gpu_scale_type) instead of libobs' CPU
	// scaler. Only used for NVENC/HEVC and only when width/height differ from
	// the canvas output. Phase 3 measurement (OBS 33.0.3): NVENC with CPU
	// scaling falls back to the non-texture encoder and the server receives
	// UNSCALED 1920x1080 frames; GPU scaling delivers the requested size.
	// Set false only to reproduce that finding.
	bool gpu_scale = true;
	std::string scale_filter = "bicubic"; // GPU scaling: bicubic | bilinear | lanczos | area
	// Phase 13: non-empty = this destination keeps its own video encoder (the tag
	// makes the key unique, so nothing else can share it). Empty = share when equal.
	std::string own_tag;
	// WP2: the same for audio. Recordings with their own encoder set both, so pausing
	// them can never stall a stream that happens to use equal settings.
	std::string audio_tag;
	// Another picture than the main canvas (VerticalCanvases): width x height is its size.
	bool vertical = false;
	bool canvas_fit = false;  // whole picture with bars; false = fill and crop
	int canvas_position = 50; // fill: which part of the width stays (0 left .. 100 right)

	std::string video_key() const;
	std::string audio_key() const;
};

// Creates and shares encoders by profile key, and tracks which destinations
// use them. Two kinds of references exist and are kept apart:
//  - libobs references: each OBSEncoder copy held by a session runtime keeps
//    the libobs object alive; libobs also tracks active outputs internally
//    (an encoder keeps running until its last output stops).
//  - manager bookkeeping: `users` only records which destinations asked for
//    the encoder. Dropping the manager entry releases the manager's own
//    libobs reference; the object is destroyed when the last runtime lets go.
class EncoderManager {
public:
	struct Acquired {
		OBSEncoder video;
		OBSEncoder audio;
		std::vector<OBSEncoder> audio_extra; // further mixer tracks (recordings), in the order asked
		bool video_shared = false;
		bool audio_shared = false;
	};

	// extra_tracks: more libobs mixer indices (0..5) besides profile.audio_track,
	// each with its own AAC encoder (shared by key like the first one).
	std::optional<Acquired> acquire(const EncoderProfile &profile, const std::string &user,
					const std::vector<size_t> &extra_tracks = {});
	static const char *video_encoder_id(const std::string &kind);
	// Set by the host: the video output of a vertical profile, and a note that an encoder now uses it.
	std::function<video_t *(const EncoderProfile &)> canvas_video;
	std::function<void(const EncoderProfile &, obs_encoder_t *)> canvas_bound;
	void release(const std::string &user);
	void release_all();
	void log_state(const char *when) const;
	size_t video_encoder_count() const { return video_.size(); }
	size_t users_of(obs_encoder_t *encoder) const;
	// True when nothing but the named users holds this encoder.
	bool only_used_by(obs_encoder_t *encoder, const std::set<std::string> &users) const;

private:
	struct Entry {
		std::string key;
		OBSEncoderAutoRelease encoder;
		std::set<std::string> users;
	};

	obs_encoder_t *create_video(const EncoderProfile &profile);
	obs_encoder_t *create_audio(const EncoderProfile &profile);
	static Entry *find(std::vector<std::unique_ptr<Entry>> &list, const std::string &key);
	static void drop_user(std::vector<std::unique_ptr<Entry>> &list, const std::string &user, const char *kind);

	std::vector<std::unique_ptr<Entry>> video_;
	std::vector<std::unique_ptr<Entry>> audio_;
	int created_ = 0;
};
