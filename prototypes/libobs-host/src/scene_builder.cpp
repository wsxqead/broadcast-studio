#include "scene_builder.hpp"

#include "host_log.hpp"

#include <cmath>
#include <cstdio>
#include <cstring>

namespace {

vec2 make_vec2(float x, float y)
{
	vec2 v;
	vec2_set(&v, x, y);
	return v;
}

void place(obs_sceneitem_t *item, float x, float y, float scale)
{
	if (!item)
		return;
	vec2 pos = make_vec2(x, y);
	vec2 scl = make_vec2(scale, scale);
	obs_sceneitem_set_pos(item, &pos);
	obs_sceneitem_set_scale(item, &scl);
}

// First value of a source's list property that is not the win-capture
// "no display selected" placeholder (DUMMY) and contains `needle`.
std::string find_list_value(obs_source_t *source, const char *prop_name, const char *needle)
{
	std::string found;
	obs_properties_t *props = obs_source_properties(source);
	if (!props)
		return found;
	obs_property_t *prop = obs_properties_get(props, prop_name);
	const size_t count = prop ? obs_property_list_item_count(prop) : 0;
	for (size_t i = 0; i < count && found.empty(); ++i) {
		const char *value = obs_property_list_item_string(prop, i);
		if (!value || !*value || std::strcmp(value, "DUMMY") == 0)
			continue;
		if (!needle || std::strstr(value, needle))
			found = value;
	}
	host_log::info("property '%s': %zu items, match=%s", prop_name, count, found.empty() ? "none" : "yes");
	obs_properties_destroy(props);
	return found;
}

} // namespace

obs_source_t *SceneBuilder::create_source(const char *id, const char *name, obs_data_t *settings)
{
	obs_source_t *source = obs_source_create(id, name, settings, nullptr);
	if (!source) {
		host_log::error("obs_source_create failed: %s '%s'", id, name);
		return nullptr;
	}
	host_log::info("source created: %s '%s'", id, name);
	sources_.emplace_back(source); // take ownership
	return source;
}

bool SceneBuilder::build_pattern_scene(bool with_browser)
{
	pattern_scene_ = obs_scene_create("BS Test Pattern");
	obs_scene_t *scene = pattern_scene_;

	OBSDataAutoRelease color_settings = obs_data_create();
	obs_data_set_int(color_settings, "color", 0xFF603020);
	obs_data_set_int(color_settings, "width", 1920);
	obs_data_set_int(color_settings, "height", 1080);
	obs_source_t *color = create_source("color_source_v3", "BS Color", color_settings);

	OBSDataAutoRelease image_settings = obs_data_create();
	obs_data_set_string(image_settings, "file", (assets_dir_ + "/test-pattern.png").c_str());
	image_ = create_source("image_source", "BS Image", image_settings);

	OBSDataAutoRelease text_settings = obs_data_create();
	obs_data_set_string(text_settings, "text", "broadcast-studio libobs-host (Phase 2)");
	// The text source's default font size (256) overflows a 1080p canvas.
	OBSDataAutoRelease font = obs_data_create();
	obs_data_set_string(font, "face", "Arial");
	obs_data_set_int(font, "size", 72);
	obs_data_set_obj(text_settings, "font", font);
	obs_source_t *text = create_source("text_gdiplus_v3", "BS Text", text_settings);

	OBSDataAutoRelease tone_settings = obs_data_create();
	obs_data_set_bool(tone_settings, "is_local_file", true);
	obs_data_set_string(tone_settings, "local_file", (assets_dir_ + "/tone-1khz.wav").c_str());
	obs_data_set_bool(tone_settings, "looping", true);
	tone_ = create_source("ffmpeg_source", "BS Tone", tone_settings);

	if (!color || !image_ || !text || !tone_)
		return false;

	place(obs_scene_add(scene, color), 0, 0, 1.0f);
	image_item_ = obs_scene_add(scene, image_);
	place(image_item_, 80, 180, 0.75f);
	text_item_ = obs_scene_add(scene, text);
	place(text_item_, 80, 900, 1.0f);
	obs_scene_add(scene, tone_); // audio only; mixed because the scene is on channel 0

	if (with_browser) {
		OBSDataAutoRelease browser_settings = obs_data_create();
		obs_data_set_bool(browser_settings, "is_local_file", true);
		obs_data_set_string(browser_settings, "local_file", (assets_dir_ + "/browser-test.html").c_str());
		obs_data_set_int(browser_settings, "width", 640);
		obs_data_set_int(browser_settings, "height", 360);
		browser_ = create_source("browser_source", "BS Browser", browser_settings);
		if (!browser_)
			return false;
		place(obs_scene_add(scene, browser_), 1220, 180, 1.0f);
	}
	host_log::info("pattern scene built (browser=%s)", with_browser ? "yes" : "no");
	return true;
}

bool SceneBuilder::build_capture_scene()
{
	capture_scene_ = obs_scene_create("BS Capture Check");

	display_ = create_source("monitor_capture", "BS Display", nullptr);
	window_ = create_source("window_capture", "BS Window", nullptr);
	if (!display_ || !window_)
		return false;

	const std::string monitor = find_list_value(display_, "monitor_id", nullptr);
	if (!monitor.empty()) {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "monitor_id", monitor.c_str());
		obs_source_update(display_, s);
	}
	// OBS-independent plain window opened by the test script (title BS-WINDOW-TEST)
	const std::string window = find_list_value(window_, "window", "BS-WINDOW-TEST");
	if (!window.empty()) {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "window", window.c_str());
		obs_source_update(window_, s);
	}
	place(obs_scene_add(capture_scene_, display_), 0, 0, 0.5f);
	place(obs_scene_add(capture_scene_, window_), 960, 0, 0.5f);
	host_log::info("capture scene built");
	return true;
}

bool SceneBuilder::attach_to_output()
{
	transition_ = obs_source_create_private("fade_transition", "BS Fade", nullptr);
	if (!transition_) {
		host_log::error("fade_transition create failed");
		return false;
	}
	obs_transition_set(transition_, obs_scene_get_source(pattern_scene_));
	obs_set_output_source(0, transition_);
	attached_ = true;
	host_log::info("channel 0 <- fade transition <- 'BS Test Pattern'");
	return true;
}

bool SceneBuilder::switch_to_capture(uint32_t duration_ms)
{
	if (!capture_scene_)
		return false;
	const bool ok = obs_transition_start(transition_, OBS_TRANSITION_MODE_AUTO, duration_ms,
					     obs_scene_get_source(capture_scene_));
	host_log::info("transition to 'BS Capture Check' started=%s", ok ? "true" : "false");
	return ok;
}

bool SceneBuilder::switch_to_pattern(uint32_t duration_ms)
{
	const bool ok = obs_transition_start(transition_, OBS_TRANSITION_MODE_AUTO, duration_ms,
					     obs_scene_get_source(pattern_scene_));
	host_log::info("transition to 'BS Test Pattern' started=%s", ok ? "true" : "false");
	return ok;
}

void SceneBuilder::exercise_items()
{
	if (!image_item_ || !text_item_)
		return;
	vec2 pos;
	place(image_item_, 120, 220, 0.5f);
	obs_sceneitem_get_pos(image_item_, &pos);
	host_log::info("image item moved to (%.0f,%.0f), width now %.0f", pos.x, pos.y,
		       obs_source_get_width(image_) * 0.5f);

	obs_sceneitem_set_visible(text_item_, false);
	host_log::info("text item visible=%s", obs_sceneitem_visible(text_item_) ? "true" : "false");
	obs_sceneitem_set_visible(text_item_, true);
	host_log::info("text item visible=%s", obs_sceneitem_visible(text_item_) ? "true" : "false");

	const int before = obs_sceneitem_get_order_position(image_item_);
	obs_sceneitem_set_order(image_item_, OBS_ORDER_MOVE_TOP);
	const int after = obs_sceneitem_get_order_position(image_item_);
	host_log::info("image item order position %d -> %d (top)", before, after);
	obs_sceneitem_set_order_position(image_item_, before);
	host_log::info("image item order restored to %d", obs_sceneitem_get_order_position(image_item_));

	place(image_item_, 80, 180, 0.75f);
}

void SceneBuilder::log_sizes()
{
	for (obs_source_t *s : {image_, display_, window_, browser_}) {
		if (s)
			host_log::info("size '%s' = %ux%u", obs_source_get_name(s), obs_source_get_width(s),
				       obs_source_get_height(s));
	}
}

void SceneBuilder::set_tone_volume(float volume)
{
	if (tone_)
		obs_source_set_volume(tone_, volume);
	log_tone();
}

void SceneBuilder::set_tone_muted(bool muted)
{
	if (tone_)
		obs_source_set_muted(tone_, muted);
	log_tone();
}

void SceneBuilder::log_tone()
{
	if (tone_)
		host_log::info("tone muted=%s volume=%.3f", obs_source_muted(tone_) ? "true" : "false",
			       obs_source_get_volume(tone_));
}

bool SceneBuilder::remove_and_recreate_image()
{
	if (!image_item_)
		return false;
	obs_sceneitem_remove(image_item_); // scene drops the item (and its reference to the source)
	image_item_ = nullptr;
	for (auto it = sources_.begin(); it != sources_.end(); ++it) {
		if (it->Get() == image_) {
			obs_source_remove(image_); // marks removed and notifies listeners
			sources_.erase(it);        // releases our reference -> source destroyed
			break;
		}
	}
	image_ = nullptr;
	host_log::info("image source removed and released");

	OBSDataAutoRelease image_settings = obs_data_create();
	obs_data_set_string(image_settings, "file", (assets_dir_ + "/test-pattern.png").c_str());
	image_ = create_source("image_source", "BS Image", image_settings);
	if (!image_)
		return false;
	image_item_ = obs_scene_add(pattern_scene_, image_);
	place(image_item_, 80, 180, 0.75f);
	obs_sceneitem_set_order_position(image_item_, 1);
	return true;
}

void SceneBuilder::animate(double seconds)
{
	if (image_item_)
		place(image_item_, 80.0f + 600.0f * static_cast<float>(0.5 + 0.5 * std::sin(seconds * 1.3)),
		      180.0f + 120.0f * static_cast<float>(std::sin(seconds * 0.7)), 0.75f);
	if (text_item_) {
		obs_source_t *text = obs_sceneitem_get_source(text_item_); // borrowed
		char buf[96];
		std::snprintf(buf, sizeof(buf), "broadcast-studio test t=%.1f s", seconds);
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "text", buf);
		obs_source_update(text, s);
	}
}

void SceneBuilder::release_all()
{
	if (attached_) {
		obs_set_output_source(0, nullptr); // channel 0 drops its transition reference
		attached_ = false;
	}
	image_item_ = text_item_ = nullptr;
	tone_ = image_ = display_ = window_ = browser_ = nullptr;
	transition_ = nullptr;
	// OBS 33.0: obs_scene_create() registers the scene on the main canvas,
	// and the canvas keeps its own reference until obs_source_remove() is
	// called. Releasing our reference alone leaves the scene (and every
	// source it contains) alive until obs_shutdown -> "Double destroy" crash.
	for (obs_scene_t *scene : {pattern_scene_.Get(), capture_scene_.Get()}) {
		if (scene)
			obs_source_remove(obs_scene_get_source(scene));
	}
	pattern_scene_ = nullptr;
	capture_scene_ = nullptr;
	for (auto &s : sources_)
		obs_source_remove(s);
	sources_.clear();
}
