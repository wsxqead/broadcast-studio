#pragma once

// Scene item placement geometry (Phase 5.3, docs/28).
//
// A scene item is "a source placed in one scene": its position, size,
// rotation and crop belong to the item, so a source shown in two scenes has
// two independent placements. This module is the math of that placement:
//  - State: what the editor changes (read from / written to libobs with the
//    scene item transform API, obs_sceneitem_get_info2/set_info2 + crop),
//  - Box: the item's rectangle in canvas coordinates, computed with the same
//    formula as libobs' box transform (OBS 33.0.3 obs-scene.c
//    update_item_transform), so the editor overlay and hit testing match
//    what is drawn,
//  - operations (resize from a handle, crop, rotate, fit/fill/center/flip/
//    reset) as pure functions State -> State.
// Web analogy: State is the CSS of a positioned element (left/top/transform),
// Box is its getBoundingClientRect() including rotation.
//
// No libobs runtime is needed for the math (self_test runs without obs_startup).

#include <obs.h>

#include <cstdint>
#include <string>

namespace item_transform {

struct Vec {
	double x = 0, y = 0;
};

struct State {
	Vec pos;            // canvas coordinates of the alignment point
	Vec scale{1, 1};    // negative = flipped
	double rot = 0;     // degrees, clockwise
	uint32_t alignment = OBS_ALIGN_LEFT | OBS_ALIGN_TOP;
	int bounds_type = OBS_BOUNDS_NONE;
	uint32_t bounds_alignment = 0;
	Vec bounds;         // box size when bounds_type != NONE
	bool crop_to_bounds = false;
	int crop_left = 0, crop_top = 0, crop_right = 0, crop_bottom = 0; // source pixels
};
bool same(const State &a, const State &b);

State read(obs_sceneitem_t *item);
void write(obs_sceneitem_t *item, const State &s);

// The item rectangle: point(u, v) = origin + u * ux + v * uy, u and v in [0, 1].
struct Box {
	Vec origin, ux, uy;
};
Box box(const State &s, uint32_t source_w, uint32_t source_h);
Box box(obs_sceneitem_t *item); // current state and source size
Box libobs_box(obs_sceneitem_t *item); // obs_sceneitem_get_box_transform (for checks)
Vec at(const Box &b, double u, double v);
bool to_unit(const Box &b, Vec p, double &u, double &v); // false when the box is degenerate
void extent(const Box &b, Vec &min, Vec &max);        // axis-aligned bounds of the 4 corners
// Content size after crop in source pixels (libobs calc_cx/calc_cy).
uint32_t content_w(const State &s, uint32_t source_w);
uint32_t content_h(const State &s, uint32_t source_h);

// Drags. (hu, hv): the handle in box units (0, 0.5 or 1); the opposite point
// stays where it is. `pointer` is in canvas coordinates.
State resize(const State &start, uint32_t sw, uint32_t sh, double hu, double hv, Vec pointer, bool keep_aspect);
State crop(const State &start, uint32_t sw, uint32_t sh, double hu, double hv, Vec pointer);
State rotate(const State &start, uint32_t sw, uint32_t sh, double degrees); // around the box center
// `s` moved so that its point (u, v) is at `target`.
State keep(const State &s, uint32_t sw, uint32_t sh, double u, double v, Vec target);
double normalize_degrees(double deg); // [0, 360)

enum class Action { Fit, Fill, Stretch, Center, CenterH, CenterV, FlipH, FlipV, Reset, RotateCw, RotateCcw };
bool parse_action(const std::string &name, Action &out);
State apply(const State &s, uint32_t sw, uint32_t sh, uint32_t canvas_w, uint32_t canvas_h, Action a);

int self_test(); // math only; returns the number of failures (logged)

} // namespace item_transform
