#include "encoder_manager.hpp"

#include "host_log.hpp"

#include <cstdio>

const char *EncoderManager::video_encoder_id(const std::string &kind)
{
	if (kind == "hevc")
		return "obs_nvenc_hevc_tex";
	if (kind == "av1")
		return "obs_nvenc_av1_tex"; // registered only when the GPU can encode AV1
	if (kind == "x264")
		return "obs_x264";
	return "obs_nvenc_h264_tex";
}

std::string EncoderProfile::video_key() const
{
	char buf[256];
	const std::string rc = rate_control == "cqp" ? "cqp" + std::to_string(cq_level) : rate_control;
	std::snprintf(buf, sizeof(buf), "%s|%ux%u|div%u|%dk|%s|kf%d|%s|%s", video_kind.c_str(), width, height,
		      fps_divisor, video_bitrate_kbps, rc.c_str(), keyint_sec,
		      video_kind == "x264" ? "veryfast" : preset.c_str(),
		      (gpu_scale && video_kind != "x264") ? "gpuscale" : "cpuscale");
	return own_tag.empty() ? std::string(buf) : std::string(buf) + "|own:" + own_tag;
}

std::string EncoderProfile::audio_key() const
{
	char buf[64];
	std::snprintf(buf, sizeof(buf), "aac|%dk|track%zu", audio_bitrate_kbps, audio_track);
	return audio_tag.empty() ? std::string(buf) : std::string(buf) + "|own:" + audio_tag;
}

EncoderManager::Entry *EncoderManager::find(std::vector<std::unique_ptr<Entry>> &list, const std::string &key)
{
	for (auto &e : list) {
		// A paused encoder (recording on pause) is not handed out: the new output would get nothing.
		if (e->key == key && !obs_encoder_paused(e->encoder))
			return e.get();
	}
	return nullptr;
}

obs_encoder_t *EncoderManager::create_video(const EncoderProfile &p)
{
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_int(s, "bitrate", p.video_bitrate_kbps);
	obs_data_set_int(s, "keyint_sec", p.keyint_sec);
	// Rate control names of the plugins (OBS 33.0.3): NVENC "CBR"/"VBR"/"CQP"
	// (+ "cqp", "max_bitrate"), x264 "CBR"/"VBR"/"CRF" (+ "crf"). NVENC
	// compares "CBR" case-sensitively for H.264 buffering SEI (nvenc.c), so the
	// upper-case name is sent (Phase 5.3 and earlier sent "cbr": same rate
	// control mode, without that SEI).
	const bool vbr = p.rate_control == "vbr", cq = p.rate_control == "cqp";
	if (p.video_kind == "x264") {
		obs_data_set_string(s, "rate_control", cq ? "CRF" : vbr ? "VBR" : "CBR");
		obs_data_set_int(s, "crf", p.cq_level);
		obs_data_set_string(s, "preset", "veryfast");
	} else {
		obs_data_set_string(s, "rate_control", cq ? "CQP" : vbr ? "VBR" : "CBR");
		obs_data_set_int(s, "cqp", p.cq_level);
		if (vbr)
			obs_data_set_int(s, "max_bitrate", p.video_bitrate_kbps * 3 / 2);
		obs_data_set_string(s, "preset", p.preset.c_str());
	}
	const std::string name = "ms_video_" + std::to_string(++created_);
	obs_encoder_t *enc = obs_video_encoder_create(video_encoder_id(p.video_kind), name.c_str(), s, nullptr);
	if (!enc)
		return nullptr;
	// The media must be set before scaling / fps divisor (both read it).
	obs_encoder_set_video(enc, obs_get_video());
	obs_encoder_set_scaled_size(enc, p.width, p.height); // ignored (disabled) if equal to the canvas output
	if (p.gpu_scale && p.video_kind != "x264")
		obs_encoder_set_gpu_scale_type(enc, OBS_SCALE_BICUBIC);
	if (p.fps_divisor > 1 && !obs_encoder_set_frame_rate_divisor(enc, p.fps_divisor)) {
		host_log::error("frame rate divisor %u rejected for %s", p.fps_divisor, name.c_str());
		obs_encoder_release(enc);
		return nullptr;
	}
	host_log::info("encoder created: %s id=%s key=%s scaling=%s", name.c_str(), video_encoder_id(p.video_kind),
		       p.video_key().c_str(), obs_encoder_scaling_enabled(enc) ? "on" : "off");
	return enc;
}

obs_encoder_t *EncoderManager::create_audio(const EncoderProfile &p)
{
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_int(s, "bitrate", p.audio_bitrate_kbps);
	const std::string name = "ms_audio_" + std::to_string(++created_);
	obs_encoder_t *enc = obs_audio_encoder_create("ffmpeg_aac", name.c_str(), s, p.audio_track, nullptr);
	if (!enc)
		return nullptr;
	obs_encoder_set_audio(enc, obs_get_audio());
	host_log::info("encoder created: %s id=ffmpeg_aac key=%s", name.c_str(), p.audio_key().c_str());
	return enc;
}

std::optional<EncoderManager::Acquired> EncoderManager::acquire(const EncoderProfile &profile, const std::string &user,
								 const std::vector<size_t> &extra_tracks)
{
	Acquired result;

	Entry *video = find(video_, profile.video_key());
	result.video_shared = video != nullptr;
	if (!video) {
		obs_encoder_t *enc = create_video(profile);
		if (!enc) {
			host_log::error("video encoder create failed for %s", user.c_str());
			return std::nullopt;
		}
		video_.push_back(std::make_unique<Entry>(Entry{profile.video_key(), enc, {}}));
		video = video_.back().get();
	}

	Entry *audio = find(audio_, profile.audio_key());
	result.audio_shared = audio != nullptr;
	if (!audio) {
		obs_encoder_t *enc = create_audio(profile);
		if (!enc) {
			host_log::error("audio encoder create failed for %s", user.c_str());
			if (video->users.empty())
				drop_user(video_, "", "video"); // remove the just-created, unused entry
			return std::nullopt;
		}
		audio_.push_back(std::make_unique<Entry>(Entry{profile.audio_key(), enc, {}}));
		audio = audio_.back().get();
	}

	// Further tracks (a recording with separate audio tracks): one encoder per
	// mixer index, found or created by the same key rule.
	std::vector<Entry *> extra;
	for (size_t track : extra_tracks) {
		EncoderProfile tp = profile;
		tp.audio_track = track;
		Entry *e = find(audio_, tp.audio_key());
		if (!e) {
			obs_encoder_t *enc = create_audio(tp);
			if (!enc) {
				host_log::error("audio encoder (track %zu) create failed for %s", track + 1, user.c_str());
				drop_user(video_, "", "video");
				drop_user(audio_, "", "audio");
				return std::nullopt;
			}
			audio_.push_back(std::make_unique<Entry>(Entry{tp.audio_key(), enc, {}}));
			e = audio_.back().get();
		}
		extra.push_back(e);
	}

	video->users.insert(user);
	audio->users.insert(user);
	for (Entry *e : extra) {
		e->users.insert(user);
		result.audio_extra.emplace_back(e->encoder.Get());
	}
	result.video = video->encoder.Get(); // OBSEncoder copy = new libobs reference
	result.audio = audio->encoder.Get();
	host_log::info("encoders for %s: video=%s (%s, users=%zu) audio=%s (%s, users=%zu)", user.c_str(),
		       obs_encoder_get_name(result.video), result.video_shared ? "shared" : "new", video->users.size(),
		       obs_encoder_get_name(result.audio), result.audio_shared ? "shared" : "new", audio->users.size());
	return result;
}

void EncoderManager::drop_user(std::vector<std::unique_ptr<Entry>> &list, const std::string &user, const char *kind)
{
	for (auto it = list.begin(); it != list.end();) {
		Entry &e = **it;
		e.users.erase(user);
		if (e.users.empty()) {
			host_log::info("encoder manager drops %s encoder %s (libobs active=%s)", kind,
				       obs_encoder_get_name(e.encoder), obs_encoder_active(e.encoder) ? "true" : "false");
			it = list.erase(it); // releases the manager's libobs reference
		} else {
			++it;
		}
	}
}

void EncoderManager::release(const std::string &user)
{
	drop_user(video_, user, "video");
	drop_user(audio_, user, "audio");
}

void EncoderManager::release_all()
{
	video_.clear();
	audio_.clear();
}

size_t EncoderManager::users_of(obs_encoder_t *encoder) const
{
	for (const auto *list : {&video_, &audio_}) {
		for (const auto &e : *list) {
			if (e->encoder.Get() == encoder)
				return e->users.size();
		}
	}
	return 0;
}

void EncoderManager::log_state(const char *when) const
{
	host_log::info("encoder state %s: video=%zu audio=%zu", when, video_.size(), audio_.size());
	for (const auto *list : {&video_, &audio_}) {
		for (const auto &e : *list) {
			std::string users;
			for (const auto &u : e->users)
				users += u + " ";
			host_log::info("  %s key=%s active=%s users=[ %s]", obs_encoder_get_name(e->encoder), e->key.c_str(),
				       obs_encoder_active(e->encoder) ? "true" : "false", users.c_str());
		}
	}
}

bool EncoderManager::only_used_by(obs_encoder_t *encoder, const std::set<std::string> &users) const
{
	for (const auto *list : {&video_, &audio_})
		for (const auto &e : *list)
			if (e->encoder.Get() == encoder) {
				for (const auto &u : e->users)
					if (!users.count(u))
						return false;
			}
	return true;
}
