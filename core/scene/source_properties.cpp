#include "source_properties.hpp"

#include <cmath>
#include <cstring>
#include <memory>
#include <vector>

namespace source_properties {
namespace {

struct PropsDeleter {
	void operator()(obs_properties_t *p) const { obs_properties_destroy(p); }
};
using Props = std::unique_ptr<obs_properties_t, PropsDeleter>;

// Buttons that may be pressed from the UI: {source type, button name}.
constexpr const char *kButtons[][2] = {
	{"browser_source", "refreshnocache"},
	// Capture devices: the driver's own dialogs, and releasing / taking the device again (OBS's buttons).
	{"dshow_input", "activate"},
	{"dshow_input", "video_config"},
	{"dshow_input", "xbar_config"},
	{"vst_filter", "open_vst_settings"},
	{"vst_filter", "close_vst_settings"},
};

constexpr size_t kMaxText = 60 * 1024; // the protocol message limit is 64 KiB
constexpr size_t kMaxPath = 4096;

bool button_allowed(obs_source_t *source, const char *name)
{
	for (const auto &b : kButtons)
		if (std::strcmp(obs_source_get_id(source), b[0]) == 0 && std::strcmp(name, b[1]) == 0)
			return true;
	return false;
}

const char *safe(const char *s)
{
	return s ? s : "";
}

// Properties as libobs shows them for the current settings (modified
// callbacks run, e.g. browser "local file" switches URL/file fields).
Props load(obs_source_t *source, obs_data_t *settings)
{
	Props props(obs_source_properties(source));
	if (props)
		obs_properties_apply_settings(props.get(), settings);
	return props;
}

obs_property_t *find(obs_properties_t *props, const char *name)
{
	for (obs_property_t *p = obs_properties_first(props); p; obs_property_next(&p)) {
		if (std::strcmp(obs_property_name(p), name) == 0)
			return p;
		if (obs_property_get_type(p) == OBS_PROPERTY_GROUP)
			if (obs_property_t *c = find(obs_property_group_content(p), name))
				return c;
	}
	return nullptr;
}

// A property is usable when it and every group around it are visible and enabled.
bool usable(obs_properties_t *props, const char *name, obs_property_t **found)
{
	for (obs_property_t *p = obs_properties_first(props); p; obs_property_next(&p)) {
		const bool ok = obs_property_visible(p) && obs_property_enabled(p);
		if (std::strcmp(obs_property_name(p), name) == 0) {
			*found = p;
			return ok;
		}
		if (obs_property_get_type(p) == OBS_PROPERTY_GROUP) {
			obs_property_t *inner = nullptr;
			const bool inner_ok = usable(obs_property_group_content(p), name, &inner);
			if (inner) {
				*found = inner;
				return ok && inner_ok;
			}
		}
	}
	return false;
}

const char *combo_format_name(obs_combo_format f)
{
	switch (f) {
	case OBS_COMBO_FORMAT_INT:
		return "int";
	case OBS_COMBO_FORMAT_FLOAT:
		return "float";
	case OBS_COMBO_FORMAT_BOOL:
		return "bool";
	default:
		return "string";
	}
}

void describe_list(obs_property_t *p, obs_data_t *d, obs_data_t *settings, const char *name)
{
	const obs_combo_format fmt = obs_property_list_format(p);
	const obs_combo_type ct = obs_property_list_type(p);
	obs_data_set_string(d, "comboType", ct == OBS_COMBO_TYPE_EDITABLE ? "editable" : ct == OBS_COMBO_TYPE_RADIO ? "radio" : "list");
	obs_data_set_string(d, "format", combo_format_name(fmt));
	OBSDataArrayAutoRelease items = obs_data_array_create();
	for (size_t i = 0; i < obs_property_list_item_count(p); ++i) {
		OBSDataAutoRelease it = obs_data_create();
		obs_data_set_string(it, "label", safe(obs_property_list_item_name(p, i)));
		obs_data_set_bool(it, "disabled", obs_property_list_item_disabled(p, i));
		switch (fmt) {
		case OBS_COMBO_FORMAT_INT:
			obs_data_set_int(it, "value", obs_property_list_item_int(p, i));
			break;
		case OBS_COMBO_FORMAT_FLOAT:
			obs_data_set_double(it, "value", obs_property_list_item_float(p, i));
			break;
		case OBS_COMBO_FORMAT_BOOL:
			obs_data_set_bool(it, "value", obs_property_list_item_bool(p, i));
			break;
		default:
			obs_data_set_string(it, "value", safe(obs_property_list_item_string(p, i)));
		}
		obs_data_array_push_back(items, it);
	}
	obs_data_set_array(d, "items", items);
	switch (fmt) {
	case OBS_COMBO_FORMAT_INT:
		obs_data_set_int(d, "value", obs_data_get_int(settings, name));
		break;
	case OBS_COMBO_FORMAT_FLOAT:
		obs_data_set_double(d, "value", obs_data_get_double(settings, name));
		break;
	case OBS_COMBO_FORMAT_BOOL:
		obs_data_set_bool(d, "value", obs_data_get_bool(settings, name));
		break;
	default:
		obs_data_set_string(d, "value", obs_data_get_string(settings, name));
	}
}

void describe_all(obs_properties_t *props, obs_data_t *settings, obs_source_t *source, obs_data_array_t *out)
{
	for (obs_property_t *p = obs_properties_first(props); p; obs_property_next(&p)) {
		if (!obs_property_visible(p))
			continue;
		const char *name = obs_property_name(p);
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "name", name);
		obs_data_set_string(d, "label", safe(obs_property_description(p)));
		if (const char *ld = obs_property_long_description(p))
			obs_data_set_string(d, "longDescription", ld);
		obs_data_set_bool(d, "enabled", obs_property_enabled(p));
		switch (obs_property_get_type(p)) {
		case OBS_PROPERTY_BOOL:
			obs_data_set_string(d, "type", "bool");
			obs_data_set_bool(d, "value", obs_data_get_bool(settings, name));
			break;
		case OBS_PROPERTY_INT:
			obs_data_set_string(d, "type", "int");
			obs_data_set_int(d, "min", obs_property_int_min(p));
			obs_data_set_int(d, "max", obs_property_int_max(p));
			obs_data_set_int(d, "step", obs_property_int_step(p));
			obs_data_set_bool(d, "slider", obs_property_int_type(p) == OBS_NUMBER_SLIDER);
			obs_data_set_string(d, "suffix", safe(obs_property_int_suffix(p)));
			obs_data_set_int(d, "value", obs_data_get_int(settings, name));
			break;
		case OBS_PROPERTY_FLOAT:
			obs_data_set_string(d, "type", "float");
			obs_data_set_double(d, "min", obs_property_float_min(p));
			obs_data_set_double(d, "max", obs_property_float_max(p));
			obs_data_set_double(d, "step", obs_property_float_step(p));
			obs_data_set_bool(d, "slider", obs_property_float_type(p) == OBS_NUMBER_SLIDER);
			obs_data_set_string(d, "suffix", safe(obs_property_float_suffix(p)));
			obs_data_set_double(d, "value", obs_data_get_double(settings, name));
			break;
		case OBS_PROPERTY_TEXT: {
			obs_data_set_string(d, "type", "text");
			const obs_text_type tt = obs_property_text_type(p);
			obs_data_set_string(d, "textType", tt == OBS_TEXT_PASSWORD    ? "password"
							   : tt == OBS_TEXT_MULTILINE ? "multiline"
							   : tt == OBS_TEXT_INFO      ? "info"
										      : "default");
			obs_data_set_bool(d, "monospace", obs_property_text_monospace(p));
			if (tt == OBS_TEXT_INFO) {
				const obs_text_info_type it = obs_property_text_info_type(p);
				obs_data_set_string(d, "infoType", it == OBS_TEXT_INFO_WARNING ? "warning"
								   : it == OBS_TEXT_INFO_ERROR ? "error"
											       : "normal");
			} else if (tt != OBS_TEXT_PASSWORD) {
				obs_data_set_string(d, "value", obs_data_get_string(settings, name));
			} else {
				// Password fields: the value is not sent to the UI (it can only be replaced).
				obs_data_set_bool(d, "hasValue", *obs_data_get_string(settings, name) != '\0');
			}
			break;
		}
		case OBS_PROPERTY_PATH: {
			obs_data_set_string(d, "type", "path");
			const obs_path_type pt = obs_property_path_type(p);
			obs_data_set_string(d, "pathType", pt == OBS_PATH_DIRECTORY ? "dir" : pt == OBS_PATH_FILE_SAVE ? "save" : "open");
			obs_data_set_string(d, "filter", safe(obs_property_path_filter(p)));
			obs_data_set_string(d, "defaultPath", safe(obs_property_path_default_path(p)));
			obs_data_set_string(d, "value", obs_data_get_string(settings, name));
			break;
		}
		case OBS_PROPERTY_LIST:
			obs_data_set_string(d, "type", "list");
			describe_list(p, d, settings, name);
			break;
		case OBS_PROPERTY_COLOR:
		case OBS_PROPERTY_COLOR_ALPHA:
			obs_data_set_string(d, "type", obs_property_get_type(p) == OBS_PROPERTY_COLOR ? "color" : "colorAlpha");
			obs_data_set_int(d, "value", obs_data_get_int(settings, name) & 0xFFFFFFFFLL);
			break;
		case OBS_PROPERTY_FONT: {
			obs_data_set_string(d, "type", "font");
			OBSDataAutoRelease f = obs_data_get_obj(settings, name); // user value or default
			OBSDataAutoRelease v = obs_data_create();
			obs_data_set_string(v, "face", f ? obs_data_get_string(f, "face") : "");
			obs_data_set_int(v, "size", f ? obs_data_get_int(f, "size") : 0);
			obs_data_set_string(v, "style", f ? obs_data_get_string(f, "style") : "");
			obs_data_set_int(v, "flags", f ? obs_data_get_int(f, "flags") : 0);
			obs_data_set_obj(d, "value", v);
			break;
		}
		case OBS_PROPERTY_BUTTON:
			obs_data_set_string(d, "type", "button");
			obs_data_set_bool(d, "allowed", source && obs_property_button_type(p) == OBS_BUTTON_DEFAULT && button_allowed(source, name));
			break;
		case OBS_PROPERTY_GROUP: {
			obs_data_set_string(d, "type", "group");
			const bool checkable = obs_property_group_type(p) == OBS_GROUP_CHECKABLE;
			obs_data_set_bool(d, "checkable", checkable);
			if (checkable)
				obs_data_set_bool(d, "value", obs_data_get_bool(settings, name));
			OBSDataArrayAutoRelease children = obs_data_array_create();
			describe_all(obs_property_group_content(p), settings, source, children);
			obs_data_set_array(d, "children", children);
			break;
		}
		case OBS_PROPERTY_EDITABLE_LIST: {
			const obs_editable_list_type lt = obs_property_editable_list_type(p);
			obs_data_set_string(d, "type", "editableList");
			obs_data_set_string(d, "listType", lt == OBS_EDITABLE_LIST_TYPE_STRINGS ? "strings"
							   : lt == OBS_EDITABLE_LIST_TYPE_FILES ? "files"
												: "files_and_urls");
			obs_data_set_string(d, "filter", safe(obs_property_editable_list_filter(p)));
			obs_data_set_string(d, "defaultPath", safe(obs_property_editable_list_default_path(p)));
			// The settings form is [{value, hidden, selected}]; the UI edits the values.
			OBSDataArrayAutoRelease value = obs_data_get_array(settings, name);
			OBSDataArrayAutoRelease items = obs_data_array_create();
			for (size_t i = 0; value && i < obs_data_array_count(value); ++i) {
				OBSDataAutoRelease in = obs_data_array_item(value, i);
				OBSDataAutoRelease it = obs_data_create();
				obs_data_set_string(it, "value", obs_data_get_string(in, "value"));
				obs_data_array_push_back(items, it);
			}
			obs_data_set_array(d, "value", items);
			break;
		}
		case OBS_PROPERTY_FRAME_RATE:
			obs_data_set_string(d, "type", "unsupported");
			obs_data_set_string(d, "kind", "frame_rate");
			break;
		default:
			obs_data_set_string(d, "type", "unsupported");
			obs_data_set_string(d, "kind", "unknown");
		}
		obs_data_array_push_back(out, d);
	}
}

bool fail(std::string &code, std::string &message, const char *c, const char *reason, const std::string &detail)
{
	code = c;
	message = std::string(reason) + "|" + detail;
	return false;
}

bool number_of(obs_data_item_t *item, double &v, bool &integer)
{
	if (obs_data_item_gettype(item) != OBS_DATA_NUMBER)
		return false;
	integer = obs_data_item_numtype(item) == OBS_DATA_NUM_INT;
	v = integer ? static_cast<double>(obs_data_item_get_int(item)) : obs_data_item_get_double(item);
	if (!integer && std::isfinite(v) && std::floor(v) == v)
		integer = true; // 3.0 from JSON
	return std::isfinite(v);
}

bool string_of(obs_data_item_t *item, std::string &v, size_t max)
{
	if (obs_data_item_gettype(item) != OBS_DATA_STRING)
		return false;
	v = safe(obs_data_item_get_string(item));
	return v.size() <= max;
}

// Validates one value and stores it in `upd` (and `work`, the settings the next round sees).
bool check_value(obs_property_t *p, obs_data_item_t *item, const char *name, obs_data_t *upd, obs_data_t *work,
		 std::string &code, std::string &message)
{
	const std::string label = safe(obs_property_description(p));
	const auto bad = [&](const char *reason = "invalid_value") {
		return fail(code, message, "invalid_params", reason, label.empty() ? name : label);
	};
	const auto both = [&](auto setter) {
		setter(upd);
		setter(work);
	};
	double num = 0;
	bool integer = false;
	std::string s;
	switch (obs_property_get_type(p)) {
	case OBS_PROPERTY_BOOL:
	case OBS_PROPERTY_GROUP: // checkable group: its own bool
		if (obs_property_get_type(p) == OBS_PROPERTY_GROUP && obs_property_group_type(p) != OBS_GROUP_CHECKABLE)
			return bad("unsupported_property");
		if (obs_data_item_gettype(item) != OBS_DATA_BOOLEAN)
			return bad();
		both([&](obs_data_t *d) { obs_data_set_bool(d, name, obs_data_item_get_bool(item)); });
		return true;
	case OBS_PROPERTY_INT:
		if (!number_of(item, num, integer) || !integer)
			return bad();
		if (num < obs_property_int_min(p) || num > obs_property_int_max(p))
			return bad("out_of_range");
		both([&](obs_data_t *d) { obs_data_set_int(d, name, static_cast<long long>(num)); });
		return true;
	case OBS_PROPERTY_FLOAT:
		if (!number_of(item, num, integer))
			return bad();
		if (num < obs_property_float_min(p) - 1e-9 || num > obs_property_float_max(p) + 1e-9)
			return bad("out_of_range");
		both([&](obs_data_t *d) { obs_data_set_double(d, name, num); });
		return true;
	case OBS_PROPERTY_TEXT:
		if (obs_property_text_type(p) == OBS_TEXT_INFO)
			return bad("unsupported_property");
		if (!string_of(item, s, kMaxText))
			return bad();
		both([&](obs_data_t *d) { obs_data_set_string(d, name, s.c_str()); });
		return true;
	case OBS_PROPERTY_PATH:
		if (!string_of(item, s, kMaxPath))
			return bad();
		both([&](obs_data_t *d) { obs_data_set_string(d, name, s.c_str()); });
		return true;
	case OBS_PROPERTY_COLOR:
	case OBS_PROPERTY_COLOR_ALPHA:
		if (!number_of(item, num, integer) || !integer || num < 0 || num > 4294967295.0)
			return bad();
		both([&](obs_data_t *d) { obs_data_set_int(d, name, static_cast<long long>(num)); });
		return true;
	case OBS_PROPERTY_FONT: {
		if (obs_data_item_gettype(item) != OBS_DATA_OBJECT)
			return bad();
		OBSDataAutoRelease in = obs_data_item_get_obj(item);
		const std::string face = obs_data_get_string(in, "face");
		const std::string style = obs_data_get_string(in, "style");
		const long long size = obs_data_get_int(in, "size");
		const long long flags = obs_data_get_int(in, "flags");
		if (face.empty() || face.size() > 256 || style.size() > 64 || size < 1 || size > 1024 || flags < 0 || flags > 15)
			return bad();
		both([&](obs_data_t *d) {
			OBSDataAutoRelease f = obs_data_create();
			obs_data_set_string(f, "face", face.c_str());
			obs_data_set_string(f, "style", style.c_str());
			obs_data_set_int(f, "size", size);
			obs_data_set_int(f, "flags", flags);
			obs_data_set_obj(d, name, f);
		});
		return true;
	}
	case OBS_PROPERTY_LIST: {
		const obs_combo_format fmt = obs_property_list_format(p);
		const bool editable = obs_property_list_type(p) == OBS_COMBO_TYPE_EDITABLE;
		bool found = false;
		if (fmt == OBS_COMBO_FORMAT_STRING) {
			if (!string_of(item, s, kMaxPath))
				return bad();
			for (size_t i = 0; i < obs_property_list_item_count(p) && !found; ++i)
				found = !obs_property_list_item_disabled(p, i) && s == safe(obs_property_list_item_string(p, i));
			if (!found && !editable)
				return bad("not_in_list");
			both([&](obs_data_t *d) { obs_data_set_string(d, name, s.c_str()); });
			return true;
		}
		if (fmt == OBS_COMBO_FORMAT_BOOL) {
			if (obs_data_item_gettype(item) != OBS_DATA_BOOLEAN)
				return bad();
			both([&](obs_data_t *d) { obs_data_set_bool(d, name, obs_data_item_get_bool(item)); });
			return true;
		}
		if (!number_of(item, num, integer) || (fmt == OBS_COMBO_FORMAT_INT && !integer))
			return bad();
		for (size_t i = 0; i < obs_property_list_item_count(p) && !found; ++i) {
			const double v = fmt == OBS_COMBO_FORMAT_INT ? static_cast<double>(obs_property_list_item_int(p, i))
								     : obs_property_list_item_float(p, i);
			found = !obs_property_list_item_disabled(p, i) && std::fabs(v - num) < 1e-9;
		}
		if (!found && !editable)
			return bad("not_in_list");
		both([&](obs_data_t *d) {
			if (fmt == OBS_COMBO_FORMAT_INT)
				obs_data_set_int(d, name, static_cast<long long>(num));
			else
				obs_data_set_double(d, name, num);
		});
		return true;
	}
	case OBS_PROPERTY_EDITABLE_LIST: {
		if (obs_data_item_gettype(item) != OBS_DATA_ARRAY)
			return bad();
		OBSDataArrayAutoRelease in = obs_data_item_get_array(item);
		if (obs_data_array_count(in) > 500)
			return bad("limit");
		OBSDataArrayAutoRelease clean = obs_data_array_create();
		for (size_t i = 0; i < obs_data_array_count(in); ++i) {
			OBSDataAutoRelease one = obs_data_array_item(in, i);
			const std::string value = obs_data_get_string(one, "value");
			if (value.empty() || value.size() > kMaxPath)
				return bad();
			OBSDataAutoRelease o = obs_data_create();
			obs_data_set_string(o, "value", value.c_str());
			obs_data_array_push_back(clean, o);
		}
		both([&](obs_data_t *d) { obs_data_set_array(d, name, clean); });
		return true;
	}
	default:
		return bad("unsupported_property");
	}
}

} // namespace

obs_data_t *describe(obs_source_t *source)
{
	obs_data_t *out = obs_data_create();
	OBSDataAutoRelease settings = obs_source_get_settings(source);
	Props props = load(source, settings);
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	if (props)
		describe_all(props.get(), settings, source, arr);
	obs_data_set_array(out, "properties", arr);
	return out;
}

bool apply(obs_source_t *source, obs_data_t *changes, std::string &code, std::string &message)
{
	OBSDataAutoRelease current = obs_source_get_settings(source);
	// Defaults first: the JSON of the settings holds only user values, and visibility
	// rules must see the defaults too (media "local file" is on by default).
	OBSDataAutoRelease work = obs_get_source_defaults(obs_source_get_id(source));
	if (!work)
		work = obs_data_create();
	OBSDataAutoRelease user = obs_data_create_from_json(obs_data_get_json(current));
	obs_data_apply(work, user);
	Props props = load(source, work);
	if (!props)
		return fail(code, message, "rejected", "no_properties", obs_source_get_name(source));
	std::vector<std::string> pending;
	for (obs_data_item_t *it = obs_data_first(changes); it; obs_data_item_next(&it))
		pending.emplace_back(obs_data_item_get_name(it));
	if (pending.empty() || pending.size() > 256)
		return fail(code, message, "invalid_params", "invalid", "settings");
	OBSDataAutoRelease upd = obs_data_create();
	// A change can make another property visible (e.g. "local file" shows the
	// file field): values are taken in rounds, re-evaluating visibility.
	for (int round = 0; round < 4 && !pending.empty(); ++round) {
		std::vector<std::string> later;
		for (const auto &name : pending) {
			obs_property_t *p = nullptr;
			if (!usable(props.get(), name.c_str(), &p)) {
				later.push_back(name); // refused below if no round makes it usable
				continue;
			}
			if (obs_property_get_type(p) == OBS_PROPERTY_BUTTON || obs_property_get_type(p) == OBS_PROPERTY_FRAME_RATE)
				return fail(code, message, "invalid_params", "unsupported_property", safe(obs_property_description(p)));
			obs_data_item_t *item = obs_data_item_byname(changes, name.c_str());
			const bool ok = check_value(p, item, name.c_str(), upd, work, code, message);
			obs_data_item_release(&item);
			if (!ok)
				return false;
		}
		if (later.size() == pending.size())
			break;
		pending = std::move(later);
		obs_properties_apply_settings(props.get(), work);
	}
	if (!pending.empty()) {
		obs_property_t *p = find(props.get(), pending.front().c_str());
		return fail(code, message, "invalid_params", p ? "property_unavailable" : "unknown_property",
			    p ? safe(obs_property_description(p)) : pending.front());
	}
	obs_source_update(source, upd);
	return true;
}

obs_data_array_t *describe_properties(obs_properties_t *props, obs_data_t *settings)
{
	obs_data_array_t *arr = obs_data_array_create();
	describe_all(props, settings, nullptr, arr);
	return arr;
}

bool check_properties(obs_properties_t *props, obs_data_t *changes, obs_data_t *out, std::string &code,
		      std::string &message, bool paths)
{
	OBSDataAutoRelease work = obs_data_create();
	int count = 0;
	for (obs_data_item_t *it = obs_data_first(changes); it; obs_data_item_next(&it)) {
		const char *name = obs_data_item_get_name(it);
		obs_property_t *p = find(props, name);
		bool ok = false;
		if (++count > 64)
			fail(code, message, "invalid_params", "limit", "settings");
		else if (!p)
			fail(code, message, "invalid_params", "unknown_property", name);
		else if (obs_property_get_type(p) == OBS_PROPERTY_BUTTON || obs_property_get_type(p) == OBS_PROPERTY_FRAME_RATE ||
			 (obs_property_get_type(p) == OBS_PROPERTY_PATH && !paths))
			fail(code, message, "invalid_params", "unsupported_property", name);
		else
			ok = check_value(p, it, name, out, work, code, message);
		if (!ok) {
			obs_data_item_release(&it);
			return false;
		}
	}
	return true;
}

bool press_button(obs_source_t *source, const std::string &name, std::string &code, std::string &message)
{
	OBSDataAutoRelease settings = obs_source_get_settings(source);
	Props props = load(source, settings);
	obs_property_t *p = props ? find(props.get(), name.c_str()) : nullptr;
	if (!p || obs_property_get_type(p) != OBS_PROPERTY_BUTTON)
		return fail(code, message, "not_found", "unknown_property", name);
	if (obs_property_button_type(p) != OBS_BUTTON_DEFAULT || !button_allowed(source, name.c_str()))
		return fail(code, message, "rejected", "button_not_allowed", safe(obs_property_description(p)));
	obs_property_button_clicked(p, source);
	return true;
}

} // namespace source_properties
