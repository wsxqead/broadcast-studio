#include "remux.hpp"

#include "host_log.hpp"

#include <media-io/media-remux.h>

#include <filesystem>

#include <windows.h>

namespace {

std::filesystem::path path_of(const std::string &utf8)
{
	return std::filesystem::path(std::u8string(utf8.begin(), utf8.end()));
}

std::string utf8_of(const std::filesystem::path &p)
{
	const std::u8string s = p.u8string();
	return std::string(s.begin(), s.end());
}

// Returns the target path, or "" when it failed or was cancelled.
std::string remux_one(const std::string &source, std::atomic<bool> &cancel)
{
	const std::filesystem::path in = path_of(source);
	std::error_code ec;
	if (!std::filesystem::is_regular_file(in, ec))
		return {};
	// The process id keeps two instances working in one folder apart.
	std::filesystem::path part = in;
	part.replace_extension(L".remux-" + std::to_wstring(GetCurrentProcessId()) + L".mp4");

	media_remux_job_t job = nullptr;
	if (!media_remux_job_create(&job, source.c_str(), utf8_of(part).c_str()))
		return {};
	const bool ok = media_remux_job_process(
		job, [](void *data, float) { return !static_cast<std::atomic<bool> *>(data)->load(); }, &cancel);
	media_remux_job_destroy(job);

	if (ok && !cancel) {
		for (int n = 1; n < 1000; ++n) {
			std::filesystem::path target = in.parent_path() / in.stem();
			target += (n > 1 ? L" (" + std::to_wstring(n) + L")" : std::wstring()) + L".mp4";
			if (MoveFileW(part.c_str(), target.c_str())) // fails when the name is taken
				return utf8_of(target);
			const DWORD error = GetLastError();
			if (error != ERROR_ALREADY_EXISTS && error != ERROR_FILE_EXISTS)
				break;
		}
	}
	std::filesystem::remove(part, ec); // our own temporary file
	return {};
}

} // namespace

void Remuxer::add(const std::string &source)
{
	std::lock_guard<std::mutex> lock(mutex_);
	cancel_ = false;
	jobs_.push_back(source);
	++pending_;
	if (!running_) {
		if (thread_.joinable())
			thread_.join();
		running_ = true;
		thread_ = std::thread([this] { run(); });
	}
}

bool Remuxer::has(const std::string &source)
{
	std::lock_guard<std::mutex> lock(mutex_);
	if (current_ == source)
		return true;
	for (const auto &j : jobs_)
		if (j == source)
			return true;
	return false;
}

void Remuxer::run()
{
	for (;;) {
		std::string source;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			current_.clear();
			if (jobs_.empty()) {
				running_ = false;
				return;
			}
			source = current_ = jobs_.front();
			jobs_.pop_front();
		}
		const std::string target = remux_one(source, cancel_);
		host_log::info("remux: %s", target.empty() ? "failed or cancelled" : "done");
		EngineEvent e;
		e.output = "REMUX";
		e.signal = "remux.done";
		e.code = target.empty() ? 0 : 1;
		e.detail = source + "\n" + target;
		queue_.push(std::move(e));
	}
}

void Remuxer::cancel()
{
	{
		std::lock_guard<std::mutex> lock(mutex_);
		cancel_ = true;
		pending_ -= static_cast<int>(jobs_.size());
		jobs_.clear();
	}
	if (thread_.joinable())
		thread_.join();
}
