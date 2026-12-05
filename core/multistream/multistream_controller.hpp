#pragma once

#include "output_session.hpp"

#include <map>
#include <memory>
#include <string>
#include <vector>

// Registry of destinations and the operations that span several of them.
// Runs on the main thread. Each destination is an OutputSession with its own
// worker, so one slow or failing destination does not hold up the others.
class MultistreamController {
public:
	MultistreamController(EventQueue &queue, EncoderManager &encoders) : queue_(queue), encoders_(encoders) {}

	bool add(Destination destination);
	// Stops the destination if needed and removes it once its session is released.
	bool remove(const std::string &id);
	// Removes a settled destination at once (no deferred removal). False if it is
	// not settled or its worker still has jobs. Phase 5.1: rebuilding outputs
	// from a preset, where the same id is added again right away.
	bool remove_now(const std::string &id);
	bool start(const std::string &id);
	bool stop(const std::string &id);

	// Requests a start for every enabled destination. A failure of one
	// destination never stops the others; the result is per destination.
	std::map<std::string, bool> start_all();
	void stop_all();

	void handle(const EngineEvent &event);
	void tick(); // watchdog + deferred removals

	bool all_settled() const;
	bool settled(const std::string &id) const;
	SessionState state(const std::string &id) const;
	bool has(const std::string &id) const { return sessions_.count(id) != 0; }
	OutputSession *session(const std::string &id);
	std::vector<std::string> ids() const;
	void log_stats();

	// Joins every worker (blocks while a libobs call is still running).
	void shutdown();

private:
	EventQueue &queue_;
	EncoderManager &encoders_;
	std::map<std::string, std::unique_ptr<OutputSession>> sessions_;
	std::vector<std::string> pending_removal_;
};
