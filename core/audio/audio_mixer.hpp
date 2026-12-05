#pragma once

// Audio sources shown in the mixer: volume, mute and live level meters.
// Volume/mute calls and reads run on the main thread. The level meter
// callback runs on the libobs audio thread and only stores numbers in
// atomics; the main thread reads them at its own pace (no queue flooding,
// no waiting on the UI from an engine thread).

#include <obs.hpp>

#include <array>
#include <atomic>
#include <memory>
#include <string>
#include <vector>

struct AudioChannelInfo {
	std::string id;   // application id
	std::string name; // source name
	float volume_db = 0.0f;
	float volume_mul = 1.0f;
	bool muted = false;
	bool active = false; // currently mixed into the program output
};

struct AudioLevels {
	std::string id;
	std::array<float, 2> magnitude_db{-96.f, -96.f}; // RMS-like
	std::array<float, 2> peak_db{-96.f, -96.f};
	int channels = 0;
};

class AudioMixer {
public:
	AudioMixer() = default;
	~AudioMixer();
	AudioMixer(const AudioMixer &) = delete;
	AudioMixer &operator=(const AudioMixer &) = delete;

	// Adds a source that has audio and attaches a level meter to it.
	bool add(const std::string &id, obs_source_t *source);
	// Detaches the meter (the source was removed from the scene collection).
	bool remove(const std::string &id);
	bool has(const std::string &id) const { return find(id) != nullptr; }
	std::vector<AudioChannelInfo> channels() const;
	bool channel(const std::string &id, AudioChannelInfo &out) const;
	bool set_volume_db(const std::string &id, float db);
	bool set_muted(const std::string &id, bool muted);
	std::vector<AudioLevels> levels() const;
	void release_all();

private:
	struct Meter {
		std::string id;
		OBSSource source;
		obs_volmeter_t *volmeter = nullptr;
		std::atomic<float> mag[2] = {-96.f, -96.f};
		std::atomic<float> peak[2] = {-96.f, -96.f};
		std::atomic<int> channels{0};
		std::atomic<uint64_t> updated_ns{0}; // os_gettime_ns of the last callback
	};
	static void on_levels(void *param, const float magnitude[MAX_AUDIO_CHANNELS], const float peak[MAX_AUDIO_CHANNELS],
			      const float input_peak[MAX_AUDIO_CHANNELS]);
	Meter *find(const std::string &id) const;
	static AudioChannelInfo describe(const Meter &m);

	std::vector<std::unique_ptr<Meter>> meters_;
};
