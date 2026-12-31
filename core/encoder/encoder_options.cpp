#include "encoder_options.hpp"

#include "source_properties.hpp"

#include <cstring>
#include <map>
#include <memory>

namespace encoder_options {
namespace {

struct Kind {
	const char *name;
	const char *id;
};
constexpr Kind kKinds[] = {
	{"nvenc", "obs_nvenc_h264_tex"}, {"hevc", "obs_nvenc_hevc_tex"}, {"av1", "obs_nvenc_av1_tex"},
	{"x264", "obs_x264"},            {"qsv", "obs_qsv11_v2"},        {"qsv_hevc", "obs_qsv11_hevc"},
	{"qsv_av1", "obs_qsv11_av1"},    {"amf", "h264_texture_amf"},    {"amf_hevc", "h265_texture_amf"},
	{"amf_av1", "av1_texture_amf"},   {"svt_av1", "ffmpeg_svt_av1"}, {"aom_av1", "ffmpeg_aom_av1"},
};

// Set from the preset's own fields (or internal to the plugin): never offered or accepted as options.
constexpr const char *kReserved[] = {"rate_control", "bitrate",        "keyint_sec",       "cqp",
				     "crf",          "target_quality", "repeat_headers",   "force_cuda_tex",
				     "disable_scenecut", "vfr"};

bool reserved(const char *key)
{
	for (const char *r : kReserved)
		if (std::strcmp(key, r) == 0)
			return true;
	return false;
}

struct PropsDeleter {
	void operator()(obs_properties_t *p) const { obs_properties_destroy(p); }
};
using Props = std::unique_ptr<obs_properties_t, PropsDeleter>;

Props properties(const std::string &kind)
{
	return Props(registered(kind) ? obs_get_encoder_properties(encoder_id(kind)) : nullptr);
}

} // namespace

bool known(const std::string &kind)
{
	for (const auto &k : kKinds)
		if (kind == k.name)
			return true;
	return false;
}

const char *encoder_id(const std::string &kind)
{
	for (const auto &k : kKinds)
		if (kind == k.name)
			return k.id;
	return kKinds[0].id;
}

bool registered(const std::string &kind)
{
	return known(kind) && obs_get_encoder_codec(encoder_id(kind)) != nullptr;
}

bool is_nvenc(const std::string &kind)
{
	return kind == "nvenc" || kind == "hevc" || kind == "av1";
}

bool is_h264(const std::string &kind)
{
	return kind == "nvenc" || kind == "x264" || kind == "qsv" || kind == "amf";
}

bool is_av1(const std::string &kind)
{
	return kind == "av1" || kind == "qsv_av1" || kind == "amf_av1" || kind == "svt_av1" || kind == "aom_av1";
}

const char *rate_control_value(const std::string &kind, const std::string &rc)
{
	if (rc == "vbr")
		return "VBR";
	if (rc == "cqp")
		return kind == "x264" ? "CRF" : "CQP";
	if (rc == "cqvbr")
		return "CQVBR";
	if (rc == "lossless") // x264 has no such mode: constant quality at factor 0 is lossless
		return kind == "x264" ? "CRF" : "lossless";
	if (rc == "abr")
		return "ABR";
	return "CBR"; // NVENC compares it case-sensitively for H.264 buffering SEI (nvenc.c)
}

bool rate_control_offered(const std::string &kind, const std::string &rc)
{
	const Props props = properties(kind);
	obs_property_t *p = props ? obs_properties_get(props.get(), "rate_control") : nullptr;
	const char *value = rate_control_value(kind, rc);
	for (size_t i = 0; p && i < obs_property_list_item_count(p); ++i)
		if (std::strcmp(obs_property_list_item_string(p, i), value) == 0)
			return true;
	return false;
}

void apply_rate(obs_data_t *s, const std::string &kind, const std::string &rc, int cq_level, int bitrate_kbps)
{
	obs_data_set_string(s, "rate_control", rate_control_value(kind, rc));
	obs_data_set_int(s, kind == "x264" ? "crf" : "cqp", kind == "x264" && rc == "lossless" ? 0 : cq_level);
	if (kind == "x264" && rc == "lossless")
		obs_data_set_string(s, "profile", ""); // only x264's High 4:4:4 Predictive profile can be lossless
	if (rc == "cqvbr")
		obs_data_set_int(s, "target_quality", cq_level);
	if (kind != "x264" && rc == "vbr")
		obs_data_set_int(s, "max_bitrate", bitrate_kbps * 3 / 2);
}

obs_data_t *describe(const std::string &kind, const std::string &rc, obs_data_t *chosen)
{
	obs_data_t *out = obs_data_create();
	OBSDataArrayAutoRelease list = obs_data_array_create();
	OBSDataArrayAutoRelease rates = obs_data_array_create();
	const Props props = properties(kind);
	if (props) {
		OBSDataAutoRelease work = obs_encoder_defaults(encoder_id(kind));
		if (!work)
			work = obs_data_create();
		if (!is_nvenc(kind) && kind != "x264") {
			// the plugin's own defaults
		} else if (is_nvenc(kind)) {
			obs_data_set_default_string(work, "preset", "p5");
		} else {
			obs_data_set_default_string(work, "preset", "veryfast");
		}
		if (chosen)
			obs_data_apply(work, chosen);
		obs_data_set_string(work, "rate_control", rate_control_value(kind, rc));
		obs_properties_apply_settings(props.get(), work);
		OBSDataArrayAutoRelease all = source_properties::describe_properties(props.get(), work);
		for (size_t i = 0; i < obs_data_array_count(all); ++i) {
			OBSDataAutoRelease p = obs_data_array_item(all, i);
			if (!reserved(obs_data_get_string(p, "name")))
				obs_data_array_push_back(list, p);
		}
		for (const char *name : {"cbr", "vbr", "cqp", "cqvbr", "lossless", "abr"}) {
			if (!rate_control_offered(kind, name))
				continue;
			OBSDataAutoRelease r = obs_data_create();
			obs_data_set_string(r, "value", name);
			obs_data_array_push_back(rates, r);
		}
	}
	obs_data_set_array(out, "properties", list);
	obs_data_set_array(out, "rateControls", rates);
	return out;
}

void strip_reserved(obs_data_t *settings)
{
	for (const char *key : kReserved)
		obs_data_erase(settings, key);
}

bool check(const std::string &kind, obs_data_t *chosen, obs_data_t *out, std::string &code, std::string &message)
{
	for (obs_data_item_t *it = obs_data_first(chosen); it; obs_data_item_next(&it)) {
		if (reserved(obs_data_item_get_name(it))) {
			code = "invalid_params";
			message = std::string("unknown_property|") + obs_data_item_get_name(it);
			obs_data_item_release(&it);
			return false;
		}
	}
	const Props props = properties(kind);
	if (!props) {
		code = "invalid_params";
		message = "encoder_unavailable|" + kind;
		return false;
	}
	return source_properties::check_properties(props.get(), chosen, out, code, message);
}

std::string canonical(obs_data_t *chosen)
{
	std::map<std::string, std::string> sorted;
	for (obs_data_item_t *it = chosen ? obs_data_first(chosen) : nullptr; it; obs_data_item_next(&it)) {
		std::string v;
		switch (obs_data_item_gettype(it)) {
		case OBS_DATA_STRING:
			v = obs_data_item_get_string(it);
			break;
		case OBS_DATA_BOOLEAN:
			v = obs_data_item_get_bool(it) ? "1" : "0";
			break;
		case OBS_DATA_NUMBER:
			v = obs_data_item_numtype(it) == OBS_DATA_NUM_INT ? std::to_string(obs_data_item_get_int(it))
									  : std::to_string(obs_data_item_get_double(it));
			break;
		default:
			continue;
		}
		sorted[obs_data_item_get_name(it)] = v;
	}
	std::string out;
	for (const auto &[k, v] : sorted)
		out += k + "=" + std::to_string(v.size()) + ":" + v + ";";
	return out;
}

} // namespace encoder_options
