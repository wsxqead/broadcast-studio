#include "global_audio.hpp"

#include "host_log.hpp"
#include "source_filters.hpp"

#include <algorithm>
#include <cmath>

const std::vector<GlobalAudio::Slot> &GlobalAudio::slots()
{
	static const std::vector<Slot> kSlots = {
		{"desktop", audio_source::kOutputType, 1, "데스크톱 오디오"},
		{"desktop2", audio_source::kOutputType, 2, "데스크톱 오디오 2"},
		{"mic", audio_source::kInputType, 3, "마이크"},
		{"mic2", audio_source::kInputType, 4, "마이크/AUX 2"},
		{"mic3", audio_source::kInputType, 5, "마이크/AUX 3"},
		{"mic4", audio_source::kInputType, 6, "마이크/AUX 4"},
	};
	return kSlots;
}

GlobalAudio::~GlobalAudio()
{
	release_all();
}

GlobalAudio::Entry *GlobalAudio::find(const std::string &slot)
{
	for (auto &e : entries_)
		if (e.slot == slot)
			return &e;
	return nullptr;
}

const GlobalAudio::Entry *GlobalAudio::find(const std::string &slot) const
{
	return const_cast<GlobalAudio *>(this)->find(slot);
}

bool GlobalAudio::configure(const std::string &slot, const std::string &device, obs_data_t *state)
{
	const auto &all = slots();
	const auto def = std::find_if(all.begin(), all.end(), [&](const Slot &s) { return slot == s.name; });
	if (def == all.end())
		return false;
	Entry *e = find(slot);
	if (device.empty() || device == "disabled") {
		if (e) {
			obs_set_output_source(e->channel, nullptr);
			host_log::info("audio: global '%s' disabled", slot.c_str());
			entries_.erase(entries_.begin() + (e - entries_.data()));
		}
		return false;
	}
	if (e) {
		OBSDataAutoRelease cur = obs_source_get_settings(e->source);
		if (device != obs_data_get_string(cur, "device_id")) {
			OBSDataAutoRelease s = obs_data_create();
			obs_data_set_string(s, "device_id", device.c_str());
			obs_source_update(e->source, s);
			host_log::info("audio: global '%s' device changed", slot.c_str());
		}
		return true;
	}
	// The device id is in the settings at creation: the source never opens
	// another (e.g. the default) device first.
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_string(s, "device_id", device.c_str());
	OBSSourceAutoRelease src = obs_source_create_private(def->type, def->label, s);
	if (!src) {
		host_log::error("audio: global '%s' source could not be created", slot.c_str());
		return false;
	}
	if (state) {
		if (obs_data_has_user_value(state, "volumeDb")) {
			const double db = obs_data_get_double(state, "volumeDb");
			obs_source_set_volume(src, db <= -96.0 ? 0.0f : obs_db_to_mul(static_cast<float>(std::min(db, 26.0))));
		}
		obs_source_set_muted(src, obs_data_get_bool(state, "muted"));
		OBSDataAutoRelease adv = obs_data_get_obj(state, "audio");
		audio_source::Advanced a = audio_source::read(src);
		std::string err;
		if (adv && audio_source::from_json(adv, a, err))
			audio_source::apply(src, a);
		OBSDataArrayAutoRelease filters = obs_data_get_array(state, "filters");
		source_filters::load_filters(src, filters);
	}
	obs_set_output_source(def->channel, src);
	entries_.push_back({slot, def->channel, src.Get()});
	host_log::info("audio: global '%s' enabled on channel %u (device id not logged)", slot.c_str(), def->channel);
	return true;
}

obs_source_t *GlobalAudio::source(const std::string &slot) const
{
	const Entry *e = find(slot);
	return e ? e->source.Get() : nullptr;
}

obs_source_t *GlobalAudio::by_channel_id(const std::string &id) const
{
	return is_channel_id(id) ? source(id.substr(7)) : nullptr;
}

std::string GlobalAudio::device(const std::string &slot) const
{
	const Entry *e = find(slot);
	if (!e)
		return "disabled";
	OBSDataAutoRelease s = obs_source_get_settings(e->source);
	return obs_data_get_string(s, "device_id");
}

obs_data_t *GlobalAudio::save_state(const std::string &slot) const
{
	const Entry *e = find(slot);
	if (!e)
		return nullptr;
	obs_data_t *d = obs_data_create();
	const float mul = obs_source_get_volume(e->source);
	obs_data_set_double(d, "volumeDb", mul <= 0.0f ? -96.0 : std::max(-96.0, static_cast<double>(obs_mul_to_db(mul))));
	obs_data_set_bool(d, "muted", obs_source_muted(e->source));
	OBSDataAutoRelease adv = audio_source::to_json(audio_source::read(e->source));
	obs_data_set_obj(d, "audio", adv);
	OBSDataArrayAutoRelease filters = source_filters::save_filters(e->source);
	obs_data_set_array(d, "filters", filters);
	return d;
}

void GlobalAudio::release_all()
{
	for (auto &e : entries_)
		obs_set_output_source(e.channel, nullptr);
	entries_.clear();
}
