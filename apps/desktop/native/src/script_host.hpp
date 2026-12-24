#pragma once

// Lua and Python scripts (WP2): OBS's own scripting library (obs-scripting + obslua / obspython), so scripts
// use the same libobs API as in OBS. Main thread; log lines arrive on any thread.
//
// A script is code that runs with the user's rights inside this program, as in OBS. It is added only by the
// user choosing a file, and the list is kept apart from scene collections and profiles (scripts.json), so
// importing or restoring a configuration never adds one.
// Python needs a Python installation the user points to (OBS 33.0.3 loads 3.6 to 3.12, once per run).
// The obs_frontend_* functions are provided only as far as frontend_api.cpp implements them.

#include "protocol.hpp"

#include <obs.hpp>

#include <filesystem>
#include <memory>
#include <string>
#include <vector>

class ScriptHost {
public:
	explicit ScriptHost(std::filesystem::path list_file);
	~ScriptHost();

	// Loads the scripts of the list (the scripting library is only loaded when there is one).
	void start();
	void shutdown(); // before obs_shutdown

	static bool owns(const std::string &cmd) { return cmd.rfind("script.", 0) == 0; }
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);

private:
	struct Script;
	bool load_library();
	Script *find(const std::string &id) const;
	bool load_python();
	std::string python_folder() const; // the chosen folder, else the bundled one
	bool set_python(const std::string &folder, protocol::Error &err);
	bool create(const std::string &path, obs_data_t *settings);
	void save() const;
	obs_data_t *list() const;

	std::filesystem::path file_;
	std::vector<std::unique_ptr<Script>> scripts_;
	bool loaded_ = false;
	std::string python_;         // the chosen Python folder ("" = none)
	std::string python_loaded_;  // the folder Python was loaded from in this run
	unsigned next_ = 1;
};
