#include "event_queue.hpp"

void EventQueue::set_wake_window(HWND hwnd)
{
	wake_window_.store(hwnd);
}

void EventQueue::push(EngineEvent event)
{
	{
		std::lock_guard lock(mutex_);
		if (closed_)
			return;
		events_.push_back(std::move(event));
	}
	// Asynchronous wake-up; neither call blocks the caller. A window message
	// survives Win32 modal loops (window resize/move, menus); a thread
	// message posted during such a loop is discarded.
	if (HWND hwnd = wake_window_.load())
		PostMessageW(hwnd, kWakeMessage, 0, 0);
	else
		PostThreadMessageW(consumer_thread_id_, kWakeMessage, 0, 0);
}

std::optional<EngineEvent> EventQueue::pop()
{
	std::lock_guard lock(mutex_);
	if (events_.empty())
		return std::nullopt;
	EngineEvent event = std::move(events_.front());
	events_.pop_front();
	return event;
}

void EventQueue::close()
{
	std::lock_guard lock(mutex_);
	closed_ = true;
}
