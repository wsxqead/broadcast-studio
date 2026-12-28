#pragma once

// Onframe's virtual camera (WP2): the Program picture, written to shared memory that the registered
// DirectShow filter (virtualcam/) serves to other programs. Registration needs administrator rights and is
// left to the user; without it the output can run but no program sees a camera.
// The picture can also be one scene or source instead of Program (as OBS's virtual camera settings); it is
// kept by name, and a name that no longer exists gives a black picture.

#include "protocol.hpp"

#include <obs.hpp>

#include <filesystem>
#include <string>

class VirtualCamera {
public:
	explicit VirtualCamera(std::filesystem::path settings_file);
	~VirtualCamera();

	static bool owns(const std::string &cmd) { return cmd.rfind("virtualcam.", 0) == 0; }
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	void stop();
	// Follows the chosen scene or source (from the program's 100 ms timer, only while one is shown).
	void tick();
	bool following() const { return view_ != nullptr; }

private:
	obs_data_t *state() const;
	bool start(protocol::Error &err);
	OBSSourceAutoRelease chosen() const; // null: Program is chosen, or the name no longer exists

	std::filesystem::path file_;
	std::string type_ = "program", name_;
	OBSOutputAutoRelease output_;
	obs_view_t *view_ = nullptr; // only while a scene or source is being sent
};
