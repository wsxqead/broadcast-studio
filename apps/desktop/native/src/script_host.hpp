#pragma once

// Lua scripts (WP2): OBS's own scripting library (obs-scripting + obslua), so scripts use the same obspython-
// style libobs API as in OBS. Main thread; log lines arrive on any thread.
//
// A script is code that runs with the user's rights inside this program, as in OBS. It is added only by the
// user choosing a file, and the list is kept apart from scene collections and profiles (scripts.json), so
// importing or restoring a configuration never adds one.
// Not provided: Python (needs a Python installation) and the obs_frontend_* functions (no OBS frontend here:
// they return nothing).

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
	bool create(const std::string &path, obs_data_t *settings);
	void save() const;
	obs_data_t *list() const;

	std::filesystem::path file_;
	std::vector<std::unique_ptr<Script>> scripts_;
	bool loaded_ = false;
	unsigned next_ = 1;
};
