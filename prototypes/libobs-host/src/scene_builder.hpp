#pragma once

#include <obs.hpp>

#include <string>
#include <vector>

// Builds the non-sensitive test scenes and owns every source/scene it
// creates. Ownership rules (libobs reference counting):
//  - obs_source_create / obs_scene_create return a reference we own
//    -> kept in OBSSourceAutoRelease / OBSSceneAutoRelease members.
//  - obs_scene_add returns an obs_sceneitem_t owned by the scene
//    -> stored as a borrowed raw pointer, valid only while the item is in the scene.
class SceneBuilder {
public:
	explicit SceneBuilder(std::string assets_dir) : assets_dir_(std::move(assets_dir)) {}
	~SceneBuilder() { release_all(); }
	SceneBuilder(const SceneBuilder &) = delete;
	SceneBuilder &operator=(const SceneBuilder &) = delete;

	bool build_pattern_scene(bool with_browser);
	bool build_capture_scene();

	// Creates a fade transition, shows the pattern scene through it and
	// assigns it to output channel 0 (what encoders and the preview see).
	bool attach_to_output();
	bool switch_to_capture(uint32_t duration_ms);
	bool switch_to_pattern(uint32_t duration_ms);

	// Item operations on the pattern scene (validation of transform/order/visibility)
	void exercise_items();
	void log_sizes();

	void set_tone_volume(float volume);
	void set_tone_muted(bool muted);
	void log_tone();

	// Removes the image item and destroys the image source, then recreates it.
	bool remove_and_recreate_image();

	// Moves the test pattern and updates the text so encoders see motion
	// (static frames make bitrate and encoder load unrealistically low).
	void animate(double seconds);

	// Detaches channel 0 and releases everything; safe to call twice.
	void release_all();

private:
	obs_source_t *create_source(const char *id, const char *name, obs_data_t *settings);

	std::string assets_dir_;
	OBSSceneAutoRelease pattern_scene_;
	OBSSceneAutoRelease capture_scene_;
	OBSSourceAutoRelease transition_;
	std::vector<OBSSourceAutoRelease> sources_;

	// Borrowed pointers (owned by their scenes)
	obs_sceneitem_t *image_item_ = nullptr;
	obs_sceneitem_t *text_item_ = nullptr;
	obs_source_t *tone_ = nullptr;     // borrowed from sources_
	obs_source_t *image_ = nullptr;    // borrowed from sources_
	obs_source_t *display_ = nullptr;  // borrowed from sources_
	obs_source_t *window_ = nullptr;   // borrowed from sources_
	obs_source_t *browser_ = nullptr;  // borrowed from sources_
	bool attached_ = false;
};
