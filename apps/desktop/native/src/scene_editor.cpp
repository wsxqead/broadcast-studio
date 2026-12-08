#include "scene_editor.hpp"

#include "host_log.hpp"

#include <graphics/vec4.h>
#include <util/platform.h>

#include <windows.h>

#include <algorithm>
#include <cmath>

using item_transform::Box;
using item_transform::State;
using item_transform::Vec;

namespace {

// Interaction sizes in CSS pixels (scaled by DPI and by the preview zoom, so
// they feel the same at every window size). Behaviour values, not styling.
constexpr double kHandleHalfCss = 4;  // drawn handle half size
constexpr double kHitCss = 8;         // pointer distance that still grabs a handle
constexpr double kRotateCss = 24;     // rotation handle distance from the top edge
constexpr double kSnapCss = 10;       // snapping distance
constexpr double kDragStartCss = 3;   // a press that moves less is a click
constexpr size_t kHistory = 100;      // undo entries
constexpr uint64_t kNudgeMergeMs = 1000; // arrow presses closer than this are one undo step

// Overlay colors (native preview only; the UI's design tokens do not reach
// the graphics thread). Kept in one place for the Cycle 2 redesign.
struct Rgba {
	float r, g, b, a;
};
constexpr Rgba kSelected{0.26f, 0.60f, 1.0f, 1.0f};
constexpr Rgba kLocked{1.0f, 0.62f, 0.20f, 1.0f};
constexpr Rgba kHidden{0.62f, 0.62f, 0.62f, 0.9f};
constexpr Rgba kHover{1.0f, 1.0f, 1.0f, 0.55f};
constexpr Rgba kGuide{1.0f, 0.30f, 0.62f, 1.0f};
constexpr Rgba kHandleFill{1.0f, 1.0f, 1.0f, 1.0f};

double dist(Vec a, Vec b)
{
	return std::hypot(a.x - b.x, a.y - b.y);
}

double degrees(double rad)
{
	return rad * 180.0 / 3.14159265358979323846;
}

std::vector<obs_sceneitem_t *> list_items(obs_scene_t *scene) // bottom to top, borrowed (main thread)
{
	std::vector<obs_sceneitem_t *> out;
	obs_scene_enum_items(
		scene,
		[](obs_scene_t *, obs_sceneitem_t *item, void *param) {
			static_cast<std::vector<obs_sceneitem_t *> *>(param)->push_back(item);
			return true;
		},
		&out);
	return out;
}

void clear_animation(obs_sceneitem_t *it)
{
	// Test-template items that move by themselves stop once the user places them.
	OBSDataAutoRelease p = obs_sceneitem_get_private_settings(it);
	if (p && obs_data_has_user_value(p, "animate"))
		obs_data_erase(p, "animate");
}

const double kHandles[8][2] = {{0, 0}, {1, 0}, {0, 1}, {1, 1}, {0.5, 0}, {0.5, 1}, {0, 0.5}, {1, 0.5}};

} // namespace

uint64_t SceneEditor::now_ms()
{
	return os_gettime_ns() / 1000000ULL;
}

obs_sceneitem_t *SceneEditor::item(const std::string &scene, int64_t id) const
{
	return id ? scenes_.find_item(scene, id) : nullptr;
}

bool SceneEditor::canvas(uint32_t &w, uint32_t &h) const
{
	obs_video_info ovi = {};
	if (!obs_get_video_info(&ovi))
		return false;
	w = ovi.base_width;
	h = ovi.base_height;
	return true;
}

std::vector<int64_t> SceneEditor::items_at(double x, double y) const
{
	std::vector<int64_t> out;
	obs_source_t *src = scenes_.source(scene_);
	obs_scene_t *scene = src ? obs_scene_from_source(src) : nullptr;
	if (!scene)
		return out;
	const auto list = list_items(scene);
	for (auto it = list.rbegin(); it != list.rend(); ++it) { // top first
		if (!obs_sceneitem_visible(*it))
			continue; // hidden items are not picked on the preview (the source list still selects them)
		double u = 0, v = 0;
		if (item_transform::to_unit(item_transform::box(*it), {x, y}, u, v) && u >= 0 && u <= 1 && v >= 0 && v <= 1)
			out.push_back(obs_sceneitem_get_id(*it));
	}
	return out;
}

SceneEditor::Hit SceneEditor::handle_at(const Input &in) const
{
	Hit h;
	obs_sceneitem_t *it = item(scene_, selected_);
	if (!it || obs_sceneitem_locked(it) || !obs_sceneitem_visible(it))
		return h;
	const Box b = item_transform::box(it);
	const double css = in.canvas_per_px * in.dpi;
	const double reach = kHitCss * css;
	const Vec p{in.x, in.y};
	const double uy = std::hypot(b.uy.x, b.uy.y);
	if (uy > 1e-6) {
		const Vec top = item_transform::at(b, 0.5, 0);
		const Vec r{top.x - b.uy.x / uy * kRotateCss * css, top.y - b.uy.y / uy * kRotateCss * css};
		if (dist(p, r) <= reach) {
			h.item = selected_;
			h.rotate = true;
			return h;
		}
	}
	for (const auto &hd : kHandles)
		if (dist(p, item_transform::at(b, hd[0], hd[1])) <= reach) {
			h.item = selected_;
			h.hu = hd[0];
			h.hv = hd[1];
			return h;
		}
	return h;
}

void SceneEditor::publish()
{
	std::lock_guard<std::mutex> lock(mutex_);
	obs_source_t *src = scene_.empty() ? nullptr : scenes_.source(scene_);
	OBSWeakSourceAutoRelease weak = src ? obs_source_get_weak_source(src) : nullptr;
	overlay_.scene = weak.Get();
	overlay_.selected = selected_;
	overlay_.hover = hover_;
	overlay_.edit = mode_ == Mode::Edit;
	overlay_.guides = guides_;
}

obs_data_t *SceneEditor::state_json() const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "mode", mode_ == Mode::Edit ? "edit" : "interact");
	obs_data_set_bool(d, "snap", snap_);
	obs_data_set_string(d, "sceneId", scene_.empty() ? scenes_.current_scene_id().c_str() : scene_.c_str());
	obs_data_set_int(d, "itemId", selected_);
	obs_data_set_bool(d, "canUndo", !undo_.empty());
	obs_data_set_bool(d, "canRedo", !redo_.empty());
	obs_data_set_string(d, "undoLabel", undo_.empty() ? "" : undo_.back().label.c_str());
	obs_data_set_string(d, "redoLabel", redo_.empty() ? "" : redo_.back().label.c_str());
	return d;
}

void SceneEditor::emit_state()
{
	OBSDataAutoRelease d = state_json();
	const char *json = obs_data_get_json(d);
	const std::string s = json ? json : "";
	if (s == last_state_)
		return;
	last_state_ = s;
	emit_("editor.state", d);
}

void SceneEditor::emit_transform(const std::string &scene, int64_t id)
{
	obs_sceneitem_t *it = item(scene, id);
	if (!it)
		return;
	OBSDataAutoRelease d = transform_json(scene, it);
	emit_("source.transformChanged", d);
}

void SceneEditor::select(int64_t id)
{
	if (id == selected_)
		return;
	selected_ = id;
	publish();
	emit_state();
}

void SceneEditor::after_scene_change()
{
	const std::string cur = scenes_.current_scene_id();
	if (cur != scene_) {
		if (drag_.kind != DragKind::None)
			end_drag(false);
		scene_ = cur;
		selected_ = hover_ = 0;
		guides_.clear();
		publish();
		emit_state();
		return;
	}
	if (drag_.kind != DragKind::None && !item(drag_.scene, drag_.item))
		drag_ = {};
	if (hover_ && !item(scene_, hover_))
		hover_ = 0;
	if (selected_ && !item(scene_, selected_))
		selected_ = 0;
	publish();
	emit_state(); // only sent when something changed
}

void SceneEditor::reset()
{
	drag_ = {};
	selected_ = hover_ = 0;
	scene_.clear();
	guides_.clear();
	undo_.clear();
	redo_.clear();
	last_state_.clear();
	std::lock_guard<std::mutex> lock(mutex_);
	overlay_ = {};
	overlay_.edit = mode_ == Mode::Edit;
}

// ---------------------------------------------------------------- mouse and keyboard

SceneEditor::Result SceneEditor::pointer(const Input &in)
{
	Result r;
	if (mode_ != Mode::Edit) {
		if (hover_) {
			hover_ = 0;
			publish();
		}
		return r; // interaction mode: the host forwards the input to a browser source
	}
	if (scene_ != scenes_.current_scene_id())
		after_scene_change();
	r.handled = true;
	const std::string k = in.kind;
	const double css = in.canvas_per_px * in.dpi;
	const Vec p{in.x, in.y};

	if (k == "cancel") { // mouse capture lost (e.g. another window took it): keep what was done
		end_drag(false);
		return r;
	}
	if (k == "leave") {
		if (drag_.kind == DragKind::None && hover_) {
			hover_ = 0;
			publish();
		}
		return r;
	}
	if (k == "move" && drag_.kind != DragKind::None) {
		obs_sceneitem_t *it = item(drag_.scene, drag_.item);
		if (!it) {
			drag_ = {};
			guides_.clear();
			publish();
			return r;
		}
		const Vec d{p.x - drag_.start_ptr.x, p.y - drag_.start_ptr.y};
		if (!drag_.moved) {
			if (std::hypot(d.x, d.y) < kDragStartCss * css)
				return r;
			drag_.moved = true;
			clear_animation(it);
		}
		State s = drag_.start;
		const size_t guides_before = guides_.size();
		guides_.clear();
		switch (drag_.kind) {
		case DragKind::Move: {
			r.cursor = Cursor::Move;
			s.pos = {s.pos.x + d.x, s.pos.y + d.y};
			uint32_t cw = 0, ch = 0;
			if (snap_ && !in.ctrl && canvas(cw, ch)) {
				// Box edges and center snap to the canvas edges and center.
				Vec mn, mx;
				item_transform::extent(item_transform::box(s, drag_.sw, drag_.sh), mn, mx);
				const double reach = kSnapCss * css;
				const auto snap_axis = [&](double lo, double hi, double size, bool vertical) {
					double best = reach + 1, target = 0;
					for (double edge : {lo, (lo + hi) / 2, hi})
						for (double t : {0.0, size / 2, size})
							if (std::fabs(t - edge) < std::fabs(best)) {
								best = t - edge;
								target = t;
							}
					if (std::fabs(best) <= reach) {
						guides_.push_back({vertical, target});
						return best;
					}
					return 0.0;
				};
				s.pos.x += snap_axis(mn.x, mx.x, cw, true);
				s.pos.y += snap_axis(mn.y, mx.y, ch, false);
			}
			break;
		}
		case DragKind::Resize:
			s = item_transform::resize(drag_.start, drag_.sw, drag_.sh, drag_.hu, drag_.hv, p, !in.shift);
			break;
		case DragKind::Crop:
			r.cursor = Cursor::Crop;
			s = item_transform::crop(drag_.start, drag_.sw, drag_.sh, drag_.hu, drag_.hv, p);
			break;
		case DragKind::Rotate: {
			r.cursor = Cursor::Rotate;
			const Vec c = item_transform::at(item_transform::box(drag_.start, drag_.sw, drag_.sh), 0.5, 0.5);
			double rot = drag_.start.rot + degrees(std::atan2(p.y - c.y, p.x - c.x)) - drag_.angle0;
			if (in.shift)
				rot = std::round(rot / 15.0) * 15.0;
			s = item_transform::rotate(drag_.start, drag_.sw, drag_.sh, rot);
			break;
		}
		case DragKind::None:
			break;
		}
		item_transform::write(it, s);
		if (guides_before || !guides_.empty())
			publish();
		return r;
	}
	if (k == "move") {
		const Hit h = handle_at(in);
		int64_t hover = 0;
		if (h.item) {
			hover = h.item;
			if (h.rotate) {
				r.cursor = Cursor::Rotate;
			} else if (in.alt) {
				r.cursor = Cursor::Crop;
			} else {
				const Box b = item_transform::box(item(scene_, h.item));
				const Vec c = item_transform::at(b, 0.5, 0.5), hp = item_transform::at(b, h.hu, h.hv);
				double a = std::fmod(degrees(std::atan2(hp.y - c.y, hp.x - c.x)) + 360.0, 180.0);
				r.cursor = (a < 22.5 || a >= 157.5) ? Cursor::SizeWE
					   : a < 67.5		    ? Cursor::SizeNWSE
					   : a < 112.5		    ? Cursor::SizeNS
								    : Cursor::SizeNESW;
			}
		} else {
			const auto hits = items_at(p.x, p.y);
			hover = hits.empty() ? 0 : hits.front();
			obs_sceneitem_t *it = item(scene_, hover);
			r.cursor = it && !obs_sceneitem_locked(it) ? Cursor::Move : Cursor::Arrow;
		}
		if (hover != hover_) {
			hover_ = hover;
			publish();
		}
		return r;
	}
	if (k == "down" && in.button == 0) {
		if (drag_.kind != DragKind::None)
			end_drag(false);
		const Hit h = handle_at(in);
		if (h.item) {
			obs_sceneitem_t *it = item(scene_, h.item);
			obs_source_t *src = obs_sceneitem_get_source(it);
			drag_.kind = h.rotate ? DragKind::Rotate : in.alt ? DragKind::Crop : DragKind::Resize;
			drag_.scene = scene_;
			drag_.item = h.item;
			drag_.start = item_transform::read(it);
			drag_.sw = obs_source_get_width(src);
			drag_.sh = obs_source_get_height(src);
			drag_.start_ptr = p;
			drag_.hu = h.hu;
			drag_.hv = h.hv;
			const Vec c = item_transform::at(item_transform::box(drag_.start, drag_.sw, drag_.sh), 0.5, 0.5);
			drag_.angle0 = degrees(std::atan2(p.y - c.y, p.x - c.x));
			r.cursor = h.rotate ? Cursor::Rotate : in.alt ? Cursor::Crop : Cursor::Move;
			return r;
		}
		const auto hits = items_at(p.x, p.y);
		int64_t pick = hits.empty() ? 0 : hits.front();
		if (in.alt && selected_) {
			// Alt+click: the next item below the selected one at this point (overlapping sources).
			const auto f = std::find(hits.begin(), hits.end(), selected_);
			if (f != hits.end())
				pick = (f + 1 == hits.end()) ? hits.front() : *(f + 1);
		}
		select(pick);
		obs_sceneitem_t *it = item(scene_, pick);
		if (it && !obs_sceneitem_locked(it)) {
			obs_source_t *src = obs_sceneitem_get_source(it);
			drag_.kind = DragKind::Move;
			drag_.scene = scene_;
			drag_.item = pick;
			drag_.start = item_transform::read(it);
			drag_.sw = obs_source_get_width(src);
			drag_.sh = obs_source_get_height(src);
			drag_.start_ptr = p;
			r.cursor = Cursor::Move;
		}
		return r;
	}
	if (k == "up" && in.button == 0) {
		end_drag(false);
		return r;
	}
	if (k == "down" && in.button == 2 && drag_.kind == DragKind::None) {
		// Right press selects what is under the pointer (the UI opens the menu for it).
		const auto hits = items_at(p.x, p.y);
		if (std::find(hits.begin(), hits.end(), selected_) == hits.end())
			select(hits.empty() ? 0 : hits.front());
	}
	return r;
}

void SceneEditor::end_drag(bool cancel)
{
	if (drag_.kind == DragKind::None)
		return;
	const Drag d = drag_;
	drag_ = {};
	guides_.clear();
	obs_sceneitem_t *it = item(d.scene, d.item);
	if (it && d.moved) {
		if (cancel) {
			item_transform::write(it, d.start);
		} else {
			const State after = item_transform::read(it);
			if (!item_transform::same(after, d.start)) {
				static const char *const kLabels[] = {"", "move", "resize", "crop", "rotate"};
				commit({d.scene, d.item, d.start, after, kLabels[static_cast<int>(d.kind)], now_ms()});
			}
		}
	}
	publish();
}

bool SceneEditor::key(int vk, bool shift, bool ctrl)
{
	if (mode_ != Mode::Edit)
		return false;
	if (scene_ != scenes_.current_scene_id())
		after_scene_change();
	if (ctrl && (vk == 'Z' || vk == 'Y')) {
		step(vk == 'Y' || shift);
		return true;
	}
	if (vk == VK_ESCAPE) {
		if (drag_.kind != DragKind::None)
			end_drag(true);
		else
			select(0);
		return true;
	}
	int dx = 0, dy = 0;
	switch (vk) {
	case VK_LEFT:
		dx = -1;
		break;
	case VK_RIGHT:
		dx = 1;
		break;
	case VK_UP:
		dy = -1;
		break;
	case VK_DOWN:
		dy = 1;
		break;
	default:
		return false;
	}
	obs_sceneitem_t *it = item(scene_, selected_);
	if (!it || obs_sceneitem_locked(it) || drag_.kind != DragKind::None)
		return true;
	const int step = shift ? 10 : 1;
	const State before = item_transform::read(it);
	State after = before;
	after.pos = {before.pos.x + dx * step, before.pos.y + dy * step};
	item_transform::write(it, after);
	commit({scene_, selected_, before, item_transform::read(it), "nudge", now_ms()});
	return true;
}

// ---------------------------------------------------------------- history

void SceneEditor::commit(const Entry &e)
{
	if (obs_sceneitem_t *it = item(e.scene, e.item))
		clear_animation(it);
	Entry *last = undo_.empty() ? nullptr : &undo_.back();
	if (e.label == "nudge" && last && redo_.empty() && last->label == "nudge" && last->scene == e.scene &&
	    last->item == e.item && e.at_ms - last->at_ms < kNudgeMergeMs) {
		last->after = e.after; // one undo step for a burst of arrow presses
		last->at_ms = e.at_ms;
	} else {
		undo_.push_back(e);
		if (undo_.size() > kHistory)
			undo_.erase(undo_.begin());
	}
	redo_.clear();
	emit_transform(e.scene, e.item);
	emit_state();
	if (changed_)
		changed_();
}

bool SceneEditor::step(bool redo)
{
	end_drag(false);
	std::vector<Entry> &from = redo ? redo_ : undo_;
	std::vector<Entry> &to = redo ? undo_ : redo_;
	bool applied = false;
	while (!applied && !from.empty()) {
		Entry e = from.back();
		from.pop_back();
		if ((applied = apply_entry(e, redo)))
			to.push_back(e);
	}
	emit_state();
	return applied;
}

bool SceneEditor::apply_entry(const Entry &e, bool forward)
{
	obs_sceneitem_t *it = item(e.scene, e.item);
	if (!it)
		return false; // the item was removed since: skip this step
	item_transform::write(it, forward ? e.after : e.before);
	if (e.scene == scene_ && selected_ != e.item) {
		selected_ = e.item;
		publish();
	}
	emit_transform(e.scene, e.item);
	if (changed_)
		changed_();
	return true;
}

// ---------------------------------------------------------------- commands

bool SceneEditor::owns(const std::string &c)
{
	return c == "editor.set" || c == "editor.select" || c == "editor.undo" || c == "editor.redo" ||
	       c == "source.getTransform" || c == "source.setTransform" || c == "source.transformAction";
}

obs_data_t *SceneEditor::transform_json(const std::string &scene, obs_sceneitem_t *it) const
{
	const State s = item_transform::read(it);
	obs_source_t *src = obs_sceneitem_get_source(it);
	const uint32_t sw = obs_source_get_width(src), sh = obs_source_get_height(src);
	const Box b = item_transform::box(s, sw, sh);
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "sceneId", scene.c_str());
	obs_data_set_int(d, "itemId", obs_sceneitem_get_id(it));
	obs_data_set_string(d, "name", obs_source_get_name(src));
	obs_data_set_double(d, "x", s.pos.x);
	obs_data_set_double(d, "y", s.pos.y);
	obs_data_set_double(d, "scaleX", s.scale.x);
	obs_data_set_double(d, "scaleY", s.scale.y);
	obs_data_set_double(d, "rot", s.rot);
	obs_data_set_double(d, "width", std::hypot(b.ux.x, b.ux.y));
	obs_data_set_double(d, "height", std::hypot(b.uy.x, b.uy.y));
	obs_data_set_int(d, "sourceWidth", sw);
	obs_data_set_int(d, "sourceHeight", sh);
	OBSDataAutoRelease c = obs_data_create();
	obs_data_set_int(c, "left", s.crop_left);
	obs_data_set_int(c, "top", s.crop_top);
	obs_data_set_int(c, "right", s.crop_right);
	obs_data_set_int(c, "bottom", s.crop_bottom);
	obs_data_set_obj(d, "crop", c);
	obs_data_set_int(d, "alignment", s.alignment);
	obs_data_set_int(d, "boundsType", s.bounds_type);
	obs_data_set_double(d, "boundsWidth", s.bounds.x);
	obs_data_set_double(d, "boundsHeight", s.bounds.y);
	obs_data_set_bool(d, "flipH", s.scale.x < 0);
	obs_data_set_bool(d, "flipV", s.scale.y < 0);
	obs_data_set_bool(d, "locked", obs_sceneitem_locked(it));
	obs_data_set_bool(d, "visible", obs_sceneitem_visible(it));
	return d;
}

bool SceneEditor::parse_transform(obs_data_t *p, obs_sceneitem_t *it, State &s, protocol::Error &err) const
{
	s = item_transform::read(it);
	obs_source_t *src = obs_sceneitem_get_source(it);
	const uint32_t sw = obs_source_get_width(src), sh = obs_source_get_height(src);
	const auto bad = [&](const char *key) {
		err = {"invalid_params", std::string("invalid_value|") + key};
		return false;
	};
	// Optional finite number within [lo, hi] (by absolute value when `magnitude`).
	const auto num = [&](const char *key, double lo, double hi, double &out, bool &present, bool magnitude = false) {
		present = obs_data_has_user_value(p, key);
		if (!present)
			return true;
		protocol::Error e;
		if (!protocol::get_number(p, key, out, e))
			return bad(key);
		const double v = magnitude ? std::fabs(out) : out;
		if (!std::isfinite(out) || v < lo || v > hi)
			return bad(key);
		return true;
	};
	OBSDataAutoRelease crop;
	if (!protocol::get_object(p, "crop", crop, err, true))
		return false;
	if (crop) {
		int c[4] = {s.crop_left, s.crop_top, s.crop_right, s.crop_bottom};
		const char *keys[4] = {"left", "top", "right", "bottom"};
		for (int i = 0; i < 4; ++i) {
			if (!obs_data_has_user_value(crop, keys[i]))
				continue;
			int64_t v = 0;
			protocol::Error e;
			if (!protocol::get_int(crop, keys[i], v, e) || v < 0 || v > 100000)
				return bad("crop");
			c[i] = static_cast<int>(v);
		}
		if ((sw && c[0] + c[2] >= static_cast<int>(sw)) || (sh && c[1] + c[3] >= static_cast<int>(sh)))
			return bad("crop"); // at least one pixel of the source stays visible
		s.crop_left = c[0];
		s.crop_top = c[1];
		s.crop_right = c[2];
		s.crop_bottom = c[3];
	}
	double v = 0;
	bool has = false;
	if (!num("scaleX", 1e-4, 1e4, v, has, true))
		return false;
	if (has)
		s.scale.x = v;
	if (!num("scaleY", 1e-4, 1e4, v, has, true))
		return false;
	if (has)
		s.scale.y = v;
	// Size in canvas pixels: scale (or bounds) from the cropped source size.
	if (!num("width", 1, 1e6, v, has))
		return false;
	if (has) {
		if (s.bounds_type != OBS_BOUNDS_NONE)
			s.bounds.x = v;
		else if (!sw)
			return bad("width"); // the source has no size yet
		else
			s.scale.x = (s.scale.x < 0 ? -1 : 1) * v / item_transform::content_w(s, sw);
	}
	if (!num("height", 1, 1e6, v, has))
		return false;
	if (has) {
		if (s.bounds_type != OBS_BOUNDS_NONE)
			s.bounds.y = v;
		else if (!sh)
			return bad("height");
		else
			s.scale.y = (s.scale.y < 0 ? -1 : 1) * v / item_transform::content_h(s, sh);
	}
	if (!num("rot", -1e6, 1e6, v, has))
		return false;
	if (has)
		s.rot = item_transform::normalize_degrees(v);
	if (!num("x", -1e6, 1e6, v, has))
		return false;
	if (has)
		s.pos.x = v;
	if (!num("y", -1e6, 1e6, v, has))
		return false;
	if (has)
		s.pos.y = v;
	return true;
}

bool SceneEditor::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	if (scene_ != scenes_.current_scene_id())
		after_scene_change();
	if (c == "editor.set") {
		const bool has_mode = obs_data_has_user_value(p, "mode"), has_snap = obs_data_has_user_value(p, "snap");
		if (!has_mode && !has_snap) {
			err = {"invalid_params", "mode or snap required"};
			return false;
		}
		std::string mode;
		bool snap = snap_;
		if (has_mode && (!protocol::get_string(p, "mode", mode, err) || (mode != "edit" && mode != "interact"))) {
			err = {"invalid_params", "invalid_value|mode"};
			return false;
		}
		if (has_snap && !protocol::get_bool(p, "snap", snap, err))
			return false;
		if (has_mode) {
			mode_ = mode == "edit" ? Mode::Edit : Mode::Interact;
			if (mode_ == Mode::Interact) {
				end_drag(false);
				hover_ = 0;
			}
		}
		snap_ = snap;
		publish();
		result = state_json();
		emit_state();
		return true;
	}
	if (c == "editor.undo" || c == "editor.redo") {
		result = obs_data_create();
		obs_data_set_bool(result, "applied", step(c == "editor.redo"));
		return true;
	}

	std::string scene;
	int64_t id = 0;
	if (!protocol::get_string(p, "sceneId", scene, err) || !protocol::get_int(p, "itemId", id, err))
		return false;
	if (c == "editor.select") {
		if (scene != scene_) {
			err = {"rejected", "not_found|scene"}; // the editor works on the program scene
			return false;
		}
		if (id && !item(scene, id)) {
			err = {"not_found", "not_found|item"};
			return false;
		}
		select(id);
		result = state_json();
		return true;
	}
	obs_sceneitem_t *it = item(scene, id);
	if (!it) {
		err = {"not_found", "not_found|item"};
		return false;
	}
	if (c == "source.getTransform") {
		result = transform_json(scene, it);
		return true;
	}
	if (obs_sceneitem_locked(it)) {
		err = {"rejected", std::string("locked|") + obs_source_get_name(obs_sceneitem_get_source(it))};
		return false;
	}
	if (drag_.kind != DragKind::None)
		end_drag(false);
	const State before = item_transform::read(it);
	State next = before;
	std::string label = "transform";
	if (c == "source.setTransform") {
		if (!parse_transform(p, it, next, err))
			return false;
	} else if (c == "source.transformAction") {
		std::string name;
		item_transform::Action action;
		if (!protocol::get_string(p, "action", name, err))
			return false;
		if (!item_transform::parse_action(name, action)) {
			err = {"invalid_params", "invalid_value|action"};
			return false;
		}
		uint32_t cw = 0, ch = 0;
		if (!canvas(cw, ch)) {
			err = {"not_ready", "no video"};
			return false;
		}
		obs_source_t *src = obs_sceneitem_get_source(it);
		next = item_transform::apply(before, obs_source_get_width(src), obs_source_get_height(src), cw, ch, action);
		label = name;
	} else {
		err = {"unknown_command", "not handled by the editor: " + c};
		return false;
	}
	if (!item_transform::same(next, before)) {
		item_transform::write(it, next);
		commit({scene, id, before, item_transform::read(it), label, now_ms()});
	}
	result = transform_json(scene, it); // read back from libobs
	return true;
}

double SceneEditor::box_error() const
{
	obs_source_t *src = scenes_.source(scenes_.current_scene_id());
	obs_scene_t *scene = src ? obs_scene_from_source(src) : nullptr;
	double worst = 0;
	if (!scene)
		return -1;
	for (obs_sceneitem_t *it : list_items(scene)) {
		const Box ours = item_transform::box(it), obs = item_transform::libobs_box(it);
		for (const auto &hd : kHandles)
			worst = std::max(worst, dist(item_transform::at(ours, hd[0], hd[1]), item_transform::at(obs, hd[0], hd[1])));
	}
	return worst;
}

// ---------------------------------------------------------------- overlay (graphics thread)

namespace {

struct Painter {
	gs_effect_t *solid;
	gs_eparam_t *color;
	struct Quad {
		Vec a, b, c, d;
	};
	std::vector<Quad> quads;

	void line(Vec p, Vec q, double t)
	{
		const double l = dist(p, q);
		if (l < 1e-6)
			return;
		const Vec n{-(q.y - p.y) / l * t / 2, (q.x - p.x) / l * t / 2};
		quads.push_back({{p.x + n.x, p.y + n.y}, {q.x + n.x, q.y + n.y}, {p.x - n.x, p.y - n.y}, {q.x - n.x, q.y - n.y}});
	}
	void square(Vec c, double h)
	{
		quads.push_back({{c.x - h, c.y - h}, {c.x + h, c.y - h}, {c.x - h, c.y + h}, {c.x + h, c.y + h}});
	}
	void flush(const Rgba &rgba)
	{
		if (quads.empty())
			return;
		vec4 v;
		vec4_set(&v, rgba.r, rgba.g, rgba.b, rgba.a);
		gs_effect_set_vec4(color, &v);
		while (gs_effect_loop(solid, "Solid")) {
			// Immediate mode holds 512 vertices: draw in chunks of 80 quads.
			for (size_t i = 0; i < quads.size(); i += 80) {
				gs_render_start(true);
				for (size_t j = i; j < std::min(quads.size(), i + 80); ++j) {
					const Quad &q = quads[j];
					for (const Vec *v2 : {&q.a, &q.b, &q.c, &q.b, &q.d, &q.c})
						gs_vertex2f(static_cast<float>(v2->x), static_cast<float>(v2->y));
				}
				gs_render_stop(GS_TRIS);
			}
		}
		quads.clear();
	}
};

} // namespace

void SceneEditor::draw(const View &view)
{
	Overlay o;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		o = overlay_;
	}
	if (!o.edit || !o.scene || (!o.selected && !o.hover && o.guides.empty()))
		return;
	OBSSourceAutoRelease src = obs_weak_source_get_source(o.scene);
	obs_scene_t *scene = src ? obs_scene_from_source(src) : nullptr;
	if (!scene)
		return;
	struct Found {
		int64_t id;
		Box box;
		bool locked, visible;
	};
	struct Ctx {
		const Overlay *o;
		std::vector<Found> found;
	} ctx{&o, {}};
	obs_scene_enum_items( // holds the scene lock; items stay valid inside the callback
		scene,
		[](obs_scene_t *, obs_sceneitem_t *it, void *param) {
			auto *c = static_cast<Ctx *>(param);
			const int64_t id = obs_sceneitem_get_id(it);
			if (id == c->o->selected || id == c->o->hover)
				c->found.push_back({id, item_transform::box(it), obs_sceneitem_locked(it), obs_sceneitem_visible(it)});
			return true;
		},
		&ctx);

	const auto win = [&](Vec p) { return Vec{view.x + p.x * view.scale, view.y + p.y * view.scale}; };
	const double dpi = view.dpi > 0 ? view.dpi : 1;
	const double thin = std::max(1.0, std::round(dpi));
	const double thick = std::max(2.0, std::round(2 * dpi));
	const auto outline = [&](Painter &pt, const Box &b, double t) {
		const Vec a = win(item_transform::at(b, 0, 0)), c = win(item_transform::at(b, 1, 0)),
			  d = win(item_transform::at(b, 1, 1)), e = win(item_transform::at(b, 0, 1));
		pt.line(a, c, t);
		pt.line(c, d, t);
		pt.line(d, e, t);
		pt.line(e, a, t);
	};

	gs_viewport_push();
	gs_projection_push();
	gs_matrix_push();
	gs_matrix_identity();
	gs_set_viewport(0, 0, static_cast<int>(view.cx), static_cast<int>(view.cy));
	gs_ortho(0.0f, static_cast<float>(view.cx), 0.0f, static_cast<float>(view.cy), -100.0f, 100.0f);
	Painter pt{obs_get_base_effect(OBS_EFFECT_SOLID), nullptr, {}};
	pt.color = gs_effect_get_param_by_name(pt.solid, "color");

	for (const Found &f : ctx.found)
		if (f.id == o.hover && f.id != o.selected && f.visible)
			outline(pt, f.box, thin);
	pt.flush(kHover);

	for (const Found &f : ctx.found) {
		if (f.id != o.selected)
			continue;
		overlay_draws_.fetch_add(1);
		outline(pt, f.box, thick);
		const Rgba &col = f.locked ? kLocked : f.visible ? kSelected : kHidden;
		if (!f.locked && f.visible) {
			const double uy = std::hypot(f.box.uy.x, f.box.uy.y);
			const Vec top = win(item_transform::at(f.box, 0.5, 0));
			if (uy > 1e-6) {
				const double r = kRotateCss * dpi;
				const Vec rp{top.x - f.box.uy.x / uy * r, top.y - f.box.uy.y / uy * r};
				pt.line(top, rp, thin);
				pt.square(rp, (kHandleHalfCss + 1) * dpi);
			}
			for (const auto &hd : kHandles)
				pt.square(win(item_transform::at(f.box, hd[0], hd[1])), (kHandleHalfCss + 1) * dpi);
			pt.flush(col);
			for (const auto &hd : kHandles)
				pt.square(win(item_transform::at(f.box, hd[0], hd[1])), (kHandleHalfCss - 1) * dpi);
			if (uy > 1e-6) {
				const double r = kRotateCss * dpi;
				pt.square({top.x - f.box.uy.x / uy * r, top.y - f.box.uy.y / uy * r}, (kHandleHalfCss - 1) * dpi);
			}
			pt.flush(kHandleFill);
		}
		pt.flush(col);
	}

	for (const Guide &g : o.guides) {
		const Vec a = g.vertical ? win({g.pos, 0}) : Vec{static_cast<double>(view.x), view.y + g.pos * view.scale};
		const Vec b = g.vertical ? Vec{view.x + g.pos * view.scale, static_cast<double>(view.y + view.h)}
					 : Vec{static_cast<double>(view.x + view.w), view.y + g.pos * view.scale};
		pt.line(a, b, thin);
	}
	pt.flush(kGuide);

	gs_matrix_pop();
	gs_projection_pop();
	gs_viewport_pop();
}
