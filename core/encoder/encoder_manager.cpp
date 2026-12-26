#include "encoder_manager.hpp"

#include "encoder_options.hpp"
#include "host_log.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>

const char *EncoderManager::video_encoder_id(const std::string &kind)
{
	return encoder_options::encoder_id(kind); // hardware kinds are registered only when the GPU has them
}

std::string EncoderProfile::video_key() const
{
	char buf[256];
	const std::string rc = rate_control == "cqp" || rate_control == "cqvbr" ? rate_control + std::to_string(cq_level)
										: rate_control;
	std::snprintf(buf, sizeof(buf), "%s|%ux%u|div%u|%dk|%s|kf%d|%s", video_kind.c_str(), width, height, fps_divisor,
		      video_bitrate_kbps, rc.c_str(), keyint_sec,
		      (gpu_scale && video_kind != "x264") ? "gpuscale" : "cpuscale");
	std::string key = buf;
	if (vertical)
		key += canvas_fit ? "|canvas:fit" : "|canvas:fill" + std::to_string(canvas_position);
	if (!options_key.empty())
		key += "|opt:" + options_key;
	std::string full = key;
	if (scale_filter != "bicubic")
		full += "|scale:" + scale_filter;
	return own_tag.empty() ? full : full + "|own:" + own_tag;
}

std::string EncoderProfile::audio_key() const
{
	char buf[64];
	std::snprintf(buf, sizeof(buf), "%s|%dk|track%zu", audio_codec.c_str(), audio_bitrate_kbps, audio_track);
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

// NVENC is created as the texture encoder. ONFRAME_NVENC_SOFT=1 asks for the "non-texture" one instead (a
// copy through system memory, more CPU and RAM), for a PC where the texture one misbehaves. The dedicated
// video memory that Windows' "Dedicated Usage" counter shows growing with every start of the texture one is a
// counting error, not a leak (docs/45 1.19): judge video memory by "Local Usage" or DXGI.
static const char *creation_id(const char *id)
{
	char soft[2] = {};
	size_t length = 0;
	if (getenv_s(&length, soft, "ONFRAME_NVENC_SOFT") != 0 || std::strcmp(soft, "1") != 0)
		return id;
	if (std::strcmp(id, "obs_nvenc_h264_tex") == 0)
		return "obs_nvenc_h264_soft";
	if (std::strcmp(id, "obs_nvenc_hevc_tex") == 0)
		return "obs_nvenc_hevc_soft";
	if (std::strcmp(id, "obs_nvenc_av1_tex") == 0)
		return "obs_nvenc_av1_soft";
	return id;
}

obs_encoder_t *EncoderManager::create_video(const EncoderProfile &p)
{
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_int(s, "bitrate", p.video_bitrate_kbps);
	obs_data_set_int(s, "keyint_sec", p.keyint_sec);
	encoder_options::apply_rate(s, p.video_kind, p.rate_control, p.cq_level, p.video_bitrate_kbps);
	if (p.video_kind == "x264")
		obs_data_set_string(s, "preset", "veryfast");
	else if (encoder_options::is_nvenc(p.video_kind))
		obs_data_set_string(s, "preset", "p5");
	if (!p.options_json.empty()) {
		OBSDataAutoRelease chosen = obs_data_create_from_json(p.options_json.c_str());
		if (chosen) {
			encoder_options::strip_reserved(chosen); // a stored file must not override the preset fields
			obs_data_apply(s, chosen);
		}
	}
	const std::string name = "ms_video_" + std::to_string(++created_);
	obs_encoder_t *enc = obs_video_encoder_create(creation_id(video_encoder_id(p.video_kind)), name.c_str(), s, nullptr);
	if (!enc)
		return nullptr;
	// The media must be set before scaling / fps divisor (both read it).
	video_t *video = !p.vertical ? obs_get_video() : canvas_video ? canvas_video(p) : nullptr;
	if (!video) {
		obs_encoder_release(enc);
		return nullptr;
	}
	obs_encoder_set_video(enc, video);
	if (p.vertical && canvas_bound)
		canvas_bound(p, enc);
	obs_encoder_set_scaled_size(enc, p.width, p.height); // ignored (disabled) if equal to the canvas output
	if (p.gpu_scale && p.video_kind != "x264")
		obs_encoder_set_gpu_scale_type(enc, p.scale_filter == "bilinear" ? OBS_SCALE_BILINEAR
						    : p.scale_filter == "lanczos" ? OBS_SCALE_LANCZOS
						    : p.scale_filter == "area"    ? OBS_SCALE_AREA
										  : OBS_SCALE_BICUBIC);
	if (p.fps_divisor > 1 && !obs_encoder_set_frame_rate_divisor(enc, p.fps_divisor)) {
		host_log::error("frame rate divisor %u rejected for %s", p.fps_divisor, name.c_str());
		obs_encoder_release(enc);
		return nullptr;
	}
	host_log::info("encoder created: %s id=%s key=%s scaling=%s", name.c_str(), obs_encoder_get_id(enc),
		       p.video_key().c_str(), obs_encoder_scaling_enabled(enc) ? "on" : "off");
	return enc;
}

obs_encoder_t *EncoderManager::create_audio(const EncoderProfile &p)
{
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_int(s, "bitrate", p.audio_bitrate_kbps);
	const std::string name = "ms_audio_" + std::to_string(++created_);
	const char *id = p.audio_codec == "opus"   ? "ffmpeg_opus"
			 : p.audio_codec == "flac" ? "ffmpeg_flac"
			 : p.audio_codec == "alac"   ? "ffmpeg_alac"
			 : p.audio_codec == "pcm"    ? "ffmpeg_pcm_s16le"
			 : p.audio_codec == "pcm24"  ? "ffmpeg_pcm_s24le"
			 : p.audio_codec == "pcm32f" ? "ffmpeg_pcm_f32le"
						   : "ffmpeg_aac";
	obs_encoder_t *enc = obs_audio_encoder_create(id, name.c_str(), s, p.audio_track, nullptr);
	if (!enc)
		return nullptr;
	obs_encoder_set_audio(enc, obs_get_audio());
	host_log::info("encoder created: %s id=%s key=%s", name.c_str(), id, p.audio_key().c_str());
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
