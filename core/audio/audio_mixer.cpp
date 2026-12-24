#include "audio_mixer.hpp"

#include "host_log.hpp"

#include <algorithm>
#include <cmath>

#include <util/platform.h>

AudioMixer::~AudioMixer()
{
	release_all();
}

void AudioMixer::on_levels(void *param, const float magnitude[MAX_AUDIO_CHANNELS], const float peak[MAX_AUDIO_CHANNELS],
			   const float[MAX_AUDIO_CHANNELS])
{
	// libobs audio thread: store and return.
	auto *m = static_cast<Meter *>(param);
	for (int c = 0; c < 2; ++c) {
		const float mg = std::isfinite(magnitude[c]) ? magnitude[c] : -96.f;
		const float pk = std::isfinite(peak[c]) ? peak[c] : -96.f;
		m->mag[c].store(std::max(mg, -96.f), std::memory_order_relaxed);
		m->peak[c].store(std::max(pk, -96.f), std::memory_order_relaxed);
	}
	m->channels.store(2, std::memory_order_relaxed);
	m->updated_ns.store(os_gettime_ns(), std::memory_order_relaxed);
}

void AudioMixer::set_true_peak(bool on)
{
	true_peak_ = on;
	for (auto &meter : meters_)
		obs_volmeter_set_peak_meter_type(meter->volmeter, on ? TRUE_PEAK_METER : SAMPLE_PEAK_METER);
}

bool AudioMixer::add(const std::string &id, obs_source_t *source, const std::string &role)
{
	if (!source || find(id))
		return false;
	auto m = std::make_unique<Meter>();
	m->id = id;
	m->role = role;
	m->source = source;
	m->volmeter = obs_volmeter_create(OBS_FADER_LOG);
	if (!m->volmeter || !obs_volmeter_attach_source(m->volmeter, source)) {
		if (m->volmeter)
			obs_volmeter_destroy(m->volmeter);
		host_log::error("audio mixer: volmeter attach failed for '%s'", id.c_str());
		return false;
	}
	obs_volmeter_set_peak_meter_type(m->volmeter, true_peak_ ? TRUE_PEAK_METER : SAMPLE_PEAK_METER);
	obs_volmeter_add_callback(m->volmeter, on_levels, m.get());
	host_log::info("audio mixer: '%s' (%s) added", id.c_str(), obs_source_get_name(source));
	meters_.push_back(std::move(m));
	return true;
}

AudioMixer::Meter *AudioMixer::find(const std::string &id) const
{
	for (const auto &m : meters_)
		if (m->id == id)
			return m.get();
	return nullptr;
}

AudioChannelInfo AudioMixer::describe(const Meter &m)
{
	AudioChannelInfo info;
	info.id = m.id;
	info.role = m.role;
	info.name = obs_source_get_name(m.source);
	info.source_type = obs_source_get_id(m.source);
	info.advanced = audio_source::read(m.source);
	info.filters = obs_source_filter_count(m.source);
	if (audio_source::is_device_type(info.source_type.c_str())) {
		OBSDataAutoRelease s = obs_source_get_settings(m.source);
		info.device_id = obs_data_get_string(s, "device_id");
	}
	info.volume_mul = obs_source_get_volume(m.source);
	info.volume_db = info.volume_mul > 0.0f ? obs_mul_to_db(info.volume_mul) : -INFINITY;
	info.muted = obs_source_muted(m.source);
	info.active = obs_source_active(m.source);
	return info;
}

std::vector<AudioChannelInfo> AudioMixer::channels() const
{
	std::vector<AudioChannelInfo> out;
	for (const auto &m : meters_)
		out.push_back(describe(*m));
	return out;
}

bool AudioMixer::channel(const std::string &id, AudioChannelInfo &out) const
{
	const Meter *m = find(id);
	if (!m)
		return false;
	out = describe(*m);
	return true;
}

bool AudioMixer::set_volume_db(const std::string &id, float db)
{
	Meter *m = find(id);
	if (!m)
		return false;
	db = std::clamp(db, -96.0f, 26.0f); // gain up to +26 dB, as OBS
	obs_source_set_volume(m->source, db <= -96.0f ? 0.0f : obs_db_to_mul(db));
	return true;
}

bool AudioMixer::set_muted(const std::string &id, bool muted)
{
	Meter *m = find(id);
	if (!m)
		return false;
	obs_source_set_muted(m->source, muted);
	return true;
}

bool AudioMixer::set_advanced(const std::string &id, const audio_source::Advanced &a)
{
	Meter *m = find(id);
	if (!m)
		return false;
	audio_source::apply(m->source, a);
	return true;
}

obs_source_t *AudioMixer::source(const std::string &id) const
{
	const Meter *m = find(id);
	return m ? m->source.Get() : nullptr;
}

std::vector<AudioLevels> AudioMixer::levels() const
{
	std::vector<AudioLevels> out;
	for (const auto &m : meters_) {
		AudioLevels l;
		l.id = m->id;
		l.channels = m->channels.load(std::memory_order_relaxed);
		// No callback for 300 ms = no audio reaching the meter (source inactive): report silence.
		const bool stale = os_gettime_ns() - m->updated_ns.load(std::memory_order_relaxed) > 300000000ULL;
		for (int c = 0; c < 2; ++c) {
			l.magnitude_db[c] = stale ? -96.f : m->mag[c].load(std::memory_order_relaxed);
			l.peak_db[c] = stale ? -96.f : m->peak[c].load(std::memory_order_relaxed);
		}
		out.push_back(l);
	}
	return out;
}

bool AudioMixer::remove(const std::string &id)
{
	auto it = std::find_if(meters_.begin(), meters_.end(), [&](const auto &m) { return m->id == id; });
	if (it == meters_.end())
		return false;
	Meter &m = **it;
	obs_volmeter_remove_callback(m.volmeter, on_levels, &m);
	obs_volmeter_detach_source(m.volmeter);
	obs_volmeter_destroy(m.volmeter);
	host_log::info("audio mixer: '%s' removed", id.c_str());
	meters_.erase(it);
	return true;
}

void AudioMixer::release_all()
{
	for (auto &m : meters_) {
		// Remove the callback and detach before the source reference goes.
		obs_volmeter_remove_callback(m->volmeter, on_levels, m.get());
		obs_volmeter_detach_source(m->volmeter);
		obs_volmeter_destroy(m->volmeter);
		m->volmeter = nullptr;
	}
	meters_.clear();
}
