#include "virtual_camera.hpp"

#include "host_log.hpp"

#include <windows.h>

extern "C" struct obs_output_info virtualcam_info; // virtualcam/: OBS's output, our names

namespace {

constexpr const wchar_t *kServerKey = L"CLSID\\{" BS_VCAM_GUID_W L"}\\InprocServer32";

bool registered()
{
	wchar_t path[MAX_PATH];
	DWORD size = sizeof(path);
	return RegGetValueW(HKEY_CLASSES_ROOT, kServerKey, nullptr, RRF_RT_REG_SZ, nullptr, path, &size) == ERROR_SUCCESS &&
	       GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES;
}

} // namespace

VirtualCamera::VirtualCamera()
{
	static bool once = false;
	if (!once) {
		once = true;
		virtualcam_info.id = "onframe_virtualcam";
		obs_register_output_s(&virtualcam_info, sizeof(virtualcam_info));
	}
}

VirtualCamera::~VirtualCamera()
{
	stop();
}

void VirtualCamera::stop()
{
	if (!output_ || !obs_output_active(output_))
		return;
	obs_output_stop(output_);
	// The output ends with the next video frame. An output still active when libobs shuts down hangs it.
	for (int i = 0; obs_output_active(output_) && i < 100; ++i)
		Sleep(10);
}

obs_data_t *VirtualCamera::state() const
{
	obs_data_t *out = obs_data_create();
	obs_data_set_bool(out, "active", output_ && obs_output_active(output_));
	obs_data_set_bool(out, "registered", registered());
	return out;
}

bool VirtualCamera::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd == "virtualcam.start") {
		if (!output_)
			output_ = obs_output_create("onframe_virtualcam", "virtual camera", nullptr, nullptr);
		if (!output_) {
			err = {"internal", "vcam_failed|"};
			return false;
		}
		if (!obs_output_active(output_)) {
			obs_output_set_media(output_, obs_get_video(), obs_get_audio());
			// The only common cause: the shared memory is held by another copy of this program.
			if (!obs_output_start(output_)) {
				err = {"rejected", "vcam_in_use|"};
				return false;
			}
			host_log::info("virtual camera started");
		}
	} else if (req.cmd == "virtualcam.stop") {
		stop();
	} else if (req.cmd != "virtualcam.get") {
		err = {"unknown_command", "not handled by the virtual camera: " + req.cmd};
		return false;
	}
	result = state();
	return true;
}
