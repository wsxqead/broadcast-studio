#include "vertical_canvas.hpp"

#include "host_log.hpp"

#include <algorithm>

std::string VerticalCanvases::key(const EncoderProfile &p)
{
	return std::to_string(p.width) + "x" + std::to_string(p.height) + (p.canvas_fit ? "|fit" : "|fill|" + std::to_string(p.canvas_position));
}

VerticalCanvases::Canvas::~Canvas()
{
	if (view) {
		obs_view_set_source(view, 0, nullptr);
		obs_view_remove(view);
		obs_view_destroy(view);
	}
	if (scene)
		obs_scene_release(scene);
}

void VerticalCanvases::Canvas::follow(obs_source_t *composed)
{
	// A portrait scene composed for this picture wins (shown whole); else Program.
	OBSSourceAutoRelease program = composed ? obs_source_get_ref(composed) : obs_get_output_source(0);
	if (item && obs_sceneitem_get_source(item) != program.Get()) {
		obs_sceneitem_remove(item);
		item = nullptr;
	}
	if (!program)
		return;
	const float sw = static_cast<float>(obs_source_get_width(program));
	const float sh = static_cast<float>(obs_source_get_height(program));
	if (sw <= 0 || sh <= 0)
		return;
	const float w = static_cast<float>(width), h = static_cast<float>(height);
	const bool whole = fit || composed;
	const float scale = whole ? std::min(w / sw, h / sh) : std::max(w / sw, h / sh);
	vec2 s, pos;
	vec2_set(&s, scale, scale);
	// What does not fit is off the canvas: the position says which part of the width stays.
	vec2_set(&pos, (w - sw * scale) * (whole ? 0.5f : static_cast<float>(position) / 100.0f), (h - sh * scale) * 0.5f);
	const bool added = !item;
	if (added)
		item = obs_scene_add(scene, program);
	if (!item)
		return;
	vec2 old_scale, old_pos;
	obs_sceneitem_get_scale(item, &old_scale);
	obs_sceneitem_get_pos(item, &old_pos);
	if (added || old_scale.x != s.x || old_pos.x != pos.x || old_pos.y != pos.y) {
		obs_sceneitem_set_alignment(item, OBS_ALIGN_LEFT | OBS_ALIGN_TOP);
		obs_sceneitem_set_scale(item, &s);
		obs_sceneitem_set_pos(item, &pos);
	}
}

video_t *VerticalCanvases::video(const EncoderProfile &p)
{
	const std::string name = key(p);
	if (const auto it = canvases_.find(name); it != canvases_.end())
		return it->second->video;
	obs_video_info ovi{};
	if (!obs_get_video_info(&ovi))
		return nullptr;
	auto c = std::make_unique<Canvas>();
	c->width = ovi.base_width = ovi.output_width = p.width;
	c->height = ovi.base_height = ovi.output_height = p.height;
	c->fit = p.canvas_fit;
	c->position = p.canvas_position;
	c->scene = obs_scene_create_private("vertical canvas");
	c->view = obs_view_create();
	if (!c->scene || !c->view)
		return nullptr;
	obs_view_set_source(c->view, 0, obs_scene_get_source(c->scene));
	c->video = obs_view_add2(c->view, &ovi);
	if (!c->video) {
		host_log::error("vertical canvas %s: the video output could not be made", name.c_str());
		return nullptr;
	}
	c->follow(composed ? composed() : nullptr);
	host_log::info("vertical canvas %s added", name.c_str());
	return (canvases_[name] = std::move(c))->video;
}

void VerticalCanvases::bound(const EncoderProfile &p, obs_encoder_t *encoder)
{
	const auto it = canvases_.find(key(p));
	if (it == canvases_.end())
		return;
	auto &list = it->second->encoders;
	std::erase_if(list, [](const OBSWeakEncoderAutoRelease &weak) {
		OBSEncoderAutoRelease held = obs_weak_encoder_get_encoder(weak);
		return !held;
	});
	list.emplace_back(obs_encoder_get_weak_encoder(encoder));
}

void VerticalCanvases::refresh()
{
	for (auto &c : canvases_)
		c.second->follow(composed ? composed() : nullptr);
}

void VerticalCanvases::trim()
{
	std::erase_if(canvases_, [](const auto &entry) {
		for (const auto &weak : entry.second->encoders)
			if (OBSEncoderAutoRelease held = obs_weak_encoder_get_encoder(weak))
				return false;
		host_log::info("vertical canvas %s removed", entry.first.c_str());
		return true;
	});
}

void VerticalCanvases::clear()
{
	canvases_.clear();
}
