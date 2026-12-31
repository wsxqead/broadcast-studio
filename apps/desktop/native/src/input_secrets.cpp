#include "input_secrets.hpp"

#include "credential_store.hpp"
#include "host_log.hpp"
#include "url_redact.hpp"

#include <algorithm>

namespace input_secrets {

namespace {

constexpr const char *kReference = "onframe-secret:";

std::string credential_id(const std::string &collection_id, const std::string &source_id)
{
	return "input:" + collection_id + ":" + source_id;
}

// The passphrase on its own is also masked in every later log line.
void mask_in_logs(const std::string &input)
{
	const auto at = input.find("passphrase=");
	if (at == std::string::npos)
		return;
	const auto from = at + 11;
	const auto to = input.find('&', from);
	host_log::add_secret(input.substr(from, to == std::string::npos ? std::string::npos : to - from));
}

// Settings objects may be shared with the running source: always edit a copy.
void set_input(obs_data_t *entry, obs_data_t *settings, const std::string &input)
{
	OBSDataAutoRelease copy = obs_data_create_from_json(obs_data_get_json(settings));
	obs_data_set_string(copy, "input", input.c_str());
	obs_data_set_obj(entry, "settings", copy);
}

} // namespace

bool is_secret_input(const std::string &input)
{
	if (input.find("://") == std::string::npos)
		return false;
	bool changed = false;
	url_redact::redact(input, changed);
	if (changed)
		return true;
	// SRT access control "streamid=action:path:user:password" (relay servers).
	const auto at = input.find("streamid=");
	if (at == std::string::npos)
		return false;
	const auto end = input.find('&', at);
	const std::string id = input.substr(at, end == std::string::npos ? std::string::npos : end - at);
	return std::count(id.begin(), id.end(), ':') >= 3;
}

void hide(obs_data_array_t *sources, const std::string &collection_id)
{
	for (size_t i = 0; i < obs_data_array_count(sources); ++i) {
		OBSDataAutoRelease entry = obs_data_array_item(sources, i);
		OBSDataAutoRelease settings = obs_data_get_obj(entry, "settings");
		if (!settings)
			continue;
		const std::string input = obs_data_get_string(settings, "input");
		if (!is_secret_input(input))
			continue;
		const std::string id = credential_id(collection_id, obs_data_get_string(entry, "id"));
		mask_in_logs(input);
		std::string stored, error;
		const bool same = credential_store::get(id, stored) && stored == input;
		if (same || credential_store::set(id, input, error, "media input address")) {
			set_input(entry, settings, kReference + id);
		} else {
			host_log::error("settings: input address not stored (%s): it is not saved", error.c_str());
			set_input(entry, settings, "");
		}
	}
}

void reveal(obs_data_t *collection)
{
	OBSDataArrayAutoRelease sources = obs_data_get_array(collection, "sources");
	for (size_t i = 0; i < obs_data_array_count(sources); ++i) {
		OBSDataAutoRelease entry = obs_data_array_item(sources, i);
		OBSDataAutoRelease settings = obs_data_get_obj(entry, "settings");
		if (!settings)
			continue;
		const std::string input = obs_data_get_string(settings, "input");
		if (input.rfind(kReference, 0) != 0)
			continue;
		std::string value;
		if (!credential_store::get(input.substr(std::string(kReference).size()), value))
			value.clear();
		mask_in_logs(value);
		set_input(entry, settings, value);
	}
}

} // namespace input_secrets
