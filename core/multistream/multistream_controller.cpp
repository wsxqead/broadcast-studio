#include "multistream_controller.hpp"

#include "host_log.hpp"

#include <algorithm>
#include <chrono>

bool MultistreamController::add(Destination destination)
{
	const std::string id = destination.id;
	if (sessions_.count(id)) {
		host_log::info("add %s rejected: already registered", id.c_str());
		return false;
	}
	sessions_[id] = std::make_unique<OutputSession>(std::move(destination), queue_, encoders_);
	host_log::info("destination added: %s", id.c_str());
	return true;
}

bool MultistreamController::remove(const std::string &id)
{
	auto it = sessions_.find(id);
	if (it == sessions_.end())
		return false;
	if (std::find(pending_removal_.begin(), pending_removal_.end(), id) == pending_removal_.end())
		pending_removal_.push_back(id);
	it->second->stop(); // no-op when already idle
	host_log::info("destination %s scheduled for removal", id.c_str());
	return true;
}

bool MultistreamController::start(const std::string &id)
{
	auto it = sessions_.find(id);
	if (it == sessions_.end() ||
	    std::find(pending_removal_.begin(), pending_removal_.end(), id) != pending_removal_.end())
		return false;
	return it->second->start();
}

bool MultistreamController::stop(const std::string &id)
{
	auto it = sessions_.find(id);
	return it != sessions_.end() && it->second->stop();
}

std::map<std::string, bool> MultistreamController::start_all()
{
	std::map<std::string, bool> result;
	for (auto &[id, s] : sessions_) {
		if (s->destination().enabled)
			result[id] = s->start();
	}
	std::string summary;
	for (const auto &[id, ok] : result)
		summary += id + "=" + (ok ? "requested " : "rejected ");
	host_log::info("start_all: %s", summary.c_str());
	return result;
}

void MultistreamController::stop_all()
{
	for (auto &[id, s] : sessions_)
		s->stop();
	host_log::info("stop_all requested");
}

void MultistreamController::handle(const EngineEvent &event)
{
	auto it = sessions_.find(event.output);
	if (it != sessions_.end())
		it->second->handle(event);
}

void MultistreamController::tick()
{
	const auto now = Clock::now();
	for (auto &[id, s] : sessions_)
		s->watchdog(now);

	for (auto it = pending_removal_.begin(); it != pending_removal_.end();) {
		auto s = sessions_.find(*it);
		if (s == sessions_.end()) {
			it = pending_removal_.erase(it);
		} else if (s->second->settled() && s->second->worker_pending() == 0) {
			// The worker is idle, so joining it does not block.
			s->second->shutdown_worker();
			sessions_.erase(s);
			host_log::info("destination removed: %s", it->c_str());
			it = pending_removal_.erase(it);
		} else {
			++it;
		}
	}
}

bool MultistreamController::all_settled() const
{
	for (const auto &[id, s] : sessions_) {
		if (!s->settled())
			return false;
	}
	return true;
}

bool MultistreamController::settled(const std::string &id) const
{
	auto it = sessions_.find(id);
	return it == sessions_.end() || it->second->settled();
}

SessionState MultistreamController::state(const std::string &id) const
{
	auto it = sessions_.find(id);
	return it == sessions_.end() ? SessionState::Idle : it->second->state();
}

OutputSession *MultistreamController::session(const std::string &id)
{
	auto it = sessions_.find(id);
	return it == sessions_.end() ? nullptr : it->second.get();
}

std::vector<std::string> MultistreamController::ids() const
{
	std::vector<std::string> out;
	for (const auto &[id, s] : sessions_)
		out.push_back(id);
	return out;
}

void MultistreamController::log_stats()
{
	for (auto &[id, s] : sessions_)
		host_log::info("STATS %s", s->stats_json().c_str());
}

void MultistreamController::shutdown()
{
	for (auto &[id, s] : sessions_) {
		const auto t0 = Clock::now();
		s->shutdown_worker();
		const double ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
		host_log::info("worker %s joined in %.0f ms", id.c_str(), ms);
	}
	sessions_.clear();
	pending_removal_.clear();
}

bool MultistreamController::remove_now(const std::string &id)
{
	auto it = sessions_.find(id);
	if (it == sessions_.end())
		return false;
	if (!it->second->settled() || it->second->worker_pending() != 0)
		return false;
	it->second->shutdown_worker(); // idle worker: joining does not block
	sessions_.erase(it);
	pending_removal_.erase(std::remove(pending_removal_.begin(), pending_removal_.end(), id), pending_removal_.end());
	host_log::info("destination removed: %s", id.c_str());
	return true;
}
