#include "audio_source.hpp"

#include "host_log.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace audio_source {

std::vector<Device> list_devices(bool input)
{
	std::vector<Device> out;
	// The plugin fills its device list when the properties are created; with
	// no source instance (data = null) nothing is opened or captured.
	obs_properties_t *props = obs_get_source_properties(input ? kInputType : kOutputType);
	if (!props)
		return out;
	obs_property_t *p = obs_properties_get(props, "device_id");
	const size_t n = p ? obs_property_list_item_count(p) : 0;
	for (size_t i = 0; i < n; ++i) {
		const char *id = obs_property_list_item_string(p, i);
		const char *name = obs_property_list_item_name(p, i);
		if (id && *id)
			out.push_back({id, name ? name : id});
	}
	obs_properties_destroy(props);
	return out;
}

std::vector<Device> list_monitoring_devices()
{
	std::vector<Device> out;
	out.push_back({"default", "Default"}); // libobs' own default id (follows the Windows default device)
	obs_enum_audio_monitoring_devices(
		[](void *data, const char *name, const char *id) {
			if (id && *id && std::strcmp(id, "default") != 0)
				static_cast<std::vector<Device> *>(data)->push_back({id, name ? name : id});
			return true;
		},
		&out);
	return out;
}

bool process_capture_available()
{
	// Registered by win-wasapi only on Windows 10 2004 (build 19041) or later.
	return obs_source_get_display_name(kProcessType) != nullptr;
}

bool is_device_type(const char *type)
{
	return type && (std::strcmp(type, kInputType) == 0 || std::strcmp(type, kOutputType) == 0);
}

// ---------------------------------------------------------------- advanced

Advanced read(obs_source_t *s)
{
	Advanced a;
	a.monitoring = obs_source_get_monitoring_enabled(s);
	a.mono = (obs_source_get_flags(s) & OBS_SOURCE_FLAG_FORCE_MONO) != 0;
	a.balance = obs_source_get_balance_value(s);
	a.sync_offset_ms = obs_source_get_sync_offset(s) / 1000000;
	a.tracks = obs_source_get_audio_mixers(s) & ((1u << kTracks) - 1);
	return a;
}

void apply(obs_source_t *s, const Advanced &a)
{
	if (obs_source_get_monitoring_enabled(s) != a.monitoring)
		obs_source_set_monitoring_enabled(s, a.monitoring);
	uint32_t flags = obs_source_get_flags(s);
	flags = a.mono ? (flags | OBS_SOURCE_FLAG_FORCE_MONO) : (flags & ~static_cast<uint32_t>(OBS_SOURCE_FLAG_FORCE_MONO));
	obs_source_set_flags(s, flags);
	obs_source_set_balance_value(s, a.balance);
	obs_source_set_sync_offset(s, a.sync_offset_ms * 1000000);
	obs_source_set_audio_mixers(s, a.tracks & ((1u << kTracks) - 1));
}

obs_data_t *to_json(const Advanced &a)
{
	obs_data_t *d = obs_data_create();
	obs_data_set_bool(d, "monitoring", a.monitoring);
	obs_data_set_bool(d, "mono", a.mono);
	obs_data_set_double(d, "balance", std::round(static_cast<double>(a.balance) * 1000.0) / 1000.0);
	obs_data_set_int(d, "syncOffsetMs", a.sync_offset_ms);
	OBSDataArrayAutoRelease tracks = obs_data_array_create();
	for (int t = 0; t < kTracks; ++t)
		if (a.tracks & (1u << t)) {
			OBSDataAutoRelease it = obs_data_create();
			obs_data_set_int(it, "track", t + 1);
			obs_data_array_push_back(tracks, it);
		}
	obs_data_set_array(d, "tracks", tracks);
	return d;
}

bool from_json(obs_data_t *in, Advanced &a, std::string &error)
{
	if (!in)
		return true;
	const auto is = [&](const char *k, obs_data_type t) {
		obs_data_item_t *item = obs_data_item_byname(in, k);
		const bool present = item && obs_data_item_has_user_value(item);
		const bool ok = present && obs_data_item_gettype(item) == t;
		const bool wrong = present && !ok;
		obs_data_item_release(&item);
		if (wrong)
			error = k;
		return ok;
	};
	if (is("monitoring", OBS_DATA_BOOLEAN))
		a.monitoring = obs_data_get_bool(in, "monitoring");
	if (is("mono", OBS_DATA_BOOLEAN))
		a.mono = obs_data_get_bool(in, "mono");
	if (is("balance", OBS_DATA_NUMBER)) {
		const double b = obs_data_get_double(in, "balance");
		if (!std::isfinite(b) || b < 0.0 || b > 1.0) {
			error = "balance";
			return false;
		}
		a.balance = static_cast<float>(b);
	}
	if (is("syncOffsetMs", OBS_DATA_NUMBER)) {
		const double v = obs_data_get_double(in, "syncOffsetMs");
		if (!std::isfinite(v) || v != std::floor(v) || v < kSyncMinMs || v > kSyncMaxMs) {
			error = "syncOffsetMs";
			return false;
		}
		a.sync_offset_ms = static_cast<int64_t>(v);
	}
	if (is("tracks", OBS_DATA_ARRAY)) {
		OBSDataArrayAutoRelease arr = obs_data_get_array(in, "tracks");
		uint32_t mask = 0;
		for (size_t i = 0; i < obs_data_array_count(arr); ++i) {
			OBSDataAutoRelease it = obs_data_array_item(arr, i);
			const long long t = obs_data_get_int(it, "track");
			if (t < 1 || t > kTracks) {
				error = "tracks";
				return false;
			}
			mask |= 1u << (t - 1);
		}
		a.tracks = mask;
	}
	return error.empty();
}

// ---------------------------------------------------------------- self test

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s audio_source: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	Advanced a;
	a.monitoring = true;
	a.mono = true;
	a.balance = 0.25f;
	a.sync_offset_ms = -120;
	a.tracks = 0x5; // tracks 1 and 3
	OBSDataAutoRelease j = to_json(a);
	Advanced b;
	std::string err;
	check(from_json(j, b, err) && b.monitoring && b.mono && std::fabs(b.balance - 0.25f) < 1e-6f && b.sync_offset_ms == -120 &&
		      b.tracks == 0x5,
	      "advanced round trip");
	const auto rejects = [&](const char *json, const char *field) {
		OBSDataAutoRelease d = obs_data_create_from_json(json);
		Advanced c;
		std::string e;
		return !from_json(d, c, e) && e == field;
	};
	check(rejects("{\"balance\":1.5}", "balance"), "balance out of range rejected");
	check(rejects("{\"syncOffsetMs\":-1000}", "syncOffsetMs"), "sync offset below -950 rejected");
	check(rejects("{\"syncOffsetMs\":12.5}", "syncOffsetMs"), "fractional sync offset rejected");
	check(rejects("{\"tracks\":[{\"track\":7}]}", "tracks"), "track 7 rejected");
	check(rejects("{\"mono\":\"yes\"}", "mono"), "wrong type rejected");
	OBSDataAutoRelease empty = obs_data_create_from_json("{\"tracks\":[]}");
	Advanced c;
	check(from_json(empty, c, err) && c.tracks == 0, "no tracks allowed (source mixed nowhere)");
	return failures;
}

} // namespace audio_source
