#include "engine_hotkeys.hpp"

#include <cstring>
#include <vector>

namespace engine_hotkeys {
namespace {

constexpr size_t kMaxListed = 200;
constexpr size_t kMaxId = 384; // the longest argument a binding may hold

struct Found {
	std::string id, name, owner, kind, label;
	obs_hotkey_id hotkey;
};

template<class Weak, class Ref> std::string owner_name(void *registerer, Ref *(*get)(Weak *), const char *(*name)(const Ref *),
							 void (*release)(Ref *))
{
	Ref *ref = get(static_cast<Weak *>(registerer));
	if (!ref)
		return "";
	const char *n = name(ref);
	std::string out = n ? n : "";
	release(ref);
	return out;
}

std::vector<Found> collect()
{
	std::vector<Found> out;
	obs_enum_hotkeys(
		[](void *param, obs_hotkey_id id, obs_hotkey_t *key) {
			auto &list = *static_cast<std::vector<Found> *>(param);
			const char *name = obs_hotkey_get_name(key);
			if (!name || std::strncmp(name, "libobs.", 7) == 0 || std::strncmp(name, "libobs_", 7) == 0 ||
			    std::strncmp(name, "OBSBasic.", 9) == 0)
				return true;
			Found f;
			f.name = name;
			f.hotkey = id;
			const char *label = obs_hotkey_get_description(key);
			f.label = label ? label : "";
			void *r = obs_hotkey_get_registerer(key);
			switch (obs_hotkey_get_registerer_type(key)) {
			case OBS_HOTKEY_REGISTERER_SOURCE:
				f.kind = "source";
				f.owner = owner_name<obs_weak_source_t, obs_source_t>(r, obs_weak_source_get_source, obs_source_get_name,
										      obs_source_release);
				break;
			case OBS_HOTKEY_REGISTERER_OUTPUT:
				f.kind = "output";
				f.owner = owner_name<obs_weak_output_t, obs_output_t>(r, obs_weak_output_get_output, obs_output_get_name,
										      obs_output_release);
				break;
			case OBS_HOTKEY_REGISTERER_ENCODER:
				f.kind = "encoder";
				f.owner = owner_name<obs_weak_encoder_t, obs_encoder_t>(r, obs_weak_encoder_get_encoder,
											 obs_encoder_get_name, obs_encoder_release);
				break;
			case OBS_HOTKEY_REGISTERER_SERVICE:
				f.kind = "service";
				f.owner = owner_name<obs_weak_service_t, obs_service_t>(r, obs_weak_service_get_service,
											 obs_service_get_name, obs_service_release);
				break;
			default:
				f.kind = "frontend"; // scripts and plugins with no object of their own
				break;
			}
			f.id = f.kind + '\x1f' + f.owner + '\x1f' + f.name;
			if (f.id.size() <= kMaxId && list.size() < kMaxListed)
				list.push_back(std::move(f));
			return true;
		},
		&out);
	return out;
}

} // namespace

obs_data_array_t *list()
{
	obs_data_array_t *out = obs_data_array_create();
	for (const Found &f : collect()) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "id", f.id.c_str());
		obs_data_set_string(d, "name", f.label.empty() ? f.name.c_str() : f.label.c_str());
		obs_data_set_string(d, "owner", f.owner.c_str());
		obs_data_set_string(d, "kind", f.kind.c_str());
		obs_data_array_push_back(out, d);
	}
	return out;
}

bool trigger(const std::string &id)
{
	for (const Found &f : collect())
		if (f.id == id) {
			// libobs runs a named shortcut only while callbacks are "rerouted"; this program binds no
			// keys inside libobs, so nothing else is affected while it is on.
			obs_hotkey_enable_callback_rerouting(true);
			obs_hotkey_trigger_routed_callback(f.hotkey, true);
			obs_hotkey_trigger_routed_callback(f.hotkey, false);
			obs_hotkey_enable_callback_rerouting(false);
			return true;
		}
	return false;
}

} // namespace engine_hotkeys
