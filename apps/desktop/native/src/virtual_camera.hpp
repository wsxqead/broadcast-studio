#pragma once

// Onframe's virtual camera (WP2): the Program picture, written to shared memory that the registered
// DirectShow filter (virtualcam/) serves to other programs. Registration needs administrator rights and is
// left to the user; without it the output can run but no program sees a camera.

#include "protocol.hpp"

#include <obs.hpp>

#include <string>

class VirtualCamera {
public:
	VirtualCamera();
	~VirtualCamera();

	static bool owns(const std::string &cmd) { return cmd.rfind("virtualcam.", 0) == 0; }
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	void stop();

private:
	obs_data_t *state() const;

	OBSOutputAutoRelease output_;
};
