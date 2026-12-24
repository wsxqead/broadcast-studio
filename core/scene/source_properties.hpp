#pragma once

// Generic source property editing (Phase 5.2). Main thread only.
//
// libobs describes every source's settings with obs_properties (type, label,
// limits, list items, visibility rules). This module turns them into a JSON
// description the UI renders with one generic form, and validates changes
// against the same description before obs_source_update. No source has a
// hand-written settings screen.
//
// Supported types: bool, int, float, text (default/password/multiline/info),
// path (open/save/directory), list (list/radio/editable), color,
// color_alpha, font, group (normal/checkable), editable list ([{value}]).
// Buttons run only from an allow-list (they call plugin callbacks). Frame rates
// and URL buttons are reported as "unsupported" and never written.
//
// Description: {properties:[{name,type,label,longDescription?,enabled,...type fields,value}]}
// Only visible properties are listed (visibility follows the current settings).

#include <obs.hpp>

#include <string>

namespace source_properties {

obs_data_t *describe(obs_source_t *source); // caller releases

// Checks every key of `changes` against the source's visible, enabled and
// supported properties (type, range, list items) and applies them with one
// obs_source_update. Nothing is applied when any key is refused.
// On failure: code = protocol error code, message = "reason|detail".
bool apply(obs_source_t *source, obs_data_t *changes, std::string &code, std::string &message);

// The same description and checks for properties that belong to no source (encoder settings, WP2).
obs_data_array_t *describe_properties(obs_properties_t *props, obs_data_t *settings); // caller releases
// Checks each key of `changes` (type, range, list item; hidden ones allowed, they depend on other
// settings) and writes the accepted values to `out`.
// `paths`: file paths are accepted too (script settings; never for stored or imported settings).
bool check_properties(obs_properties_t *props, obs_data_t *changes, obs_data_t *out, std::string &code,
		      std::string &message, bool paths = false);

// Runs an allow-listed button (e.g. browser_source "refreshnocache").
bool press_button(obs_source_t *source, const std::string &name, std::string &code, std::string &message);

} // namespace source_properties
