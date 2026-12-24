#pragma once

#include "encoder_manager.hpp"

#include <functional>
#include <obs.hpp>

#include <map>
#include <memory>
#include <string>
#include <vector>

// Extra pictures for destinations that send another shape than the main canvas (portrait next to landscape).
// Each one is a libobs view with its own size and video output. It shows what Program shows, transitions
// included, placed to fill (cropped, at a chosen horizontal position) or to fit (bars). All calls: main thread.
class VerticalCanvases {
public:
	~VerticalCanvases() { clear(); }

	// The scene composed for this picture, or null to show Program. Set before the first video().
	std::function<obs_source_t *()> composed;

	// The video output for this profile's picture, made on first use. Null when it cannot be made.
	video_t *video(const EncoderProfile &profile);
	// An encoder was bound to the canvas of this profile.
	void bound(const EncoderProfile &profile, obs_encoder_t *encoder);
	// Follows a change of the Program source (another scene collection or transition type).
	void refresh();
	// Removes the canvases no encoder uses any more.
	void trim();
	void clear();

private:
	struct Canvas {
		uint32_t width = 0, height = 0;
		bool fit = false;
		int position = 50;
		obs_view_t *view = nullptr;
		video_t *video = nullptr;
		obs_scene_t *scene = nullptr;
		obs_sceneitem_t *item = nullptr;
		std::vector<OBSWeakEncoderAutoRelease> encoders;
		~Canvas();
		void follow(obs_source_t *composed);
	};
	static std::string key(const EncoderProfile &profile);
	std::map<std::string, std::unique_ptr<Canvas>> canvases_;
};
