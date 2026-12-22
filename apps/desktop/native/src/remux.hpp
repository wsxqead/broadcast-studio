#pragma once

// Remux a finished recording into MP4 (no re-encoding, libobs media_remux),
// on one worker thread. The source file is never changed or removed; the
// target is written under a temporary name and never replaces a file.

#include "event_queue.hpp"

#include <atomic>
#include <deque>
#include <mutex>
#include <string>
#include <thread>

class Remuxer {
public:
	explicit Remuxer(EventQueue &queue) : queue_(queue) {}
	~Remuxer() { cancel(); }
	Remuxer(const Remuxer &) = delete;
	Remuxer &operator=(const Remuxer &) = delete;

	// Queues one file (UTF-8 path). Each job ends with an EngineEvent
	// {output "REMUX", signal "remux.done", code 1 = ok, detail = "source\ntarget"}.
	void add(const std::string &source);
	bool busy() const { return pending_ > 0; }
	bool has(const std::string &source);
	void finished() { --pending_; } // called for every remux.done event
	void cancel();                  // drops waiting jobs, aborts the running one

private:
	void run();

	EventQueue &queue_;
	std::mutex mutex_;
	std::deque<std::string> jobs_;
	std::string current_;
	std::thread thread_;
	bool running_ = false;
	std::atomic<bool> cancel_{false};
	std::atomic<int> pending_{0};
};
