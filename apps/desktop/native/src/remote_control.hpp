#pragma once

// External control over WebSocket (WP2): the obs-websocket v5 protocol (JSON), a documented subset, so existing
// controllers can be pointed at this program. OBS's own obs-websocket plugin is not used: it listens on every
// interface and needs the OBS frontend.
//
//  - Off unless the user turns it on. A password is always required.
//  - Listens on 127.0.0.1; other computers only when the user chooses so (the connection is not encrypted).
//  - No request returns a stream key, a server address or a file path. Writing the stream address and key is
//    off unless the user allows it separately, and is refused while streaming.
//  - One thread does the network; requests are carried out on the main thread through the same commands the
//    program's own UI uses, one at a time.

#include "protocol.hpp"

#include <obs.hpp>

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

class RemoteControl {
public:
	// Carries out one of the program's own commands on the main thread.
	using CallFn = std::function<bool(const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err)>;
	// Asks the main thread to call process() soon (called from the network thread too).
	using WakeFn = std::function<void()>;

	RemoteControl(std::filesystem::path settings_file, CallFn call, WakeFn wake);
	~RemoteControl();

	void start(); // listens when the user turned it on
	void stop();

	static bool owns(const std::string &cmd) { return cmd.rfind("websocket.", 0) == 0; }
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);

	void on_app_event(const char *event); // main thread: something changed
	void process();                       // main thread: requests and events

private:
	struct Client;
	struct Incoming {
		uint64_t client;
		std::string json;
		bool batch = false;
	};
	struct Snapshot {
		bool valid = false;
		std::string scene, preview, scenes;
		bool studio = false, streaming = false, recording = false, paused = false, replay = false, camera = false;
		std::string transition;
		int64_t transition_ms = 0;
		std::map<std::string, std::pair<bool, double>> inputs; // name -> muted, dB
		std::map<int64_t, bool> items;                         // item of the current scene -> visible
	};

	bool listen_now(std::string &error);
	void run();
	bool read_client(Client &c);
	bool on_message(Client &c, const std::string &json);
	void send_json(Client &c, obs_data_t *message);
	void queue_to(uint64_t client, const std::string &json);
	void publish(const char *type, unsigned intent, obs_data_t *data);
	void answer(uint64_t client, const std::string &json);
	void answer_batch(uint64_t client, const std::string &json);
	obs_data_t *run_request(obs_data_t *request, bool &ok);
	bool request(const std::string &type, obs_data_t *in, OBSDataAutoRelease &out, int &code, std::string &comment);
	Snapshot snapshot();
	void load();
	bool save() const;
	bool set_service(obs_data_t *in, int &code, std::string &comment);
	obs_data_t *status() const;

	std::filesystem::path file_;
	CallFn call_;
	WakeFn wake_;
	bool enabled_ = false, external_ = false, allow_service_ = false;
	std::vector<uint64_t> pictures_; // main thread: times (ms) of recent screenshots
	int port_ = 4456; // OBS itself uses 4455; each instance has its own settings
	std::string password_, error_;

	std::thread thread_;
	std::atomic<bool> running_{false};
	uintptr_t listener_ = ~static_cast<uintptr_t>(0);

	mutable std::mutex mutex_; // clients_' queues and state, inbox_
	std::vector<std::unique_ptr<Client>> clients_;
	std::vector<Incoming> inbox_;
	uint64_t next_client_ = 1;
	std::vector<std::pair<uint32_t, uint64_t>> failures_; // (address, when) // times (ms) of recent wrong passwords

	std::vector<uint64_t> custom_events_; // main thread: times (ms) of recent custom events
	std::atomic<bool> dirty_{false};
	std::atomic<bool> replay_saved_{false};
	Snapshot last_;
};
