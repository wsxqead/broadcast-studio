#pragma once

// Global audio channels (Phase 5.4): audio that is on air in every scene,
// like OBS' "Desktop Audio" and "Mic/Aux". One private WASAPI source per
// enabled slot, put on a libobs output channel (always active, so it is mixed
// and captured whatever scene is shown). The device ids come from the audio
// preset; "disabled" means no source at all (nothing is opened or captured).
// Main thread only.

#include "audio_source.hpp"

#include <obs.hpp>

#include <string>
#include <vector>

class GlobalAudio {
public:
	struct Slot {
		const char *name;    // "desktop" | "mic"
		const char *type;    // WASAPI source type
		uint32_t channel;    // libobs output channel (OBS uses 1 for desktop audio, 3 for the first mic)
		const char *label;   // default source name (data; the UI shows its own text for the role)
	};
	static const std::vector<Slot> &slots();
	static std::string channel_id(const std::string &slot) { return "global:" + slot; }
	static bool is_channel_id(const std::string &id) { return id.rfind("global:", 0) == 0; }

	GlobalAudio() = default;
	~GlobalAudio();
	GlobalAudio(const GlobalAudio &) = delete;
	GlobalAudio &operator=(const GlobalAudio &) = delete;

	// device: "disabled", "default" or a WASAPI endpoint id. `state` (may be
	// null) = {volumeDb, muted, audio:{...}, filters:[...]} applied when the
	// source is created. A device change keeps the source and its state.
	// Returns true when the slot now has a source.
	bool configure(const std::string &slot, const std::string &device, obs_data_t *state);
	obs_source_t *source(const std::string &slot) const; // borrowed, nullptr when disabled
	obs_source_t *by_channel_id(const std::string &id) const;
	std::string device(const std::string &slot) const;   // "disabled" when there is no source
	// State document of an enabled slot (caller releases), null when disabled.
	obs_data_t *save_state(const std::string &slot) const;
	void release_all();

private:
	struct Entry {
		std::string slot;
		uint32_t channel = 0;
		OBSSource source;
	};
	Entry *find(const std::string &slot);
	const Entry *find(const std::string &slot) const;
	std::vector<Entry> entries_;
};
