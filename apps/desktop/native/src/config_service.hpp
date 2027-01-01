#pragma once

#include <windows.h>

// Presets, profiles and program settings (Phase 5.1, docs/26, D-46).
// Owns the SettingsStore, validates every change, keeps ID references
// consistent, applies the active profile to the engine and refuses changes
// that the live broadcast does not allow. Main thread only.
//
// Errors returned to the UI use protocol code "rejected"/"invalid_params"/
// "not_found" and a message "reason|detail" (reason = stable key the UI
// translates, detail = names or text). Stream keys never appear in results,
// events, logs or exports.

#include "bandwidth_test.hpp"
#include "engine_controller.hpp"
#include "obs_import.hpp"
#include "protocol.hpp"
#include "settings_store.hpp"

#include <filesystem>
#include <functional>
#include <set>
#include <string>

class ConfigService {
public:
	using EmitFn = std::function<void(const char *event, obs_data_t *data)>;
	struct Env {
		std::filesystem::path root;  // settings folder
		std::string assets_dir;
		std::string credential_prefix; // product name (+ " (dev)")
		bool dev_build = true;
		// First run creates the "개발 테스트" template (Local A/B/C) instead of the new-user profile. Only
		// development and automated runs (own settings folder, --dev-template) set this (Phase 14).
		bool dev_template = true;
		std::filesystem::path obs_dir; // test only: OBS configuration folder to scan instead of %APPDATA%\obs-studio
	};

	ConfigService(Env env, EmitFn emit) : env_(std::move(env)), store_(env_.root), emit_(std::move(emit)) {}

	void load();                                               // settings files + first-run template
	bool active_spec(ContentSpec &out, std::string &error);    // for engine start
	void attach(EngineController *engine); // also hands over the recording folder setting

	static bool is_config_command(const std::string &cmd);
	// Program settings the window itself needs.
	bool app_flag(const char *key) const;
	std::string app_text(const char *key) const;
	void clear_app_flag(const char *key);
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	// After scene.select / source.setVisible / audio.* succeeded: remember to
	// save that state into the active scene collection (on the next tick).
	void after_engine_command(const std::string &cmd);
	void content_changed() { content_dirty_ = true; } // edits without a command (preview editor mouse/keys)
	void tick_1s();
	void flush(); // before the engine is released
	// Scene edits are refused when the loaded collection's file is read-only (newer version).
	bool collection_writable(protocol::Error &err) const;
	std::string language() const; // UI language ("ko"/"en"), for the libobs locale

	bool export_profile(const std::string &profile_id, const std::filesystem::path &file, std::string &error);
	// SCN-08: one scene collection by itself. import_file() takes either kind of file and says which it was.
	bool export_collection(const std::string &collection_id, const std::filesystem::path &file, std::string &error);
	bool import_file(const std::filesystem::path &file, std::string &new_id, bool &collection, std::string &error);
	std::string profile_name(const std::string &id) const;
	std::string collection_name(const std::string &id) const;
	bool handle_custom(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err); // REC-11
	// Phase 6.2: OBS settings import (obs.scan / obs.preview / obs.import). Read-only on the OBS side, new items only on ours.
	bool handle_obs(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	bool preflight(OBSDataAutoRelease &result, protocol::Error &err); // Phase 13
	// ENV-11: where a channel sends, for the upload measurement. Only Twitch and a server of the user's own.
	bool bandwidth_target(const std::string &stream_preset_id, BandwidthTarget &out, protocol::Error &err) const;
	// Twitch's RTMP servers from the service list OBS ships (no network).
	std::vector<std::pair<std::string, std::string>> twitch_servers() const;

	// Phase 5.5: browser docks of the active workspace (DockHost owns them at
	// run time; this is their file) and the keyboard shortcuts (app settings).
	obs_data_array_t *workspace_docks() const; // caller releases
	void save_workspace_docks(obs_data_array_t *docks);
	obs_data_array_t *hotkeys() const; // caller releases (validated by the caller)
	bool set_hotkeys(obs_data_array_t *list, std::string &error);
	int add_hotkeys(obs_import::Result &imported); // how many joined the list
	// WP1: main window placement (app settings, this PC only). get returns false when nothing was saved.
	bool window_placement(RECT &normal, bool &maximized) const;
	void set_window_placement(const RECT &normal, bool maximized);
	bool preview_window(RECT &normal) const; // where the detached preview window was
	void set_preview_window(const RECT &normal);

private:
	obs_data_t *snapshot() const; // caller releases
	void changed();               // emits config.changed
	std::string active_profile_id() const;
	bool build_spec(obs_data_t *profile, ContentSpec &out, std::string &error) const;
	Destination stream_destination(obs_data_t *preset, bool enabled, std::string &blocked) const;
	Destination recording_destination(obs_data_t *preset) const;
	AudioSpec audio_spec(const std::string &audio_preset_id) const;

public:
	// Audio engine format of the program settings, read before the engine starts.
	void startup_audio(EngineConfig &cfg) const;

private:
	void save_audio_state(); // global channel state -> the active audio preset (only when changed)
	std::vector<std::string> profiles_using(const std::string &kind, const std::string &id) const;
	bool in_active_profile(const std::string &stream_preset_id, bool *enabled = nullptr) const;
	bool save(const std::string &kind, const std::string &id, obs_data_t *doc, protocol::Error &err);
	bool sanitize(const std::string &kind, obs_data_t *in, obs_data_t *base, obs_data_t *out, protocol::Error &err) const;
	std::string unique_name(const std::string &kind, const std::string &wanted, const std::string &except_id = "") const;
	obs_data_t *new_document(const std::string &kind) const; // defaults; caller releases
	void create_dev_template();
	void create_user_template(bool first_run); // Phase 14: one-scene profile for a new user
	void create_user_template(); // Phase 14: empty profile for a new user
	void save_content_state();
	bool apply_active_change(const std::string &kind, const std::string &id, obs_data_t *before, protocol::Error &err);

	Env env_;
	SettingsStore store_;
	EmitFn emit_;
	EngineController *engine_ = nullptr;
	bool content_dirty_ = false;
	bool audio_dirty_ = false;
	std::set<std::string> has_secret_; // stream preset ids with a stored key (presence only)
	std::set<std::string> has_password_;
};
