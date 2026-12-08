#pragma once

// Audio pieces shared by scene audio sources and the global audio channels
// (Phase 5.4). Main thread only.
//
// - Devices: WASAPI capture/render device lists read from the plugin's
//   property list (obs_get_source_properties: no source is created, nothing is
//   captured), and libobs' monitoring device list.
// - Advanced properties: monitoring, mono, balance, sync offset and the mixer
//   tracks of a source, read back from libobs.
// Filters (audio and video) are in core/scene/source_filters (Phase 5.5).

#include <obs.hpp>

#include <cstdint>
#include <string>
#include <vector>

namespace audio_source {

constexpr const char *kInputType = "wasapi_input_capture";            // microphone / line in
constexpr const char *kOutputType = "wasapi_output_capture";          // what a playback device plays (system audio)
constexpr const char *kProcessType = "wasapi_process_output_capture"; // one program's audio (Windows 10 2004+)
constexpr int kTracks = 6;                                             // MAX_AUDIO_MIXES

struct Device {
	std::string id; // WASAPI endpoint id, or "default"
	std::string name;
};

// Capture devices (input = true) or playback devices whose output can be
// captured (input = false). The first entry is "default" when any device exists.
std::vector<Device> list_devices(bool input);
// Playback devices for monitoring ("default" first).
std::vector<Device> list_monitoring_devices();
bool process_capture_available();
bool is_device_type(const char *type); // input or output capture (has a device_id)

// ---- advanced properties
struct Advanced {
	bool monitoring = false;
	bool mono = false;
	float balance = 0.5f;          // 0 = left, 0.5 = center, 1 = right
	int64_t sync_offset_ms = 0;    // -950 .. 20000 (libobs takes ns)
	uint32_t tracks = 0x1;         // bit n = track n+1
};
constexpr int64_t kSyncMinMs = -950;
constexpr int64_t kSyncMaxMs = 20000;

Advanced read(obs_source_t *source);
void apply(obs_source_t *source, const Advanced &a);
// Collection/preset document form: {monitoring, mono, balance, syncOffsetMs, tracks:[1..6]}.
obs_data_t *to_json(const Advanced &a); // caller releases
// Values of `in` override `base`; false (and `error` = field name) on a bad value.
bool from_json(obs_data_t *in, Advanced &base, std::string &error);

int self_test(); // JSON round trip and validation of the advanced properties

} // namespace audio_source
