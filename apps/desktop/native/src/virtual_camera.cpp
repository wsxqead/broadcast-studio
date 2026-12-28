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

void push_name(obs_data_array_t *array, obs_source_t *source)
{
	OBSDataAutoRelease e = obs_data_create();
	obs_data_set_string(e, "name", obs_source_get_name(source));
	obs_data_array_push_back(array, e);
}

} // namespace

VirtualCamera::VirtualCamera(std::filesystem::path settings_file) : file_(std::move(settings_file))
{
	const auto path = file_.u8string();
	OBSDataAutoRelease saved = obs_data_create_from_json_file(reinterpret_cast<const char *>(path.c_str()));
	if (saved) {
		const std::string type = obs_data_get_string(saved, "type");
		if (type == "scene" || type == "source") {
			type_ = type;
			name_ = obs_data_get_string(saved, "name");
		}
	}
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
	if (output_ && obs_output_active(output_)) {
		obs_output_stop(output_);
		// The output ends with the next video frame. An output still active when libobs shuts down hangs it.
		for (int i = 0; obs_output_active(output_) && i < 100; ++i)
			Sleep(10);
	}
	if (view_) {
		obs_view_remove(view_);
		obs_view_set_source(view_, 0, nullptr);
		obs_view_destroy(view_);
		view_ = nullptr;
	}
}

OBSSourceAutoRelease VirtualCamera::chosen() const
{
	OBSSourceAutoRelease source = type_ == "program" ? nullptr : obs_get_source_by_name(name_.c_str());
	if (source && (obs_source_removed(source) || obs_source_is_scene(source) != (type_ == "scene") ||
		       !(obs_source_get_output_flags(source) & OBS_SOURCE_VIDEO)))
		source = nullptr;
	return source;
}

void VirtualCamera::tick()
{
	if (!view_)
		return;
	OBSSourceAutoRelease wanted = chosen(), shown = obs_view_get_source(view_, 0);
	if (wanted.Get() != shown.Get())
		obs_view_set_source(view_, 0, wanted);
}

bool VirtualCamera::start(protocol::Error &err)
{
	if (!output_)
		output_ = obs_output_create("onframe_virtualcam", "virtual camera", nullptr, nullptr);
	if (!output_) {
		err = {"internal", "vcam_failed|"};
		return false;
	}
	if (obs_output_active(output_))
		return true;
	stop(); // a view left by an output that ended by itself
	video_t *video = obs_get_video();
	if (type_ != "program") {
		OBSSourceAutoRelease source = chosen();
		if (!source) {
			err = {"rejected", "vcam_missing|" + name_};
			return false;
		}
		view_ = obs_view_create();
		obs_view_set_source(view_, 0, source);
		video = obs_view_add(view_);
		if (!video) {
			stop();
			err = {"internal", "vcam_failed|"};
			return false;
		}
	}
	obs_output_set_media(output_, video, obs_get_audio());
	// The only common cause: the shared memory is held by another copy of this program.
	if (!obs_output_start(output_)) {
		stop();
		err = {"rejected", "vcam_in_use|"};
		return false;
	}
	host_log::info("virtual camera started (%s)", type_.c_str());
	return true;
}

obs_data_t *VirtualCamera::state() const
{
	obs_data_t *out = obs_data_create();
	obs_data_set_bool(out, "active", output_ && obs_output_active(output_));
	obs_data_set_bool(out, "registered", registered());
	obs_data_set_string(out, "type", type_.c_str());
	obs_data_set_string(out, "name", name_.c_str());
	// What can be chosen: every scene, and every source that has a picture.
	struct Lists {
		obs_data_array_t *scenes, *sources;
	};
	OBSDataArrayAutoRelease scenes = obs_data_array_create(), sources = obs_data_array_create();
	Lists lists{scenes, sources};
	obs_enum_scenes(
		[](void *param, obs_source_t *source) {
			if (obs_source_is_scene(source) && !obs_source_removed(source))
				push_name(static_cast<Lists *>(param)->scenes, source);
			return true;
		},
		&lists);
	obs_enum_sources(
		[](void *param, obs_source_t *source) {
			if ((obs_source_get_output_flags(source) & OBS_SOURCE_VIDEO) && !obs_source_removed(source))
				push_name(static_cast<Lists *>(param)->sources, source);
			return true;
		},
		&lists);
	obs_data_set_array(out, "scenes", scenes);
	obs_data_set_array(out, "sources", sources);
	return out;
}

bool VirtualCamera::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd == "virtualcam.start") {
		if (!start(err))
			return false;
	} else if (req.cmd == "virtualcam.stop") {
		stop();
	} else if (req.cmd == "virtualcam.set") {
		const std::string type = obs_data_get_string(req.params, "type");
		const std::string name = obs_data_get_string(req.params, "name");
		if ((type != "program" && type != "scene" && type != "source") ||
		    (type != "program" && (name.empty() || name.size() > 256))) {
			err = {"bad_request", "type and name"};
			return false;
		}
		const std::string old_type = type_, old_name = name_;
		type_ = type;
		name_ = type == "program" ? std::string() : name;
		if (type_ != "program" && !chosen()) {
			err = {"rejected", "vcam_missing|" + name_};
			type_ = old_type;
			name_ = old_name;
			return false;
		}
		const bool active = output_ && obs_output_active(output_);
		// Between Program and another picture the output's video changes: it restarts.
		if (active && (old_type == "program") != (type_ == "program")) {
			stop();
			if (!start(err))
				return false;
		} else {
			tick();
		}
		OBSDataAutoRelease saved = obs_data_create();
		obs_data_set_string(saved, "type", type_.c_str());
		obs_data_set_string(saved, "name", name_.c_str());
		const auto path = file_.u8string();
		if (!obs_data_save_json_safe(saved, reinterpret_cast<const char *>(path.c_str()), "tmp", "bak")) {
			err = {"internal", "save_failed|"};
			return false;
		}
	} else if (req.cmd != "virtualcam.get") {
		err = {"unknown_command", "not handled by the virtual camera: " + req.cmd};
		return false;
	}
	result = state();
	return true;
}
