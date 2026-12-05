#include "serial_worker.hpp"

SerialWorker::SerialWorker(std::string name) : name_(std::move(name)), thread_([this] { run(); }) {}

SerialWorker::~SerialWorker()
{
	shutdown();
}

void SerialWorker::post(std::function<void()> task)
{
	{
		std::lock_guard lock(mutex_);
		if (stopping_)
			return;
		tasks_.push_back(std::move(task));
	}
	cv_.notify_one();
}

size_t SerialWorker::pending() const
{
	std::lock_guard lock(mutex_);
	return tasks_.size();
}

void SerialWorker::shutdown()
{
	{
		std::lock_guard lock(mutex_);
		stopping_ = true;
	}
	cv_.notify_one();
	if (thread_.joinable())
		thread_.join();
}

void SerialWorker::run()
{
	while (true) {
		std::function<void()> task;
		{
			std::unique_lock lock(mutex_);
			cv_.wait(lock, [this] { return stopping_ || !tasks_.empty(); });
			if (tasks_.empty())
				return; // stopping and drained
			task = std::move(tasks_.front());
			tasks_.pop_front();
		}
		task();
	}
}
