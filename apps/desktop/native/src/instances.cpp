#include "instances.hpp"

#include "host_log.hpp"

#include <obs.hpp>

#include <algorithm>
#include <cwchar>

namespace instances {
namespace fs = std::filesystem;
namespace {

std::wstring lower(std::wstring s)
{
	CharLowerBuffW(s.data(), static_cast<DWORD>(s.size()));
	return s;
}

bool running(const std::wstring &mutex)
{
	HANDLE h = OpenMutexW(SYNCHRONIZE, FALSE, mutex.c_str());
	if (!h)
		return GetLastError() == ERROR_ACCESS_DENIED;
	CloseHandle(h);
	return true;
}

std::string utf8(const fs::path &p)
{
	const auto s = p.u8string();
	return std::string(s.begin(), s.end());
}

bool write_app_without_scope(const fs::path &from, const fs::path &to)
{
	OBSDataAutoRelease app = obs_data_create_from_json_file(utf8(from).c_str());
	if (!app) {
		std::error_code ec;
		return !fs::exists(from, ec); // nothing to copy
	}
	obs_data_erase(app, "credentialScope");
	return obs_data_save_json(app, utf8(to).c_str());
}

} // namespace

bool valid_name(const std::wstring &name)
{
	if (name.empty() || name.size() > 32 || name.front() == L' ' || name.back() == L' ')
		return false;
	for (wchar_t c : name)
		if (!IsCharAlphaNumericW(c) && c != L' ' && c != L'_' && c != L'-')
			return false;
	// Windows device names cannot be folder names.
	const std::wstring l = lower(name);
	if (l == L"con" || l == L"prn" || l == L"aux" || l == L"nul")
		return false;
	return !(l.size() == 4 && (l.rfind(L"com", 0) == 0 || l.rfind(L"lpt", 0) == 0) && iswdigit(l[3]));
}

std::wstring mutex_name(const std::wstring &base_mutex, const std::wstring &instance)
{
	return instance.empty() ? base_mutex : base_mutex + L"-inst-" + lower(instance);
}

ULONG_PTR window_key(const std::wstring &mutex)
{
	return static_cast<ULONG_PTR>(std::hash<std::wstring>{}(mutex)) | 1; // never 0 (= no property)
}

std::vector<Info> list(const Context &ctx)
{
	std::vector<std::wstring> names;
	std::error_code ec;
	for (fs::directory_iterator it(ctx.settings_base / L"instances", ec), end; !ec && it != end; it.increment(ec))
		if (it->is_directory(ec) && valid_name(it->path().filename().wstring()))
			names.push_back(it->path().filename().wstring());
	std::sort(names.begin(), names.end());
	names.insert(names.begin(), L"");
	std::vector<Info> out;
	for (const auto &n : names) {
		const bool current = lower(n) == lower(ctx.current);
		out.push_back({n, current || running(mutex_name(ctx.base_mutex, n)), current});
	}
	return out;
}

bool others_running(const Context &ctx)
{
	for (const auto &i : list(ctx))
		if (i.running && !i.current)
			return true;
	return false;
}

bool create(const Context &ctx, const std::wstring &name, bool copy_current, std::string &error)
{
	if (!valid_name(name)) {
		error = "instance_name|";
		return false;
	}
	const fs::path dir = ctx.settings_base / L"instances" / name;
	std::error_code ec;
	if (fs::exists(dir, ec)) { // Windows paths ignore case, so this also catches "A" vs "a"
		error = "instance_exists|";
		return false;
	}
	const fs::path settings = dir / L"settings";
	if (!fs::create_directories(settings, ec)) {
		error = "instance_create|";
		return false;
	}
	if (copy_current) {
		for (const wchar_t *sub : {L"profiles", L"scene-collections", L"presets", L"workspaces"}) {
			if (ec || !fs::exists(ctx.current_settings / sub, ec))
				continue;
			fs::copy(ctx.current_settings / sub, settings / sub, fs::copy_options::recursive, ec);
		}
		if (ec || !write_app_without_scope(ctx.current_settings / L"app.json", settings / L"app.json")) {
			host_log::error("instance create: copying the settings failed (%d)", ec.value());
			fs::remove_all(dir, ec); // only the folder made above
			error = "instance_create|";
			return false;
		}
	}
	host_log::info("instance created (copy of current settings: %d)", copy_current ? 1 : 0);
	return true;
}

bool launch(const Context &ctx, const std::wstring &name, std::string &error)
{
	std::error_code ec;
	if (!name.empty() && (!valid_name(name) || !fs::is_directory(ctx.settings_base / L"instances" / name, ec))) {
		error = "instance_missing|";
		return false;
	}
	if (lower(name) == lower(ctx.current) || running(mutex_name(ctx.base_mutex, name))) {
		error = "instance_running|";
		return false;
	}
	const auto quoted = [](std::wstring v) {
		size_t tail = 0; // backslashes before the closing quote are doubled (CommandLineToArgvW rules)
		while (tail < v.size() && v[v.size() - 1 - tail] == L'\\')
			++tail;
		v.append(tail, L'\\');
		return L" \"" + v + L"\"";
	};
	std::wstring cmd = quoted(ctx.exe).substr(1);
	for (const auto &a : ctx.forward_args)
		cmd += quoted(a);
	if (!name.empty())
		cmd += L" --instance" + quoted(name);
	STARTUPINFOW si{};
	si.cb = sizeof(si);
	PROCESS_INFORMATION pi{};
	std::vector<wchar_t> line(cmd.begin(), cmd.end());
	line.push_back(L'\0');
	if (!CreateProcessW(ctx.exe.c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi)) {
		host_log::error("instance launch failed (%lu)", GetLastError());
		error = "instance_launch|";
		return false;
	}
	CloseHandle(pi.hThread);
	CloseHandle(pi.hProcess);
	host_log::info("instance launched (pid %lu)", pi.dwProcessId);
	return true;
}

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		if (!ok) {
			host_log::error("SELFTEST instances: %s", what);
			++failures;
		}
	};
	check(valid_name(L"방송 2") && valid_name(L"game_b-1"), "normal names are accepted");
	check(!valid_name(L"") && !valid_name(L" a") && !valid_name(L"a ") && !valid_name(L"a\\b") && !valid_name(L"..") &&
		      !valid_name(L"a%s") && !valid_name(L"CON") && !valid_name(L"com1") && !valid_name(std::wstring(33, L'a')),
	      "unsafe names are refused");
	check(mutex_name(L"m", L"") == L"m" && mutex_name(L"m", L"A") == mutex_name(L"m", L"a"), "mutex names ignore case");
	return failures;
}

} // namespace instances
