#pragma once

#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

// One thread that runs posted tasks strictly in order. Each output owns one,
// so start/stop/release of the same output never run concurrently, and a
// blocking call on one output (obs_output_stop can wait up to librtmp's 30 s
// receive timeout) never delays another output's commands.
class SerialWorker {
public:
	explicit SerialWorker(std::string name);
	~SerialWorker();
	SerialWorker(const SerialWorker &) = delete;
	SerialWorker &operator=(const SerialWorker &) = delete;

	void post(std::function<void()> task);
	size_t pending() const;

	// Runs the remaining tasks, then joins the thread. Blocks while a task
	// is still running, so the caller decides when waiting is acceptable.
	void shutdown();

private:
	void run();

	std::string name_;
	mutable std::mutex mutex_;
	std::condition_variable cv_;
	std::deque<std::function<void()>> tasks_;
	bool stopping_ = false;
	std::thread thread_;
};
