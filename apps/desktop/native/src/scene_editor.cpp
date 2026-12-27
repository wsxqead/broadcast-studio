#include "scene_editor.hpp"

#include "host_log.hpp"

#include <graphics/matrix4.h>
#include <graphics/vec3.h>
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
constexpr Rgba kSafe{0.82f, 0.82f, 0.82f, 0.85f};
constexpr Rgba kHandleFill{1.0f, 1.0f, 1.0f, 1.0f};
// Colour assist: selection stays blue; locked turns yellow, guides white-yellow (no red/green/pink pairs).
constexpr Rgba kSelectedAssist{0.0f, 0.45f, 1.0f, 1.0f};
constexpr Rgba kLockedAssist{1.0f, 0.85f, 0.0f, 1.0f};
constexpr Rgba kGuideAssist{1.0f, 0.95f, 0.45f, 1.0f};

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

Vec transform_point(const matrix4 &m, Vec p)
{
	vec3 v;
	vec3_set(&v, static_cast<float>(p.x), static_cast<float>(p.y), 0.0f);
	vec3_transform(&v, &v, &m);
	return {v.x, v.y};
}

Box transform_box(const matrix4 &m, const Box &b)
{
	const Vec o = transform_point(m, b.origin);
	const Vec x = transform_point(m, {b.origin.x + b.ux.x, b.origin.y + b.ux.y});
	const Vec y = transform_point(m, {b.origin.x + b.uy.x, b.origin.y + b.uy.y});
	return {o, {x.x - o.x, x.y - o.y}, {y.x - o.x, y.y - o.y}};
}

obs_scene_t *items_of(obs_source_t *src) // a scene or a group
{
	if (!src)
		return nullptr;
	obs_scene_t *scene = obs_scene_from_source(src);
	return scene ? scene : obs_group_from_source(src);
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
	// A portrait scene has its own size.
	if (scenes_.is_portrait(scenes_.edit_scene_id()))
		if (obs_source_t *scene = scenes_.source(scenes_.edit_scene_id())) {
			w = obs_source_get_width(scene);
			h = obs_source_get_height(scene);
			return true;
		}
	obs_video_info ovi = {};
	if (!obs_get_video_info(&ovi))
		return false;
	w = ovi.base_width;
	h = ovi.base_height;
	return true;
}

obs_sceneitem_t *SceneEditor::group_item(const std::string &group) const
{
	obs_source_t *src = group.empty() ? nullptr : scenes_.source(group);
	obs_scene_t *scene = src ? items_of(scenes_.source(scene_)) : nullptr;
	if (!scene)
		return nullptr;
	for (obs_sceneitem_t *it : list_items(scene))
		if (obs_sceneitem_get_source(it) == src)
			return it;
	return nullptr;
}

Box SceneEditor::on_canvas(const Box &b) const
{
	obs_sceneitem_t *g = group_item(group_);
	if (!g)
		return b;
	matrix4 m;
	obs_sceneitem_get_draw_transform(g, &m);
	return transform_box(m, b);
}

Vec SceneEditor::to_item_space(Vec p) const
{
	obs_sceneitem_t *g = group_item(group_);
	if (!g)
		return p;
	matrix4 m, inverse;
	obs_sceneitem_get_draw_transform(g, &m);
	matrix4_inv(&inverse, &m);
	return transform_point(inverse, p);
}

std::vector<int64_t> SceneEditor::items_at(double x, double y) const
{
	std::vector<int64_t> out;
	obs_scene_t *scene = items_of(scenes_.source(target()));
	obs_sceneitem_t *group = group_item(group_);
	if (!scene || (group && !obs_sceneitem_visible(group)))
		return out;
	const auto list = list_items(scene);
	for (auto it = list.rbegin(); it != list.rend(); ++it) { // top first
		if (!obs_sceneitem_visible(*it))
			continue; // hidden items are not picked on the preview (the source list still selects them)
		double u = 0, v = 0;
		if (item_transform::to_unit(on_canvas(item_transform::box(*it)), {x, y}, u, v) && u >= 0 && u <= 1 && v >= 0 && v <= 1)
			out.push_back(obs_sceneitem_get_id(*it));
	}
	return out;
}

SceneEditor::Hit SceneEditor::handle_at(const Input &in) const
{
	Hit h;
	obs_sceneitem_t *it = item(target(), selected_);
	if (!it || obs_sceneitem_locked(it) || !obs_sceneitem_visible(it))
		return h;
	const Box b = on_canvas(item_transform::box(it));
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
	obs_source_t *group = group_.empty() ? nullptr : scenes_.source(group_);
	OBSWeakSourceAutoRelease weak_group = group ? obs_source_get_weak_source(group) : nullptr;
	overlay_.group = weak_group.Get();
	overlay_.selected = selected_;
	overlay_.hover = hover_;
	overlay_.edit = mode_ == Mode::Edit;
	overlay_.guides = guides_;
	overlay_.also = also_;
	overlay_.safe_areas = safe_areas_;
	overlay_.spacing = spacing_;
}

obs_data_t *SceneEditor::state_json() const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "mode", mode_ == Mode::Edit ? "edit" : "interact");
	obs_data_set_bool(d, "snap", snap_);
	obs_data_set_int(d, "snapDistance", snap_distance_);
	obs_data_set_bool(d, "snapScreen", snap_screen_);
	obs_data_set_bool(d, "snapCenter", snap_center_);
	obs_data_set_bool(d, "snapSources", snap_sources_);
	obs_data_set_bool(d, "safeAreas", safe_areas_);
	obs_data_set_bool(d, "spacing", spacing_);
	OBSDataArrayAutoRelease also = obs_data_array_create();
	for (int64_t id : also_) {
		OBSDataAutoRelease one = obs_data_create();
		obs_data_set_int(one, "itemId", id);
		obs_data_array_push_back(also, one);
	}
	obs_data_set_array(d, "also", also);
	obs_data_set_string(d, "sceneId", scene_.empty() ? scenes_.edit_scene_id().c_str() : target().c_str());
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

void SceneEditor::select(int64_t id, const std::string &group)
{
	select_set(id, {}, group);
}

void SceneEditor::select_set(int64_t id, std::vector<int64_t> also, const std::string &group)
{
	std::erase_if(also, [&](int64_t one) { return one == id || !one; });
	if (id == selected_ && group == group_ && also == also_)
		return;
	if (group != group_)
		hover_ = 0;
	group_ = group;
	selected_ = id;
	also_ = std::move(also);
	publish();
	emit_state();
}

std::vector<int64_t> SceneEditor::picked() const
{
	std::vector<int64_t> out;
	if (selected_ && item(target(), selected_))
		out.push_back(selected_);
	for (int64_t id : also_)
		if (item(target(), id))
			out.push_back(id);
	return out;
}

std::vector<SceneEditor::Placement> SceneEditor::capture_many(const std::string &scene, const std::vector<int64_t> &ids) const
{
	std::vector<Placement> out;
	for (int64_t id : ids)
		for (Placement &p : capture(scene, id))
			if (std::none_of(out.begin(), out.end(), [&](const Placement &o) { return o.scene == p.scene && o.item == p.item; }))
				out.push_back(std::move(p));
	return out;
}

void SceneEditor::after_scene_change()
{
	const std::string cur = scenes_.edit_scene_id();
	if (cur != scene_) {
		if (drag_.kind != DragKind::None)
			end_drag(false);
		scene_ = cur;
		group_.clear();
		selected_ = hover_ = 0;
		also_.clear();
		guides_.clear();
		publish();
		emit_state();
		return;
	}
	if (drag_.kind != DragKind::None && !item(drag_.scene, drag_.item))
		end_drag(false); // the item is gone: also lets its group resize again
	if (!group_.empty() && !group_item(group_)) { // ungrouped, removed, or undone
		group_.clear();
		selected_ = hover_ = 0;
	}
	if (hover_ && !item(target(), hover_))
		hover_ = 0;
	if (selected_ && !item(target(), selected_))
		selected_ = 0;
	std::erase_if(also_, [&](int64_t id) { return !item(target(), id); });
	if (!selected_ && !also_.empty()) {
		selected_ = also_.back();
		also_.pop_back();
	}
	publish();
	emit_state(); // only sent when something changed
}

void SceneEditor::reset()
{
	drag_ = {};
	selected_ = hover_ = 0;
	also_.clear();
	group_.clear();
	scene_.clear();
	guides_.clear();
	undo_.clear();
	redo_.clear();
	last_state_.clear();
	std::lock_guard<std::mutex> lock(mutex_);
	overlay_ = {};
	overlay_.edit = mode_ == Mode::Edit;
}

std::vector<SceneEditor::SnapLine> SceneEditor::snap_lines(uint32_t cw, uint32_t ch) const
{
	std::vector<SnapLine> out;
	if (snap_screen_)
		for (const bool vertical : {true, false}) {
			out.push_back({SnapLine::Screen, vertical, 0.0});
			out.push_back({SnapLine::Screen, vertical, static_cast<double>(vertical ? cw : ch)});
		}
	if (snap_center_) {
		out.push_back({SnapLine::Screen, true, cw / 2.0});
		out.push_back({SnapLine::Screen, false, ch / 2.0});
	}
	obs_scene_t *scene = snap_sources_ ? items_of(scenes_.source(target())) : nullptr;
	if (!scene)
		return out;
	for (obs_sceneitem_t *it : list_items(scene)) {
		const int64_t id = obs_sceneitem_get_id(it);
		if (!obs_sceneitem_visible(it) || id == drag_.item ||
		    std::any_of(drag_.others.begin(), drag_.others.end(), [&](const auto &o) { return o.first == id; }))
			continue;
		Vec mn, mx;
		item_transform::extent(on_canvas(item_transform::box(it)), mn, mx); // inside a group too
		if (mx.x - mn.x < 1 || mx.y - mn.y < 1)
			continue; // no picture (an audio source)
		for (const double x : {mn.x, mx.x})
			out.push_back({SnapLine::Edge, true, x});
		for (const double y : {mn.y, mx.y})
			out.push_back({SnapLine::Edge, false, y});
		out.push_back({SnapLine::Center, true, (mn.x + mx.x) / 2});
		out.push_back({SnapLine::Center, false, (mn.y + mx.y) / 2});
	}
	return out;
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
	if (scene_ != scenes_.edit_scene_id())
		after_scene_change();
	r.handled = true;
	const std::string k = in.kind;
	const double css = in.canvas_per_px * in.dpi;
	const Vec p{in.x, in.y};
	const Vec local = to_item_space(p); // the same point as the selected item sees it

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
			end_drag(false);
			publish();
			return r;
		}
		const Vec d{local.x - drag_.start_ptr.x, local.y - drag_.start_ptr.y};
		if (!drag_.moved) {
			if (dist(p, drag_.start_canvas) < kDragStartCss * css)
				return r;
			drag_.moved = true;
			clear_animation(it);
			for (const auto &[id, state] : drag_.others)
				if (obs_sceneitem_t *other = item(drag_.scene, id))
					clear_animation(other);
		}
		State s = drag_.start;
		const size_t guides_before = guides_.size();
		guides_.clear();
		switch (drag_.kind) {
		case DragKind::Move: {
			r.cursor = Cursor::Move;
			s.pos = {s.pos.x + d.x, s.pos.y + d.y};
			uint32_t cw = 0, ch = 0;
			if (snap_ && !in.ctrl && canvas(cw, ch)) { // compared on the canvas, inside a group too
				// The box around everything being moved snaps to the canvas and to the other sources.
				Vec mn, mx;
				item_transform::extent(on_canvas(item_transform::box(s, drag_.sw, drag_.sh)), mn, mx);
				for (const auto &[id, state] : drag_.others)
					if (obs_sceneitem_t *other = item(drag_.scene, id)) {
						obs_source_t *src = obs_sceneitem_get_source(other);
						State moved = state;
						moved.pos = {moved.pos.x + d.x, moved.pos.y + d.y};
						Vec lo, hi;
						item_transform::extent(on_canvas(item_transform::box(moved, obs_source_get_width(src), obs_source_get_height(src))), lo, hi);
						mn = {std::min(mn.x, lo.x), std::min(mn.y, lo.y)};
						mx = {std::max(mx.x, hi.x), std::max(mx.y, hi.y)};
					}
				const double reach = snap_distance_ * css;
				std::vector<SnapLine> lines = snap_lines(cw, ch);
				const auto snap_axis = [&](double lo, double hi, bool vertical) {
					double best = reach + 1, target = 0;
					for (const SnapLine &l : lines) {
						if (l.vertical != vertical)
							continue;
						const double mid = (lo + hi) / 2;
						// Screen lines take any of the three; a source's center takes only our center.
						for (double edge : {lo, mid, hi}) {
							if (l.kind == SnapLine::Edge && edge == mid)
								continue;
							if (l.kind == SnapLine::Center && edge != mid)
								continue;
							if (std::fabs(l.pos - edge) < std::fabs(best)) {
								best = l.pos - edge;
								target = l.pos;
							}
						}
					}
					if (std::fabs(best) <= reach) {
						guides_.push_back({vertical, target});
						return best;
					}
					return 0.0;
				};
				const double sx = snap_axis(mn.x, mx.x, true), sy = snap_axis(mn.y, mx.y, false);
				if (sx != 0.0 || sy != 0.0) { // a canvas offset, as the item's own space sees it
					const Vec from = to_item_space({0, 0}), to = to_item_space({sx, sy});
					s.pos.x += to.x - from.x;
					s.pos.y += to.y - from.y;
				}
			}
			for (const auto &[id, state] : drag_.others)
				if (obs_sceneitem_t *other = item(drag_.scene, id)) {
					State moved = state;
					moved.pos = {moved.pos.x + s.pos.x - drag_.start.pos.x, moved.pos.y + s.pos.y - drag_.start.pos.y};
					item_transform::write(other, moved);
				}
			break;
		}
		case DragKind::Resize: {
			Vec to = local;
			uint32_t cw = 0, ch = 0;
			// An upright box (in an upright group): the dragged edge snaps like a moved one.
			obs_sceneitem_t *holder = group_item(group_);
			const bool upright = !holder || std::fabs(obs_sceneitem_get_rot(holder)) < 0.01f;
			if (snap_ && !in.ctrl && upright && std::fabs(drag_.start.rot) < 0.01 && canvas(cw, ch)) {
				const double reach = snap_distance_ * css;
				double bx = reach + 1, by = reach + 1;
				for (const SnapLine &l : snap_lines(cw, ch)) {
					double &best = l.vertical ? bx : by;
					const double delta = l.pos - (l.vertical ? p.x : p.y);
					if ((l.vertical ? drag_.hu : drag_.hv) != 0.5 && std::fabs(delta) < std::fabs(best))
						best = delta;
				}
				Vec snapped = p;
				if (std::fabs(bx) <= reach) {
					snapped.x += bx;
					guides_.push_back({true, snapped.x});
				}
				if (std::fabs(by) <= reach) {
					snapped.y += by;
					guides_.push_back({false, snapped.y});
				}
				if (std::fabs(bx) <= reach || std::fabs(by) <= reach)
					to = to_item_space(snapped);
			}
			s = item_transform::resize(drag_.start, drag_.sw, drag_.sh, drag_.hu, drag_.hv, to, !in.shift);
			break;
		}
		case DragKind::Crop:
			r.cursor = Cursor::Crop;
			s = item_transform::crop(drag_.start, drag_.sw, drag_.sh, drag_.hu, drag_.hv, local);
			break;
		case DragKind::Rotate: {
			r.cursor = Cursor::Rotate;
			const Vec c = item_transform::at(item_transform::box(drag_.start, drag_.sw, drag_.sh), 0.5, 0.5);
			double rot = drag_.start.rot + degrees(std::atan2(local.y - c.y, local.x - c.x)) - drag_.angle0;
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
				const Box b = on_canvas(item_transform::box(item(target(), h.item)));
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
			obs_sceneitem_t *it = item(target(), hover);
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
		// Starts a drag of the item `id` of the current target; `point` is the press in item space.
		const auto begin = [&](int64_t id, DragKind kind, double hu, double hv) {
			obs_sceneitem_t *it = item(target(), id);
			if (!it || obs_sceneitem_locked(it))
				return false;
			obs_source_t *src = obs_sceneitem_get_source(it);
			drag_.kind = kind;
			drag_.scene = target();
			drag_.item = id;
			drag_.start = item_transform::read(it);
			drag_.before = capture(drag_.scene, id);
			drag_.others.clear();
			if (kind == DragKind::Move) {
				std::vector<int64_t> moving{id};
				for (int64_t one : picked())
					if (one != id)
						if (obs_sceneitem_t *other = item(drag_.scene, one); other && !obs_sceneitem_locked(other)) {
							drag_.others.emplace_back(one, item_transform::read(other));
							moving.push_back(one);
						}
				drag_.before = capture_many(drag_.scene, moving);
			}
			drag_.sw = obs_source_get_width(src);
			drag_.sh = obs_source_get_height(src);
			drag_.start_canvas = p;
			drag_.start_ptr = to_item_space(p);
			drag_.hu = hu;
			drag_.hv = hv;
			// Without this the group would resize around the item on every frame of the drag.
			if (!group_.empty())
				for (const auto &[sc, one] : scenes_.group_uses(group_))
					if (obs_sceneitem_t *g = item(sc, one)) {
						drag_.groups.emplace_back(g);
						obs_sceneitem_defer_group_resize_begin(g);
					}
			return true;
		};
		const Hit h = handle_at(in);
		if (h.item) {
			const DragKind kind = h.rotate ? DragKind::Rotate : in.alt ? DragKind::Crop : DragKind::Resize;
			if (begin(h.item, kind, h.hu, h.hv)) {
				const Vec c = item_transform::at(item_transform::box(drag_.start, drag_.sw, drag_.sh), 0.5, 0.5);
				drag_.angle0 = degrees(std::atan2(drag_.start_ptr.y - c.y, drag_.start_ptr.x - c.x));
				r.cursor = h.rotate ? Cursor::Rotate : in.alt ? Cursor::Crop : Cursor::Move;
			}
			return r;
		}
		if (in.ctrl) { // Ctrl+click: the item inside the group under the pointer
			select(0); // back to the scene's own items
			for (int64_t id : items_at(p.x, p.y)) {
				const std::string group = scenes_.group_of(item(scene_, id));
				if (group.empty())
					continue;
				select(0, group);
				const auto inside = items_at(p.x, p.y);
				if (!inside.empty()) {
					select(inside.front(), group);
					if (begin(inside.front(), DragKind::Move, -1, -1))
						r.cursor = Cursor::Move;
					return r;
				}
				select(0);
			}
		}
		auto hits = items_at(p.x, p.y);
		if (hits.empty() && !group_.empty()) { // outside the group's items: leave the group
			select(0);
			hits = items_at(p.x, p.y);
		}
		int64_t pick = hits.empty() ? 0 : hits.front();
		if (in.alt && selected_) {
			// Alt+click: the next item below the selected one at this point (overlapping sources).
			const auto f = std::find(hits.begin(), hits.end(), selected_);
			if (f != hits.end())
				pick = (f + 1 == hits.end()) ? hits.front() : *(f + 1);
		}
		std::vector<int64_t> set = picked();
		const bool in_set = std::find(set.begin(), set.end(), pick) != set.end();
		if (in.shift && pick) { // Shift+click adds to the selection, or takes away from it
			if (in_set) {
				std::erase(set, pick);
				const int64_t first = set.empty() ? 0 : set.front();
				select_set(first, set, group_);
				return r;
			}
			select_set(pick, set, group_);
		} else if (in_set && !in.alt) {
			select_set(pick, set, group_); // pressing one of the selected ones keeps them all (to drag them)
		} else {
			select(pick, group_);
		}
		if (begin(pick, DragKind::Move, -1, -1))
			r.cursor = Cursor::Move;
		return r;
	}
	if (k == "up" && in.button == 0) {
		end_drag(false);
		return r;
	}
	if (k == "down" && in.button == 2 && drag_.kind == DragKind::None) {
		// Right press selects what is under the pointer (the UI opens the menu for it).
		auto hits = items_at(p.x, p.y);
		const std::vector<int64_t> chosen = picked();
		if (std::none_of(hits.begin(), hits.end(), [&](int64_t id) { return std::find(chosen.begin(), chosen.end(), id) != chosen.end(); })) {
			if (!group_.empty()) {
				select(0);
				hits = items_at(p.x, p.y);
			}
			select(hits.empty() ? 0 : hits.front());
		}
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
	if (it && d.moved && cancel) {
		item_transform::write(it, d.start);
		for (const auto &[id, state] : d.others)
			if (obs_sceneitem_t *other = item(d.scene, id))
				item_transform::write(other, state);
	}
	for (const OBSSceneItem &g : d.groups)
		obs_sceneitem_defer_group_resize_end(g);
	if (it && d.moved && !cancel && !item_transform::same(item_transform::read(it), d.start)) {
		static const char *const kLabels[] = {"", "move", "resize", "crop", "rotate"};
		changed(d.scene, d.item, d.before, kLabels[static_cast<int>(d.kind)]);
		for (const auto &[id, state] : d.others)
			emit_transform(d.scene, id);
	}
	publish();
}

bool SceneEditor::key(int vk, bool shift, bool ctrl)
{
	if (mode_ != Mode::Edit)
		return false;
	if (scene_ != scenes_.edit_scene_id())
		after_scene_change();
	if (ctrl && (vk == 'Z' || vk == 'Y')) {
		step(vk == 'Y' || shift);
		return true;
	}
	if (vk == VK_ESCAPE) {
		if (drag_.kind != DragKind::None)
			end_drag(true);
		else if (!group_.empty()) { // first back to the group itself, then nothing
			obs_sceneitem_t *g = group_item(group_);
			select(g ? obs_sceneitem_get_id(g) : 0);
		} else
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
	obs_sceneitem_t *it = item(target(), selected_);
	if (!it || obs_sceneitem_locked(it) || drag_.kind != DragKind::None)
		return true;
	const int step = shift ? 10 : 1;
	std::vector<int64_t> moving;
	for (int64_t id : picked())
		if (!obs_sceneitem_locked(item(target(), id)))
			moving.push_back(id);
	const auto before = capture_many(target(), moving);
	for (int64_t id : moving) {
		obs_sceneitem_t *one = item(target(), id);
		State after = item_transform::read(one);
		after.pos = {after.pos.x + dx * step, after.pos.y + dy * step};
		item_transform::write(one, after);
		if (id != selected_) {
			clear_animation(one);
			emit_transform(target(), id);
		}
	}
	changed(target(), selected_, before, "nudge");
	return true;
}

// ---------------------------------------------------------------- history

std::vector<SceneEditor::Placement> SceneEditor::capture(const std::string &scene, int64_t id) const
{
	std::vector<Placement> out;
	const auto add = [&](const std::string &sc, int64_t one) {
		if (obs_sceneitem_t *it = item(sc, one))
			out.push_back({sc, one, item_transform::read(it)});
	};
	const std::string group = scenes_.is_group_id(scene) ? scene : scenes_.group_of(item(scene, id));
	if (group.empty()) {
		add(scene, id);
		return out;
	}
	for (const auto &[sc, one] : scenes_.group_uses(group))
		add(sc, one);
	if (obs_scene_t *inner = items_of(scenes_.source(group)))
		for (obs_sceneitem_t *it : list_items(inner))
			add(group, obs_sceneitem_get_id(it));
	return out;
}

bool SceneEditor::restore(const std::vector<Placement> &placements)
{
	std::vector<obs_sceneitem_t *> items, groups;
	for (const Placement &p : placements) {
		obs_sceneitem_t *it = item(p.scene, p.item);
		if (!it)
			return false;
		items.push_back(it);
		if (obs_sceneitem_is_group(it))
			groups.push_back(it);
	}
	// Written together, between frames: the groups resize once, around the restored items.
	obs_enter_graphics();
	for (obs_sceneitem_t *g : groups)
		obs_sceneitem_defer_group_resize_begin(g);
	for (size_t i = 0; i < items.size(); ++i)
		item_transform::write(items[i], placements[i].state);
	for (obs_sceneitem_t *g : groups)
		obs_sceneitem_defer_group_resize_end(g);
	obs_leave_graphics();
	return true;
}

void SceneEditor::changed(const std::string &scene, int64_t id, const std::vector<Placement> &before, const std::string &label)
{
	if (obs_sceneitem_t *it = item(scene, id))
		clear_animation(it);
	Entry e;
	e.scene = scene;
	e.item = id;
	e.before = before;
	std::vector<int64_t> ids;
	for (const Placement &p : before)
		if (p.scene == scene)
			ids.push_back(p.item);
	e.after = capture_many(scene, ids.empty() ? std::vector<int64_t>{id} : ids);
	e.label = label;
	e.at_ms = now_ms();
	push(std::move(e));
	emit_transform(scene, id);
}

void SceneEditor::push(Entry e)
{
	Entry *last = undo_.empty() ? nullptr : &undo_.back();
	if (e.label == "nudge" && last && redo_.empty() && last->label == "nudge" && last->scene == e.scene &&
	    last->item == e.item && e.at_ms - last->at_ms < kNudgeMergeMs && last->before.size() == e.before.size() &&
	    std::equal(e.before.begin(), e.before.end(), last->before.begin(), [](const Placement &a, const Placement &b) { return a.item == b.item && a.scene == b.scene; })) {
		last->after = std::move(e.after); // one undo step for a burst of arrow presses
		last->at_ms = e.at_ms;
	} else {
		undo_.push_back(std::move(e));
		if (undo_.size() > kHistory)
			undo_.erase(undo_.begin());
	}
	redo_.clear();
	emit_state();
	if (changed_)
		changed_();
}

void SceneEditor::record_layout(const std::string &scene, const std::string &label, OBSData before, OBSData after)
{
	Entry e;
	e.kind = Entry::Kind::Layout;
	e.scene = scene;
	e.label = label;
	e.layout_before = std::move(before);
	e.layout_after = std::move(after);
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_content(const std::string &scene, const std::string &label, OBSData before, OBSData after)
{
	Entry e;
	e.kind = Entry::Kind::Content;
	e.scene = scene;
	e.label = label;
	e.layout_before = std::move(before);
	e.layout_after = std::move(after);
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_input(const std::string &source, const std::string &label, OBSData before, OBSData after)
{
	if (std::string(obs_data_get_json(before)) == obs_data_get_json(after))
		return;
	Entry *last = undo_.empty() ? nullptr : &undo_.back();
	Entry e;
	e.kind = Entry::Kind::Input;
	e.scene = source;
	e.label = label;
	e.layout_after = std::move(after);
	e.at_ms = now_ms();
	if (last && redo_.empty() && last->kind == Entry::Kind::Input && last->scene == source && last->label == label &&
	    e.at_ms - last->at_ms < kNudgeMergeMs) {
		last->layout_after = std::move(e.layout_after);
		last->at_ms = e.at_ms;
		if (changed_)
			changed_();
		return;
	}
	e.layout_before = std::move(before);
	push(std::move(e));
}

SceneEditor::Blend SceneEditor::blend_of(const std::string &scene, int64_t id) const
{
	SceneItemInfo info;
	if (!scenes_.item(scene, id, info))
		return {};
	return {info.blend_mode, info.blend_method, info.scale_filter};
}

void SceneEditor::record_blend(const std::string &scene, int64_t id, const Blend &before, const Blend &after)
{
	if (before.mode == after.mode && before.method == after.method && before.scale == after.scale)
		return;
	Entry e;
	e.kind = Entry::Kind::Blend;
	e.scene = scene;
	e.item = id;
	e.label = "blend";
	e.blend_before = before;
	e.blend_after = after;
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_visible(const std::string &scene, int64_t id, bool before, bool after)
{
	if (before == after)
		return;
	Entry e;
	e.kind = Entry::Kind::Visible;
	e.scene = scene;
	e.item = id;
	e.label = "visibility";
	e.visible_before = before;
	e.visible_after = after;
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_extras(const std::string &scene, int64_t id, OBSData before, OBSData after)
{
	if (std::string(obs_data_get_json(before)) == obs_data_get_json(after))
		return;
	Entry e;
	e.kind = Entry::Kind::Extras;
	e.scene = scene;
	e.item = id;
	e.label = "itemExtras";
	e.layout_before = std::move(before);
	e.layout_after = std::move(after);
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_scene_remove(std::vector<std::pair<std::string, OBSData>> removed)
{
	if (removed.empty())
		return;
	Entry e;
	e.kind = Entry::Kind::SceneRemove;
	e.label = "sceneRemove";
	e.scenes = std::move(removed);
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_scene_add(const std::string &id, OBSData snapshot)
{
	if (!snapshot)
		return;
	Entry e;
	e.kind = Entry::Kind::SceneAdd;
	e.label = "sceneAdd";
	e.scenes.emplace_back(id, std::move(snapshot));
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_rename(const std::string &source, const std::string &before, const std::string &after)
{
	if (before == after)
		return;
	Entry e;
	e.kind = Entry::Kind::Rename;
	e.scene = source;
	e.label = "rename";
	e.layout_before = obs_data_create();
	e.layout_after = obs_data_create();
	obs_data_release(e.layout_before);
	obs_data_release(e.layout_after);
	obs_data_set_string(e.layout_before, "name", before.c_str());
	obs_data_set_string(e.layout_after, "name", after.c_str());
	e.at_ms = now_ms();
	push(std::move(e));
}

void SceneEditor::record_audio(const std::string &channel, const std::string &label, OBSData before, OBSData after)
{
	if (!before || !after || std::string(obs_data_get_json(before)) == obs_data_get_json(after))
		return;
	const uint64_t now = now_ms();
	Entry *last = undo_.empty() ? nullptr : &undo_.back();
	// Two mute clicks stay two steps; a dragged slider is one.
	if (label != "audioMute" && last && redo_.empty() && last->kind == Entry::Kind::Audio && last->scene == channel &&
	    last->label == label && now - last->at_ms < kNudgeMergeMs) {
		last->layout_after = std::move(after);
		last->at_ms = now;
		if (changed_)
			changed_();
		return;
	}
	Entry e;
	e.kind = Entry::Kind::Audio;
	e.scene = channel;
	e.label = label;
	e.layout_before = std::move(before);
	e.layout_after = std::move(after);
	e.at_ms = now;
	push(std::move(e));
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
		else if (e.kind == Entry::Kind::Layout || e.kind == Entry::Kind::Content || e.kind == Entry::Kind::SceneRemove ||
			 e.kind == Entry::Kind::SceneAdd)
			break; // do not silently take back something older than what the button names
	}
	emit_state();
	return applied;
}

bool SceneEditor::apply_entry(const Entry &e, bool forward)
{
	if (e.kind == Entry::Kind::Layout) {
		// Only onto the same sources: an item added or removed since would be lost or come back.
		OBSDataAutoRelease now = scenes_.layout(e.scene);
		obs_data_t *expected = forward ? e.layout_before : e.layout_after;
		if (!now || SceneCatalog::layout_members(now) != SceneCatalog::layout_members(expected) ||
		    !scenes_.restore_layout(e.scene, forward ? e.layout_after : e.layout_before))
			return false;
		group_.clear();
		selected_ = hover_ = 0;
		publish();
		if (layout_changed_)
			layout_changed_();
		if (changed_)
			changed_();
		return true;
	}
	if (e.kind == Entry::Kind::Content) {
		OBSDataAutoRelease now = scenes_.layout(e.scene);
		obs_data_t *expected = forward ? e.layout_before : e.layout_after;
		std::vector<std::string> gone;
		if (!now || SceneCatalog::layout_members(now) != SceneCatalog::layout_members(expected) ||
		    !scenes_.restore_content(e.scene, forward ? e.layout_after : e.layout_before, gone))
			return false;
		group_.clear();
		selected_ = hover_ = 0;
		publish();
		if (removed_)
			removed_(gone);
		if (layout_changed_)
			layout_changed_();
		if (changed_)
			changed_();
		return true;
	}
	if (e.kind == Entry::Kind::Input) {
		if (!scenes_.apply_input(forward ? e.layout_after : e.layout_before))
			return false;
		if (layout_changed_)
			layout_changed_();
		if (changed_)
			changed_();
		return true;
	}
	if (e.kind == Entry::Kind::Visible || e.kind == Entry::Kind::Extras) {
		CatalogError ce;
		if (e.kind == Entry::Kind::Visible) {
			if (!scenes_.set_item_visible(e.scene, e.item, forward ? e.visible_after : e.visible_before))
				return false;
		} else if (!scenes_.set_item_extras(e.scene, e.item, forward ? e.layout_after : e.layout_before, ce)) {
			return false;
		}
		publish();
		if (layout_changed_)
			layout_changed_();
		if (changed_)
			changed_();
		return true;
	}
	if (e.kind == Entry::Kind::Rename) {
		CatalogError ce;
		if (!scenes_.rename(e.scene, obs_data_get_string(forward ? e.layout_after : e.layout_before, "name"), ce))
			return false; // the source is gone, or the name has been taken since
		if (layout_changed_)
			layout_changed_();
		if (changed_)
			changed_();
		return true;
	}
	if (e.kind == Entry::Kind::Audio) {
		if (!audio_ || !audio_(e.scene, forward ? e.layout_after : e.layout_before))
			return false;
		if (changed_)
			changed_();
		return true;
	}
	if (e.kind == Entry::Kind::SceneRemove || e.kind == Entry::Kind::SceneAdd) {
		if (e.kind == Entry::Kind::SceneAdd)
			forward = !forward; // redoing an addition is undoing a removal
		std::vector<std::string> gone;
		CatalogError ce;
		bool any = false;
		if (forward) {
			for (const auto &one : e.scenes) {
				std::vector<std::string> here;
				any = scenes_.remove_scene(one.first, here, ce) || any;
				gone.insert(gone.end(), here.begin(), here.end());
			}
		} else { // the last removed first: a scene shown by another one is back before it
			for (auto it = e.scenes.rbegin(); it != e.scenes.rend(); ++it)
				any = scenes_.restore_scene(it->second) || any;
		}
		if (!any)
			return false;
		if (removed_)
			removed_(gone);
		if (layout_changed_)
			layout_changed_();
		after_scene_change();
		if (changed_)
			changed_();
		return true;
	}
	if (e.kind == Entry::Kind::Blend) {
		const Blend &b = forward ? e.blend_after : e.blend_before;
		CatalogError ce;
		if (!scenes_.set_item_blend(e.scene, e.item, b.mode, b.method, b.scale, ce))
			return false;
		if (layout_changed_)
			layout_changed_();
		if (changed_)
			changed_();
		return true;
	}
	if (!restore(forward ? e.after : e.before))
		return false; // an item was removed since: skip this step
	const bool inside = scenes_.is_group_id(e.scene);
	if (inside ? group_item(e.scene) != nullptr : e.scene == scene_) {
		const std::vector<int64_t> chosen = picked();
		if ((inside ? e.scene : std::string()) != group_ || std::find(chosen.begin(), chosen.end(), e.item) == chosen.end())
			select(e.item, inside ? e.scene : std::string()); // a multi-selection that already has it stays
	}
	publish();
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
	obs_data_set_int(d, "boundsAlignment", s.bounds_alignment);
	obs_data_set_bool(d, "cropToBounds", s.crop_to_bounds);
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
	// Bounding box (OBS "Edit Transform"): the picture is placed inside a box of this size.
	if (!num("boundsType", OBS_BOUNDS_NONE, OBS_BOUNDS_MAX_ONLY, v, has))
		return false;
	if (has) {
		const int type = static_cast<int>(v);
		if (type != OBS_BOUNDS_NONE && s.bounds_type == OBS_BOUNDS_NONE && (s.bounds.x < 1 || s.bounds.y < 1)) {
			// A new box starts as large as the item is now.
			const Box now = item_transform::box(s, sw, sh);
			s.bounds = {std::max(1.0, std::hypot(now.ux.x, now.ux.y)), std::max(1.0, std::hypot(now.uy.x, now.uy.y))};
		}
		s.bounds_type = type;
	}
	if (!num("boundsAlignment", 0, 15, v, has))
		return false;
	if (has)
		s.bounds_alignment = static_cast<uint32_t>(v);
	if (obs_data_has_user_value(p, "cropToBounds"))
		s.crop_to_bounds = obs_data_get_bool(p, "cropToBounds");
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
	if (!num("boundsWidth", 0, 1e6, v, has))
		return false;
	if (has)
		s.bounds.x = static_cast<float>(v);
	if (!num("boundsHeight", 0, 1e6, v, has))
		return false;
	if (has)
		s.bounds.y = static_cast<float>(v);
	if (!num("alignment", 0, 15, v, has))
		return false;
	if (has)
		s.alignment = static_cast<uint32_t>(v);
	return true;
}

bool SceneEditor::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	if (scene_ != scenes_.edit_scene_id())
		after_scene_change();
	if (c == "editor.set") {
		const bool has_mode = obs_data_has_user_value(p, "mode"), has_snap = obs_data_has_user_value(p, "snap");
		struct Flag {
			const char *key;
			bool *value;
		};
		const Flag flags[] = {{"snapScreen", &snap_screen_}, {"snapCenter", &snap_center_}, {"snapSources", &snap_sources_},
				      {"safeAreas", &safe_areas_},   {"spacing", &spacing_}};
		bool has_more = obs_data_has_user_value(p, "snapDistance");
		for (const Flag &f : flags)
			has_more = has_more || obs_data_has_user_value(p, f.key);
		int64_t distance = snap_distance_;
		if (obs_data_has_user_value(p, "snapDistance") && (!protocol::get_int(p, "snapDistance", distance, err) || distance < 1 || distance > 100)) {
			err = {"invalid_params", "invalid_value|snapDistance"};
			return false;
		}
		if (!has_mode && !has_snap && !has_more) {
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
		snap_distance_ = static_cast<int>(distance);
		for (const Flag &f : flags)
			if (obs_data_has_user_value(p, f.key))
				*f.value = obs_data_get_bool(p, f.key);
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
		const bool inside = scene != scene_ && group_item(scene) != nullptr;
		if (scene != scene_ && !inside) {
			err = {"rejected", "not_found|scene"}; // the program scene, or a group it shows
			return false;
		}
		if (id && !item(scene, id)) {
			err = {"not_found", "not_found|item"};
			return false;
		}
		std::vector<int64_t> also;
		OBSDataArrayAutoRelease list = obs_data_get_array(p, "also");
		for (size_t i = 0; i < obs_data_array_count(list) && i < 1000; ++i) {
			OBSDataAutoRelease one = obs_data_array_item(list, i);
			if (const int64_t other = obs_data_get_int(one, "itemId"); item(scene, other))
				also.push_back(other);
		}
		select_set(id, id ? also : std::vector<int64_t>{}, inside && id ? scene : std::string());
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
	const auto placed = capture(scene, id);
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
		changed(scene, id, placed, label);
	}
	result = transform_json(scene, it); // read back from libobs
	return true;
}

double SceneEditor::box_error() const
{
	obs_source_t *src = scenes_.source(scenes_.edit_scene_id());
	obs_scene_t *scene = src ? (obs_scene_from_source(src) ? obs_scene_from_source(src) : obs_group_from_source(src)) : nullptr;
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
	// A small number drawn from seven strokes a digit (no text source in the preview's overlay).
	void number(Vec at, int value, double dpi)
	{
		static const unsigned kDigits[10] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};
		const double w = 5 * dpi, h = 10 * dpi, t = std::max(1.0, std::round(1.5 * dpi));
		for (const char ch : std::to_string(value)) {
			if (ch < '0' || ch > '9')
				continue;
			const unsigned bits = kDigits[ch - '0'];
			const Vec a{at.x, at.y}, b{at.x + w, at.y}, c{at.x + w, at.y + h / 2}, d{at.x + w, at.y + h}, e{at.x, at.y + h},
				f{at.x, at.y + h / 2};
			const std::pair<Vec, Vec> strokes[7] = {{a, b}, {b, c}, {c, d}, {e, d}, {f, e}, {a, f}, {f, c}};
			for (int i = 0; i < 7; ++i)
				if (bits & (1u << i))
					line(strokes[i].first, strokes[i].second, t);
			at.x += w + 3 * dpi;
		}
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
	if (!o.safe_areas && (!o.edit || !o.scene || (!o.selected && !o.hover && o.guides.empty())))
		return;
	OBSSourceAutoRelease src = obs_weak_source_get_source(o.scene);
	obs_scene_t *scene = src ? (obs_scene_from_source(src) ? obs_scene_from_source(src) : obs_group_from_source(src)) : nullptr;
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
	// Inside a group: the items are the group's, placed through the group's own transform.
	OBSSourceAutoRelease group = obs_weak_source_get_source(o.group);
	obs_scene_t *inner = group ? obs_group_from_source(group) : nullptr;
	matrix4 through;
	matrix4_identity(&through);
	if (inner) {
		struct Seek {
			obs_source_t *group;
			matrix4 *m;
			bool found;
		} seek{group, &through, false};
		obs_scene_enum_items(
			scene,
			[](obs_scene_t *, obs_sceneitem_t *it, void *param) {
				auto *k = static_cast<Seek *>(param);
				if (obs_sceneitem_get_source(it) != k->group)
					return true;
				obs_sceneitem_get_draw_transform(it, k->m);
				k->found = true;
				return false;
			},
			&seek);
		if (!seek.found)
			return;
		scene = inner;
	}
	obs_scene_enum_items( // holds the scene lock; items stay valid inside the callback
		scene,
		[](obs_scene_t *, obs_sceneitem_t *it, void *param) {
			auto *c = static_cast<Ctx *>(param);
			const int64_t id = obs_sceneitem_get_id(it);
			if (id == c->o->selected || id == c->o->hover || std::find(c->o->also.begin(), c->o->also.end(), id) != c->o->also.end())
				c->found.push_back({id, item_transform::box(it), obs_sceneitem_locked(it), obs_sceneitem_visible(it)});
			return true;
		},
		&ctx);

	if (inner)
		for (Found &f : ctx.found)
			f.box = transform_box(through, f.box);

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

	if (o.safe_areas) { // OBS frontend/utility/display-helpers.hpp: action 3.5%, graphics 5%, 4:3 16.25%
		const auto frame = [&](double mx, double my) {
			const double l = view.x + view.w * mx, r = view.x + view.w * (1 - mx), t = view.y + view.h * my, b = view.y + view.h * (1 - my);
			pt.line({l, t}, {r, t}, thin);
			pt.line({r, t}, {r, b}, thin);
			pt.line({r, b}, {l, b}, thin);
			pt.line({l, b}, {l, t}, thin);
		};
		frame(0.035, 0.035);
		frame(0.05, 0.05);
		frame(0.1625, 0.05);
		const double cx = view.x + view.w * 0.5, cy = view.y + view.h * 0.5;
		pt.line({static_cast<double>(view.x), cy}, {view.x + view.w * 0.035, cy}, thin);
		pt.line({view.x + view.w * 0.965, cy}, {static_cast<double>(view.x + view.w), cy}, thin);
		pt.line({cx, static_cast<double>(view.y)}, {cx, view.y + view.h * 0.035}, thin);
		pt.flush(kSafe);
	}
	if (!o.edit)
		ctx.found.clear();

	for (const Found &f : ctx.found)
		if (f.id == o.hover && f.id != o.selected && f.visible)
			outline(pt, f.box, thin);
	pt.flush(kHover);

	for (const Found &f : ctx.found) // the further items of a multi-selection: outline only
		if (f.id != o.selected && std::find(o.also.begin(), o.also.end(), f.id) != o.also.end())
			outline(pt, f.box, thick);
	pt.flush(color_assist_ ? kSelectedAssist : kSelected);

	for (const Found &f : ctx.found) {
		if (f.id != o.selected)
			continue;
		overlay_draws_.fetch_add(1);
		outline(pt, f.box, thick);
		const Rgba &col = f.locked ? (color_assist_ ? kLockedAssist : kLocked) : f.visible ? (color_assist_ ? kSelectedAssist : kSelected) : kHidden;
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

	// Spacing helpers: how far the selected item is from each canvas edge, in canvas pixels.
	for (const Found &f : ctx.found) {
		if (!o.spacing || f.id != o.selected || !f.visible || view.scale <= 0)
			continue;
		Vec mn, mx;
		item_transform::extent(f.box, mn, mx);
		const double cw = view.w / view.scale, ch = view.h / view.scale, midx = (mn.x + mx.x) / 2, midy = (mn.y + mx.y) / 2;
		const auto measure = [&](Vec from, Vec to) {
			const double length = std::fabs(to.x - from.x) + std::fabs(to.y - from.y);
			if (length < 1)
				return;
			const Vec a = win(from), b = win(to);
			pt.line(a, b, thin);
			pt.number({(a.x + b.x) / 2 + 3 * dpi, (a.y + b.y) / 2 + 3 * dpi}, static_cast<int>(std::lround(length)), dpi);
		};
		if (mn.x > 0)
			measure({0, midy}, {mn.x, midy});
		if (mx.x < cw)
			measure({mx.x, midy}, {cw, midy});
		if (mn.y > 0)
			measure({midx, 0}, {midx, mn.y});
		if (mx.y < ch)
			measure({midx, mx.y}, {midx, ch});
	}
	pt.flush(color_assist_ ? kGuideAssist : kGuide);

	for (const Guide &g : o.guides) {
		const Vec a = g.vertical ? win({g.pos, 0}) : Vec{static_cast<double>(view.x), view.y + g.pos * view.scale};
		const Vec b = g.vertical ? Vec{view.x + g.pos * view.scale, static_cast<double>(view.y + view.h)}
					 : Vec{static_cast<double>(view.x + view.w), view.y + g.pos * view.scale};
		pt.line(a, b, thin);
	}
	pt.flush(color_assist_ ? kGuideAssist : kGuide);

	gs_matrix_pop();
	gs_projection_pop();
	gs_viewport_pop();
}
