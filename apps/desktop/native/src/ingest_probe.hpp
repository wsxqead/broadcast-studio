#pragma once

// Server choice for the upload measurement (ENV-11): how long each server of a published list takes to accept a
// TCP connection. Nothing is sent and no stream starts. A worker thread does the connecting; tick() on the main
// thread reports once.

#include <atomic>
#include <functional>
#include <string>
#include <thread>
#include <vector>

struct IngestServer {
	std::string name, url;
	int ms = -1; // -1 = no answer
};

class IngestProbe {
public:
	using DoneFn = std::function<void(const std::vector<IngestServer> &)>;

	~IngestProbe() { abort(); }

	bool active() const { return static_cast<bool>(done_); }
	void start(std::vector<IngestServer> servers, DoneFn done);
	void tick();
	void abort(); // no result is reported

private:
	std::thread worker_;
	std::atomic<bool> cancel_{false}, finished_{false};
	std::vector<IngestServer> servers_; // the worker's until finished_
	DoneFn done_;
};
