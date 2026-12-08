#include "item_transform.hpp"

#include "host_log.hpp"

#include <graphics/matrix4.h>

#include <algorithm>
#include <cmath>

namespace item_transform {

namespace {

constexpr double kPi = 3.14159265358979323846;

Vec add(Vec a, Vec b)
{
	return {a.x + b.x, a.y + b.y};
}
Vec sub(Vec a, Vec b)
{
	return {a.x - b.x, a.y - b.y};
}
Vec mul(Vec a, double f)
{
	return {a.x * f, a.y * f};
}
double dot(Vec a, Vec b)
{
	return a.x * b.x + a.y * b.y;
}
double len(Vec a)
{
	return std::sqrt(dot(a, a));
}

// libobs add_alignment (integer box size, integer halving).
Vec alignment_offset(uint32_t align, int cx, int cy)
{
	Vec v;
	if (align & OBS_ALIGN_RIGHT)
		v.x = cx;
	else if ((align & OBS_ALIGN_LEFT) == 0)
		v.x = cx / 2;
	if (align & OBS_ALIGN_BOTTOM)
		v.y = cy;
	else if ((align & OBS_ALIGN_TOP) == 0)
		v.y = cy / 2;
	return v;
}

Vec center(const State &s, uint32_t sw, uint32_t sh)
{
	return at(box(s, sw, sh), 0.5, 0.5);
}

bool bounded(const State &s)
{
	return s.bounds_type != OBS_BOUNDS_NONE;
}

// Multiplies the box size (scale, or bounds for bounded items).
State sized(State s, double fx, double fy)
{
	if (bounded(s)) {
		s.bounds.x *= fx;
		s.bounds.y *= fy;
	} else {
		s.scale.x *= fx;
		s.scale.y *= fy;
	}
	return s;
}

} // namespace

bool same(const State &a, const State &b)
{
	return a.pos.x == b.pos.x && a.pos.y == b.pos.y && a.scale.x == b.scale.x && a.scale.y == b.scale.y &&
	       a.rot == b.rot && a.alignment == b.alignment && a.bounds_type == b.bounds_type &&
	       a.bounds_alignment == b.bounds_alignment && a.bounds.x == b.bounds.x && a.bounds.y == b.bounds.y &&
	       a.crop_to_bounds == b.crop_to_bounds && a.crop_left == b.crop_left && a.crop_top == b.crop_top &&
	       a.crop_right == b.crop_right && a.crop_bottom == b.crop_bottom;
}

State read(obs_sceneitem_t *item)
{
	State s;
	obs_transform_info info;
	obs_sceneitem_get_info2(item, &info); // absolute canvas values
	s.pos = {info.pos.x, info.pos.y};
	s.scale = {info.scale.x, info.scale.y};
	s.rot = info.rot;
	s.alignment = info.alignment;
	s.bounds_type = info.bounds_type;
	s.bounds_alignment = info.bounds_alignment;
	s.bounds = {info.bounds.x, info.bounds.y};
	s.crop_to_bounds = info.crop_to_bounds;
	obs_sceneitem_crop c;
	obs_sceneitem_get_crop(item, &c);
	s.crop_left = c.left;
	s.crop_top = c.top;
	s.crop_right = c.right;
	s.crop_bottom = c.bottom;
	return s;
}

void write(obs_sceneitem_t *item, const State &s)
{
	// Crop first: libobs recomputes the transform on the next frame after a
	// crop change, set_info2 does it at once (both end up consistent).
	const obs_sceneitem_crop c = {s.crop_left, s.crop_top, s.crop_right, s.crop_bottom};
	obs_sceneitem_set_crop(item, &c);
	obs_transform_info info;
	obs_sceneitem_get_info2(item, &info);
	info.pos.x = static_cast<float>(s.pos.x);
	info.pos.y = static_cast<float>(s.pos.y);
	info.scale.x = static_cast<float>(s.scale.x);
	info.scale.y = static_cast<float>(s.scale.y);
	info.rot = static_cast<float>(s.rot);
	info.alignment = s.alignment;
	info.bounds_type = static_cast<obs_bounds_type>(s.bounds_type);
	info.bounds_alignment = s.bounds_alignment;
	info.bounds.x = static_cast<float>(s.bounds.x);
	info.bounds.y = static_cast<float>(s.bounds.y);
	info.crop_to_bounds = s.crop_to_bounds;
	obs_sceneitem_set_info2(item, &info);
}

uint32_t content_w(const State &s, uint32_t source_w)
{
	const uint32_t c = static_cast<uint32_t>(std::max(0, s.crop_left) + std::max(0, s.crop_right));
	return c > source_w ? 2 : source_w - c;
}

uint32_t content_h(const State &s, uint32_t source_h)
{
	const uint32_t c = static_cast<uint32_t>(std::max(0, s.crop_top) + std::max(0, s.crop_bottom));
	return c > source_h ? 2 : source_h - c;
}

Box box(const State &s, uint32_t sw, uint32_t sh)
{
	// libobs: box_scale = bounds, or scale * content size; base origin from
	// the alignment of the (int) box size; then rotate, then translate to pos.
	Vec size = bounded(s) ? s.bounds
			      : Vec{s.scale.x * static_cast<float>(content_w(s, sw)), s.scale.y * static_cast<float>(content_h(s, sh))};
	size = {static_cast<float>(size.x), static_cast<float>(size.y)};
	const Vec o = alignment_offset(s.alignment, static_cast<int>(size.x), static_cast<int>(size.y));
	const double r = s.rot * kPi / 180.0, c = std::cos(r), n = std::sin(r);
	const auto rotate = [&](Vec p) { return Vec{p.x * c - p.y * n, p.x * n + p.y * c}; };
	Box b;
	b.origin = add(rotate({-o.x, -o.y}), s.pos);
	b.ux = rotate({size.x, 0});
	b.uy = rotate({0, size.y});
	return b;
}

Box box(obs_sceneitem_t *item)
{
	obs_source_t *src = obs_sceneitem_get_source(item);
	return box(read(item), obs_source_get_width(src), obs_source_get_height(src));
}

Box libobs_box(obs_sceneitem_t *item)
{
	matrix4 m;
	obs_sceneitem_get_box_transform(item, &m);
	// Row vectors: p' = u * x + v * y + t.
	return {{m.t.x, m.t.y}, {m.x.x, m.x.y}, {m.y.x, m.y.y}};
}

Vec at(const Box &b, double u, double v)
{
	return add(b.origin, add(mul(b.ux, u), mul(b.uy, v)));
}

bool to_unit(const Box &b, Vec p, double &u, double &v)
{
	const double det = b.ux.x * b.uy.y - b.ux.y * b.uy.x;
	if (std::fabs(det) < 1e-9)
		return false;
	const Vec d = sub(p, b.origin);
	u = (d.x * b.uy.y - d.y * b.uy.x) / det;
	v = (b.ux.x * d.y - b.ux.y * d.x) / det;
	return true;
}

void extent(const Box &b, Vec &mn, Vec &mx)
{
	const Vec pts[4] = {at(b, 0, 0), at(b, 1, 0), at(b, 0, 1), at(b, 1, 1)};
	mn = mx = pts[0];
	for (const Vec &p : pts) {
		mn = {std::min(mn.x, p.x), std::min(mn.y, p.y)};
		mx = {std::max(mx.x, p.x), std::max(mx.y, p.y)};
	}
}

State keep(const State &s, uint32_t sw, uint32_t sh, double u, double v, Vec target)
{
	State out = s;
	out.pos = add(out.pos, sub(target, at(box(s, sw, sh), u, v)));
	return out;
}

double normalize_degrees(double deg)
{
	if (!std::isfinite(deg))
		return 0;
	double r = std::fmod(deg, 360.0);
	if (r < 0)
		r += 360.0;
	if (r >= 360.0 - 1e-9)
		r = 0;
	return r;
}

State resize(const State &start, uint32_t sw, uint32_t sh, double hu, double hv, Vec pointer, bool keep_aspect)
{
	const Box b = box(start, sw, sh);
	const double au = 1 - hu, av = 1 - hv;
	const Vec anchor = at(b, au, av);
	const double w = len(b.ux), h = len(b.uy);
	if (w < 1e-6 || h < 1e-6)
		return start;
	const Vec d = sub(pointer, anchor);
	double fx = 1, fy = 1;
	if (hu != 0.5)
		fx = dot(d, mul(b.ux, 1 / w)) * (hu > au ? 1 : -1) / w;
	if (hv != 0.5)
		fy = dot(d, mul(b.uy, 1 / h)) * (hv > av ? 1 : -1) / h;
	// No flipping by dragging across the anchor; at least 1 canvas pixel.
	fx = std::max(fx, 1.0 / w);
	fy = std::max(fy, 1.0 / h);
	if (keep_aspect && hu != 0.5 && hv != 0.5)
		fx = fy = std::fabs(fx - 1) > std::fabs(fy - 1) ? fx : fy;
	return keep(sized(start, fx, fy), sw, sh, au, av, anchor);
}

State crop(const State &start, uint32_t sw, uint32_t sh, double hu, double hv, Vec pointer)
{
	// Bounded items fit their content into the bounds: cropping by dragging
	// would also rescale it, so it is not offered (numeric crop still works).
	if (bounded(start) || sw == 0 || sh == 0)
		return start;
	const Box b = box(start, sw, sh);
	const double au = 1 - hu, av = 1 - hv;
	const Vec anchor = at(b, au, av);
	const double w = len(b.ux), h = len(b.uy);
	if (w < 1e-6 || h < 1e-6)
		return start;
	const Vec d = sub(pointer, anchor);
	State s = start;
	// u = 1 is always the right edge of the (cropped) source, flipped or not:
	// the box and the drawing use the same signed scale.
	if (hu != 0.5 && std::fabs(start.scale.x) > 1e-9) {
		const double want = dot(d, mul(b.ux, 1 / w)) * (hu > au ? 1 : -1) / std::fabs(start.scale.x);
		const int other = hu > au ? start.crop_left : start.crop_right;
		const int c = std::clamp(static_cast<int>(sw) - other - static_cast<int>(std::lround(want)), 0,
					 std::max(0, static_cast<int>(sw) - other - 1));
		(hu > au ? s.crop_right : s.crop_left) = c;
	}
	if (hv != 0.5 && std::fabs(start.scale.y) > 1e-9) {
		const double want = dot(d, mul(b.uy, 1 / h)) * (hv > av ? 1 : -1) / std::fabs(start.scale.y);
		const int other = hv > av ? start.crop_top : start.crop_bottom;
		const int c = std::clamp(static_cast<int>(sh) - other - static_cast<int>(std::lround(want)), 0,
					 std::max(0, static_cast<int>(sh) - other - 1));
		(hv > av ? s.crop_bottom : s.crop_top) = c;
	}
	return keep(s, sw, sh, au, av, anchor);
}

State rotate(const State &start, uint32_t sw, uint32_t sh, double degrees)
{
	State s = start;
	s.rot = normalize_degrees(degrees);
	return keep(s, sw, sh, 0.5, 0.5, center(start, sw, sh));
}

bool parse_action(const std::string &n, Action &out)
{
	static const struct {
		const char *name;
		Action action;
	} kActions[] = {{"fit", Action::Fit},
			{"fill", Action::Fill},
			{"stretch", Action::Stretch},
			{"center", Action::Center},
			{"centerH", Action::CenterH},
			{"centerV", Action::CenterV},
			{"flipH", Action::FlipH},
			{"flipV", Action::FlipV},
			{"reset", Action::Reset},
			{"rotateCw", Action::RotateCw},
			{"rotateCcw", Action::RotateCcw}};
	for (const auto &a : kActions)
		if (n == a.name) {
			out = a.action;
			return true;
		}
	return false;
}

State apply(const State &s, uint32_t sw, uint32_t sh, uint32_t canvas_w, uint32_t canvas_h, Action a)
{
	const Vec mid{canvas_w / 2.0, canvas_h / 2.0};
	const Vec c = center(s, sw, sh);
	switch (a) {
	case Action::Fit:
	case Action::Fill:
	case Action::Stretch: {
		const Box b = box(s, sw, sh);
		const double w = len(b.ux), h = len(b.uy);
		if (w < 1e-6 || h < 1e-6)
			return s;
		double cw = canvas_w, ch = canvas_h;
		const double quarter = std::fmod(std::fabs(s.rot), 180.0);
		if (quarter > 45 && quarter < 135) // standing on its side: fit the rotated box
			std::swap(cw, ch);
		double fx = cw / w, fy = ch / h;
		if (a == Action::Fit)
			fx = fy = std::min(fx, fy);
		else if (a == Action::Fill)
			fx = fy = std::max(fx, fy);
		return keep(sized(s, fx, fy), sw, sh, 0.5, 0.5, mid);
	}
	case Action::Center:
		return keep(s, sw, sh, 0.5, 0.5, mid);
	case Action::CenterH:
		return keep(s, sw, sh, 0.5, 0.5, {mid.x, c.y});
	case Action::CenterV:
		return keep(s, sw, sh, 0.5, 0.5, {c.x, mid.y});
	case Action::FlipH: {
		State f = s;
		f.scale.x = -f.scale.x;
		return keep(f, sw, sh, 0.5, 0.5, c);
	}
	case Action::FlipV: {
		State f = s;
		f.scale.y = -f.scale.y;
		return keep(f, sw, sh, 0.5, 0.5, c);
	}
	case Action::Reset:
		return State{}; // position 0,0, scale 1, no rotation, crop or bounds, top-left alignment
	case Action::RotateCw:
		return rotate(s, sw, sh, s.rot + 90);
	case Action::RotateCcw:
		return rotate(s, sw, sh, s.rot - 90);
	}
	return s;
}

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s item_transform: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	const auto near = [](Vec a, Vec b, double eps = 0.01) { return std::fabs(a.x - b.x) < eps && std::fabs(a.y - b.y) < eps; };
	State s;
	s.pos = {100, 50};
	Box b = box(s, 200, 100);
	check(near(at(b, 1, 1), {300, 150}), "box of an unrotated item");
	double u = 0, v = 0;
	check(to_unit(b, {200, 100}, u, v) && std::fabs(u - 0.5) < 1e-9 && std::fabs(v - 0.5) < 1e-9, "inverse mapping");

	// Bottom-right corner drag with aspect kept: top-left stays.
	State r = resize(s, 200, 100, 1, 1, {500, 120}, true);
	check(near(r.pos, {100, 50}) && std::fabs(r.scale.x - 2) < 1e-6 && std::fabs(r.scale.y - 2) < 1e-6,
	      "corner resize keeps aspect and anchor");
	// Left edge drag (free): right edge stays at x = 300.
	r = resize(s, 200, 100, 0, 0.5, {200, 0}, false);
	check(near(at(box(r, 200, 100), 1, 0), {300, 50}) && std::fabs(r.scale.x - 0.5) < 1e-6 && r.scale.y == 1,
	      "edge resize stretches one axis, opposite edge stays");
	// Dragging past the anchor does not flip.
	r = resize(s, 200, 100, 1, 0.5, {0, 0}, false);
	check(r.scale.x > 0, "resize does not flip across the anchor");

	// Rotation keeps the center.
	r = rotate(s, 200, 100, 90);
	check(near(at(box(r, 200, 100), 0.5, 0.5), {200, 100}) && r.rot == 90, "rotation around the center");
	check(normalize_degrees(-90) == 270 && normalize_degrees(720) == 0, "angle normalization");

	// Crop the right edge by 50 source px at scale 2: left edge stays.
	State s2 = s;
	s2.scale = {2, 2};
	r = crop(s2, 200, 100, 1, 0.5, {100 + 300, 0});
	check(r.crop_right == 50 && near(r.pos, s2.pos), "crop right edge");
	r = crop(s2, 200, 100, 0, 0.5, {100 + 100, 0}); // left edge moved right by 100 canvas px = 50 source px
	check(r.crop_left == 50 && near(at(box(r, 200, 100), 1, 0), at(box(s2, 200, 100), 1, 0)), "crop left edge keeps the right edge");
	r = crop(s2, 200, 100, 1, 0.5, {0, 0});
	check(r.crop_right == 199, "crop leaves at least one pixel");

	// Flip keeps the center; fit / fill / center.
	r = apply(s, 200, 100, 1920, 1080, Action::FlipH);
	check(r.scale.x == -1 && near(at(box(r, 200, 100), 0.5, 0.5), {200, 100}), "flip keeps the center");
	r = apply(s, 200, 100, 1920, 1080, Action::Fit);
	check(std::fabs(r.scale.x - 9.6) < 1e-6 && std::fabs(r.scale.y - 9.6) < 1e-6 && near(at(box(r, 200, 100), 0.5, 0.5), {960, 540}), "fit to screen");
	r = apply(s, 200, 100, 1920, 1080, Action::Fill);
	check(std::fabs(r.scale.x - 10.8) < 1e-6 && std::fabs(r.scale.y - 10.8) < 1e-6, "fill screen");
	r = apply(s, 200, 100, 1920, 1080, Action::Stretch);
	check(std::fabs(r.scale.x - 9.6) < 1e-6 && std::fabs(r.scale.y - 10.8) < 1e-6, "stretch to screen");
	r = apply(s, 200, 100, 1920, 1080, Action::CenterH);
	check(near(at(box(r, 200, 100), 0.5, 0.5), {960, 100}), "center horizontally");
	r = apply(r, 200, 100, 1920, 1080, Action::Reset);
	check(same(r, State{}), "reset");

	// Center alignment uses the integer box size like libobs.
	State c = s;
	c.alignment = OBS_ALIGN_CENTER;
	c.pos = {50, 50};
	check(near(at(box(c, 201, 101), 0, 0), {50 - 100, 50 - 50}), "center alignment (integer halving)");
	return failures;
}

} // namespace item_transform
