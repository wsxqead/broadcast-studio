#pragma once

// OBS frontend API compatibility (WP2): the obs_frontend_* functions that scripts, browser sources
// (window.obsstudio) and plugins call, carried out by this program's own commands.
//
// Also provided: profile and scene collection names and switching, the running output objects, and the items
// plugins add to the tools menu.
// Provided: scenes and the current/preview scene, the current transition and its duration, studio mode,
// streaming/recording/replay buffer control and state, events, locale strings, the main window handle.
// Not provided (they return nothing or do nothing): Qt windows and docks, creating or deleting profiles and
// scene collections, the service object (it holds the stream key), projectors, save/preload hooks, undo
// actions, canvases.
//
// Calls from other threads (script timers run on the graphics thread) never wait for the main thread: questions
// are answered from the last known state and actions are carried out later.

#include "protocol.hpp"

#include <obs.hpp>

#include <functional>
#include <memory>
#include <string>
#include <vector>

class FrontendApi {
public:
	struct Host {
		std::function<bool(const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err)> call;
		std::function<obs_source_t *(const std::string &id)> source_ref; // scene by id, with a reference
		std::function<obs_source_t *()> transition_ref;
		std::function<int()> transition_ms;
		std::function<void()> wake; // ask the main thread to call process()
		void *window = nullptr;     // HWND
	};

	explicit FrontendApi(Host host); // registers the functions; before modules are loaded
	~FrontendApi();                  // after obs_shutdown (modules and scripts may call until then)

	void loaded();                        // the content is there: tell listeners
	void closing();                       // before the content goes
	void on_app_event(const char *event); // main thread
	void process();                       // main thread
	std::vector<std::string> tool_names() const; // the tools menu items modules added
	bool run_tool(size_t index);                 // main thread

private:
	class Callbacks;
	Callbacks *callbacks_ = nullptr; // owned by obs-frontend-api
};
