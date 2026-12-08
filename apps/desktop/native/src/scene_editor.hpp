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

	// libobs graphics thread (preview display callback).
	void draw(const View &view);

	// Diagnostics: largest distance between our box corners and libobs' box
	// transform over the items of the program scene (canvas px).
	double box_error() const;
	// Frames in which the selection overlay was drawn (diagnostics; preview only).
	uint64_t overlay_draws() const { return overlay_draws_.load(); }

private:
	enum class Mode { Edit, Interact };
	enum class DragKind { None, Move, Resize, Crop, Rotate };
	struct Drag {
		DragKind kind = DragKind::None;
		std::string scene;
		int64_t item = 0;
		item_transform::State start;
		uint32_t sw = 0, sh = 0;
		item_transform::Vec start_ptr;
		double hu = 0, hv = 0;    // handle (resize/crop)
		double angle0 = 0;        // rotate: pointer angle at start (degrees)
		bool moved = false;
	};
	struct Entry {
		std::string scene;
		int64_t item = 0;
		item_transform::State before, after;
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
		std::vector<Guide> guides;
	};
	struct Hit {
		int64_t item = 0;
		double hu = -1, hv = -1; // handle, or -1
		bool rotate = false;
	};

	obs_sceneitem_t *item(const std::string &scene, int64_t id) const;
	std::vector<int64_t> items_at(double x, double y) const; // visible, top first
	Hit handle_at(const Input &in) const;
	void select(int64_t item);
	void publish();     // overlay data for the graphics thread
	void emit_state();  // editor.state when it changed
	void emit_transform(const std::string &scene, int64_t item);
	void commit(const Entry &e); // history + events + save
	bool apply_entry(const Entry &e, bool forward);
	bool step(bool redo); // undo (false) or redo (true); entries of removed items are skipped
	bool canvas(uint32_t &w, uint32_t &h) const;
	obs_data_t *transform_json(const std::string &scene, obs_sceneitem_t *it) const;
	bool parse_transform(obs_data_t *p, obs_sceneitem_t *it, item_transform::State &s, protocol::Error &err) const;
	void end_drag(bool cancel);
	static uint64_t now_ms();

	SceneCatalog &scenes_;
	EmitFn emit_;
	std::function<void()> changed_;
	Mode mode_ = Mode::Edit;
	bool snap_ = true;
	std::string scene_; // scene of the selection (the program scene)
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
