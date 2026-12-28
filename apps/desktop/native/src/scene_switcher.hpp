#pragma once

// Automatic scene switcher (EXT-04, as OBS's frontend-tools): while it is on, the scene follows the title of
// the foreground window. A rule's text matches a title exactly, or as a regular expression. Scenes are kept
// by name, as in OBS. Off by default; no timer work while off. Main thread.

#include "protocol.hpp"

#include <obs.hpp>

#include <cstdint>
#include <filesystem>
#include <functional>
#include <optional>
#include <regex>
#include <string>
#include <vector>

class SceneSwitcher {
public:
	using CallFn = std::function<bool(const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err)>;

	SceneSwitcher(std::filesystem::path settings_file, CallFn call);

	bool active() const { return enabled_ && !rules_.empty(); }
	void tick(); // from the program's 100 ms timer

	static bool owns(const std::string &cmd) { return cmd.rfind("switcher.", 0) == 0; }
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);

	static int self_test();

private:
	struct Rule {
		std::string window, scene;
		std::optional<std::wregex> pattern; // empty: the text is not a valid expression, exact match only
	};

	// The scene wanted for this title: a rule's, else "otherwise" ("" = stay).
	std::string wanted(const std::wstring &title) const;
	bool parse(obs_data_t *d, std::string &error);
	obs_data_t *json() const;
	bool save() const;
	void select(const std::string &scene_name);

	std::filesystem::path file_;
	CallFn call_;
	bool enabled_ = false;
	int interval_ms_ = 500;
	std::string otherwise_;
	std::vector<Rule> rules_;
	uint64_t last_ = 0;
	std::string applied_; // the scene last asked for: a choice made by hand stays until the window changes
};
