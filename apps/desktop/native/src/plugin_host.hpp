#pragma once

// Third-party OBS plugins (WP2). Nothing is loaded unless the user added that very file:
//  - the list (plugins.json) is per settings folder and never comes with an imported configuration;
//  - the file's SHA-256 is recorded when added; a changed file is not loaded until it is added again
//    (other DLLs the plugin brings are not covered);
//  - only the native plugin interface is supported. Plugins that need OBS's Qt windows are refused; those
//    using the frontend functions get only what frontend_api.cpp provides;
//  - loading happens at start. A file whose loading ended the program is turned off the next time.
// A loaded plugin runs inside this program with the user's rights: it is not isolated, and a fault in it can
// still end the program later.

#include "protocol.hpp"

#include <obs.hpp>

#include <filesystem>
#include <string>
#include <vector>

class PluginHost {
public:
	explicit PluginHost(std::filesystem::path list_file);

	void load_all(); // inside the engine start, after OBS's own modules

	static bool owns(const std::string &cmd) { return cmd.rfind("plugin.", 0) == 0; }
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);

private:
	struct Entry {
		std::string id, path, sha256;
		std::string status;     // "" = added, takes effect at the next start
		std::string types;      // what it registered, for the list
		bool loading = false;   // on disk while being loaded
		bool frontend = false;  // uses obs_frontend_* functions
		bool disabled = false;  // kept in the list but not loaded
	};

	void load(Entry &e);
	void read();
	bool save() const;
	obs_data_t *list() const;

	std::filesystem::path file_;
	std::vector<Entry> entries_;
	bool changed_ = false; // add / remove since the start
	unsigned next_ = 1;
};
