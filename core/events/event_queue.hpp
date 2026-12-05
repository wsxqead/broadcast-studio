#pragma once

#include <atomic>
#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <string>

#include <windows.h>

// An engine event copied out of a libobs callback. It owns its data
// (std::string), so nothing points back into libobs memory after the
// callback returns.
struct EngineEvent {
	std::string output; // host-side output label, e.g. "record", "stream"
	std::string signal; // libobs signal name: start, stop, reconnect, ...
	long long code = 0; // "stop" signal code (OBS_OUTPUT_*), otherwise 0
	DWORD source_thread = 0; // thread the libobs callback ran on (diagnostics)
	uint64_t session = 0;    // multistream: session generation the event belongs to
	double value = 0.0;      // host events: e.g. duration of a blocking call in ms
	std::string detail;      // host events: e.g. last error text
};

// Multi-producer / single-consumer queue. libobs threads push and return
// immediately; the main thread is woken with a thread message and drains it.
// Pushing never waits for the main thread (see docs: no synchronous waits
// from engine threads, Phase 1 deadlock lesson).
class EventQueue {
public:
	static constexpr UINT kWakeMessage = WM_APP + 1;

	explicit EventQueue(DWORD consumer_thread_id) : consumer_thread_id_(consumer_thread_id) {}

	void push(EngineEvent event);
	std::optional<EngineEvent> pop();

	// Wake a window instead of the thread (GUI hosts). The window must
	// ignore kWakeMessage and drain the queue.
	void set_wake_window(HWND hwnd);

	// After close(), new events are dropped (used during shutdown).
	void close();

private:
	std::mutex mutex_;
	std::deque<EngineEvent> events_;
	DWORD consumer_thread_id_;
	bool closed_ = false;
	std::atomic<HWND> wake_window_{nullptr};
};
