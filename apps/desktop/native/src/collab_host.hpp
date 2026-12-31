#pragma once

// The host's side of co-broadcasting (docs/45 §3.2):
//  - the collaboration server's address (file) and host key (Credential Manager; never sent to the page)
//  - requests to that server, made here on a worker thread so the key stays in this program
//  - the picture and sound of chosen sources handed to the page for the call, so the camera and microphone
//    are opened once (by the engine) and guests' own sources are never sent back to them
//  - whether an input from an outside program is really receiving

#include <obs.hpp>

#include <windows.h>

#include <atomic>
#include <deque>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "protocol.hpp"

class WebViewHost;
class EngineController;

class CollabHost {
public:
	struct Reply {
		int64_t id;
		std::string panel;
		OBSData result;
		std::thread::id worker;
	};

	// data_dir: where the local server keeps its own files; bundle_dir: the shipped server and programs.
	CollabHost(HWND hwnd, UINT message, std::filesystem::path config_file, std::filesystem::path data_dir,
		   std::filesystem::path bundle_dir, WebViewHost &web);
	~CollabHost();

	// true: `result` or `err` is the answer. false: it comes later from drain().
	bool handle(const protocol::Request &req, const std::string &panel, EngineController *engine,
		    OBSDataAutoRelease &result, protocol::Error &err);
	// UI thread, on `message`: finished requests and the next piece of the call feed.
	std::vector<Reply> drain();
	void tick_1s();
	void stop(); // before the engine goes away

private:
	struct Audio;
	struct Video;
	struct Watch;

	bool start_feed(const protocol::Request &req, EngineController &engine, OBSDataAutoRelease &result,
			protocol::Error &err);
	void stop_feed();
	void pump();
	bool source_states(const protocol::Request &req, EngineController &engine, OBSDataAutoRelease &result,
			   protocol::Error &err);
	std::string server_url() const;
	OBSDataAutoRelease config() const;
	bool local_mode() const;
	std::string local_key() const;
	bool server_running();
	bool start_server(protocol::Error &err);
	void stop_server();

	HWND hwnd_;
	UINT message_;
	std::filesystem::path config_file_;
	std::filesystem::path data_dir_;
	std::filesystem::path bundle_dir_;
	// The local server and everything it started live in one job: closing it (or this program ending
	// for any reason) ends them all.
	HANDLE job_ = nullptr;
	HANDLE server_ = nullptr;
	WebViewHost &web_;

	std::mutex replies_mutex_;
	std::vector<Reply> replies_;
	std::vector<std::thread> requests_;

	std::unique_ptr<Video> video_;
	std::vector<std::unique_ptr<Audio>> audio_;
	std::thread pump_thread_;
	std::atomic<bool> pumping_{false};
	std::atomic<bool> pump_posted_{false};
	uint8_t *shared_ = nullptr;
	uint32_t video_slot_ = 0;
	uint64_t audio_written_ = 0;

	std::map<std::string, std::unique_ptr<Watch>> watches_;
};
