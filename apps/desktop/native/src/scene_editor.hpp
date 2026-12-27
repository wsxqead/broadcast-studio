#pragma once

// Preview scene editor (Phase 5.3, docs/28). Main thread, except draw().
//
// Selection, mouse/keyboard editing of scene items on the native preview,
// snapping, numeric transform commands and undo/redo. The editing overlay
// (selection box, handles, guides) is drawn by draw() inside the preview
// display's render callback (libobs graphics thread, GPU): it is part of the
// preview window only, never of the program canvas, encoders or outputs.
//
// Message budget: pointer moves and drags send nothing to the UI. When an
// edit ends (mouse up, key, command, undo) the result is announced once:
// source.transformChanged (read back from libobs) and editor.state (selection,
// undo availability). The scene collection is saved by ConfigService within
// a second of the change (never per frame).

#include "item_transform.hpp"
#include "protocol.hpp"
#include "scene_catalog.hpp"

#include <obs.hpp>

#include <atomic>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

class SceneEditor {
public:
	using EmitFn = std::function<void(const char *event, obs_data_t *data)>;

	enum class Cursor { Arrow, Move, SizeWE, SizeNS, SizeNWSE, SizeNESW, Rotate, Crop };

	// Pointer input in canvas coordinates (fractional, may be outside the canvas).
	struct Input {
		const char *kind = "move"; // move, down, up, cancel (capture lost), leave
		int button = 0;            // 0 left, 2 right
		double x = 0, y = 0;
		double canvas_per_px = 1; // canvas units per physical preview pixel
		double dpi = 1;           // physical pixels per CSS pixel
		bool shift = false, ctrl = false, alt = false;
	};
	struct Result {
		bool handled = false; // the editor used it (not forwarded to a browser source)
		Cursor cursor = Cursor::Arrow;
	};

	// Where the canvas is drawn in the preview window (physical pixels).
	struct View {
		uint32_t cx = 0, cy = 0;    // window size
		int x = 0, y = 0, w = 0, h = 0; // letterboxed canvas rectangle
		float scale = 1;            // window pixels per canvas unit
		float dpi = 1;
	};

	SceneEditor(SceneCatalog &scenes, EmitFn emit) : scenes_(scenes), emit_(std::move(emit)) {}

	// Called after every finished edit (the collection must be saved).
	void set_changed_callback(std::function<void()> fn) { changed_ = std::move(fn); }

	bool editing() const { return mode_ == Mode::Edit; }
	Result pointer(const Input &in);
	bool key(int vk, bool shift, bool ctrl); // true = used

	// Commands: editor.* and source.getTransform/setTransform/transformAction.
	static bool owns(const std::string &cmd);
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);

	obs_data_t *state_json() const; // editor.state payload (also in engine.getState)
	void after_scene_change();      // drop a selection that no longer exists
	void reset();                   // collection reloaded / shutdown: selection, history, refs

	// Undo of operations the editor does not do itself (group, ungroup, blending).
	struct Blend {
		std::string mode, method, scale;
	};
	void record_layout(const std::string &scene, const std::string &label, OBSData before, OBSData after);
	void record_blend(const std::string &scene, int64_t item, const Blend &before, const Blend &after);
	// Sources added or removed (SceneCatalog::content before and after).
	void record_content(const std::string &scene, const std::string &label, OBSData before, OBSData after);
	// One source's properties or filters (SceneCatalog::input_state before and after). A burst of
	// changes to the same source (a slider being dragged) is one step.
	void record_input(const std::string &source, const std::string &label, OBSData before, OBSData after);
	// Sources that an undo or redo took out of the collection.
	void set_removed_callback(std::function<void(const std::vector<std::string> &)> fn) { removed_ = std::move(fn); }
	// Show/hide of one item, its show/hide transition and color label, and a removed scene.
	void record_visible(const std::string &scene, int64_t item, bool before, bool after);
	void record_extras(const std::string &scene, int64_t item, OBSData before, OBSData after);
	void record_scene_remove(std::vector<std::pair<std::string, OBSData>> removed); // id + SceneCatalog::scene_snapshot, in removal order
	void record_scene_add(const std::string &id, OBSData snapshot); // a duplicated scene
	void record_rename(const std::string &source, const std::string &before, const std::string &after);
	// Volume, mute or advanced audio settings of one mixer channel. A burst (a dragged slider) is one step.
	void record_audio(const std::string &channel, const std::string &label, OBSData before, OBSData after);
	using AudioFn = std::function<bool(const std::string &channel, obs_data_t *state)>;
	void set_audio_callback(AudioFn fn) { audio_ = std::move(fn); }
	Blend blend_of(const std::string &scene, int64_t item) const;
	// Called after undo/redo rebuilt the items of a scene (the source list must be read again).
	void set_layout_callback(std::function<void()> fn) { layout_changed_ = std::move(fn); }

	// libobs graphics thread (preview display callback).
	void draw(const View &view);
	// Accessibility: overlay colours that stay apart with red-green colour vision deficiencies.
	void set_color_assist(bool on) { color_assist_ = on; }

	// Diagnostics: largest distance between our box corners and libobs' box
	// transform over the items of the program scene (canvas px).
	double box_error() const;
	// Frames in which the selection overlay was drawn (diagnostics; preview only).
	uint64_t overlay_draws() const { return overlay_draws_.load(); }

private:
	enum class Mode { Edit, Interact };
	enum class DragKind { None, Move, Resize, Crop, Rotate };
	// Where one item was. A change inside a group moves the group too (libobs resizes it around its items),
	// so history keeps the group and all its items together.
	struct Placement {
		std::string scene;
		int64_t item = 0;
		item_transform::State state;
	};
	struct Drag {
		DragKind kind = DragKind::None;
		std::string scene;
		int64_t item = 0;
		item_transform::State start;
		uint32_t sw = 0, sh = 0;
		item_transform::Vec start_ptr, start_canvas; // in the item's own space / on the canvas
		std::vector<Placement> before;
		std::vector<std::pair<int64_t, item_transform::State>> others; // more selected items moving along
		std::vector<OBSSceneItem> groups; // group items whose resizing waits until the drag ends
		double hu = 0, hv = 0;    // handle (resize/crop)
		double angle0 = 0;        // rotate: pointer angle at start (degrees)
		bool moved = false;
	};
	struct Entry {
		enum class Kind { Transform, Blend, Layout, Content, Input, Visible, Extras, SceneRemove, SceneAdd, Rename, Audio } kind = Kind::Transform;
		std::string scene;
		int64_t item = 0;
		std::vector<Placement> before, after;
		Blend blend_before, blend_after;
		OBSData layout_before, layout_after;
		bool visible_before = false, visible_after = false;
		std::vector<std::pair<std::string, OBSData>> scenes; // removed scenes
		std::string label;
		uint64_t at_ms = 0;
	};
	struct Guide {
		bool vertical; // x = pos, else y = pos
		double pos;
	};
	struct Overlay { // read by the graphics thread under mutex_
		OBSWeakSource scene;
		int64_t selected = 0;
		int64_t hover = 0;
		bool edit = true;
		OBSWeakSource group; // the selected item is inside this group of the scene
		std::vector<Guide> guides;
		std::vector<int64_t> also; // further selected items
		bool safe_areas = false, spacing = false;
	};
	struct Hit {
		int64_t item = 0;
		double hu = -1, hv = -1; // handle, or -1
		bool rotate = false;
	};

	obs_sceneitem_t *item(const std::string &scene, int64_t id) const;
	std::vector<int64_t> items_at(double x, double y) const; // visible, top first
	Hit handle_at(const Input &in) const;
	void select(int64_t item, const std::string &group = {});
	std::string target() const { return group_.empty() ? scene_ : group_; } // where selected_/hover_ live
	obs_sceneitem_t *group_item(const std::string &group) const;           // the group's item in scene_
	// Item space <-> canvas (identity outside a group).
	item_transform::Box on_canvas(const item_transform::Box &b) const;
	item_transform::Vec to_item_space(item_transform::Vec p) const;
	std::vector<Placement> capture(const std::string &scene, int64_t item) const;
	bool restore(const std::vector<Placement> &placements);
	void changed(const std::string &scene, int64_t item, const std::vector<Placement> &before, const std::string &label);
	void push(Entry e);
	void publish();     // overlay data for the graphics thread
	void emit_state();  // editor.state when it changed
	void emit_transform(const std::string &scene, int64_t item);
	bool apply_entry(const Entry &e, bool forward);
	bool step(bool redo); // undo (false) or redo (true); entries of removed items are skipped
	bool canvas(uint32_t &w, uint32_t &h) const;
	obs_data_t *transform_json(const std::string &scene, obs_sceneitem_t *it) const;
	bool parse_transform(obs_data_t *p, obs_sceneitem_t *it, item_transform::State &s, protocol::Error &err) const;
	void end_drag(bool cancel);
	struct SnapLine {
		enum Kind { Screen, Edge, Center } kind;
		bool vertical;
		double pos;
	};
	std::vector<SnapLine> snap_lines(uint32_t canvas_w, uint32_t canvas_h) const; // without the dragged items
	static uint64_t now_ms();

	SceneCatalog &scenes_;
	EmitFn emit_;
	std::function<void()> changed_, layout_changed_;
	AudioFn audio_;
	std::function<void(const std::vector<std::string> &)> removed_;
	Mode mode_ = Mode::Edit;
	bool snap_ = true;
	// What snapping goes to (OBS: screen edges, center, other sources) and how near (CSS px).
	bool snap_screen_ = true, snap_center_ = true, snap_sources_ = true;
	std::atomic<bool> color_assist_{false}; // read on the graphics thread
	int snap_distance_ = 10;
	bool safe_areas_ = false, spacing_ = false; // drawn in the preview only
	// Multi-selection: items of the same scene or group besides selected_ (they move together).
	std::vector<int64_t> also_;
	std::vector<int64_t> picked() const; // selected_ and also_ that exist
	void select_set(int64_t item, std::vector<int64_t> also, const std::string &group);
	std::vector<Placement> capture_many(const std::string &scene, const std::vector<int64_t> &items) const;
	std::string scene_; // scene of the selection (the program scene)
	std::string group_; // the selection is inside this group (empty: a direct item of scene_)
	int64_t selected_ = 0;
	int64_t hover_ = 0;
	Drag drag_;
	std::vector<Guide> guides_;
	std::vector<Entry> undo_, redo_;
	std::string last_state_;

	mutable std::mutex mutex_;
	Overlay overlay_;
	std::atomic<uint64_t> overlay_draws_{0};
};
