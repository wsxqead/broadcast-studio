#include "instances.hpp"

#include <windows.h>
#include <shellapi.h>

#include "credential_store.hpp"
#include "host_log.hpp"

#include <obs.hpp>

#include <algorithm>
#include <memory>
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
	// Windows paths ignore case, so this also catches "A" vs "a". Left-over web data is not inherited.
	if (fs::exists(dir, ec) || fs::exists(ctx.data_base / L"instances" / name, ec)) {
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

namespace {

// Held while an instance is renamed or deleted: nobody can start it meanwhile.
struct NameLock {
	HANDLE handle = nullptr;
	bool ok = false;
	explicit NameLock(const std::wstring &mutex)
	{
		handle = CreateMutexW(nullptr, FALSE, mutex.c_str());
		ok = handle && GetLastError() != ERROR_ALREADY_EXISTS;
	}
	~NameLock()
	{
		if (handle)
			CloseHandle(handle);
	}
	NameLock(const NameLock &) = delete;
};

// The folders of one named instance (one when settings and data share a base folder).
std::vector<fs::path> folders_of(const Context &ctx, const std::wstring &name)
{
	std::vector<fs::path> out{ctx.settings_base / L"instances" / name};
	const fs::path data = ctx.data_base / L"instances" / name;
	std::error_code ec;
	if (fs::exists(data, ec) && !fs::equivalent(data, out.front(), ec))
		out.push_back(data);
	return out;
}

// A link or junction would lead somewhere else: such a folder is left alone.
bool is_link(const fs::path &p)
{
	const DWORD a = GetFileAttributesW(p.c_str());
	return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_REPARSE_POINT);
}

bool holds_recordings(const fs::path &folder)
{
	std::error_code ec;
	for (fs::recursive_directory_iterator it(folder, fs::directory_options::skip_permission_denied, ec), end;
	     !ec && it != end; it.increment(ec)) {
		const std::wstring dir = lower(it->path().filename().wstring());
		if (it->is_directory(ec) && (dir == L"webview-data" || dir == L"browser-docks")) { // browser caches
			it.disable_recursion_pending();
			continue;
		}
		const std::wstring ext = lower(it->path().extension().wstring());
		if (ext == L".mkv" || ext == L".mp4" || ext == L".mov" || ext == L".flv" || ext == L".ts")
			return true;
	}
	return static_cast<bool>(ec); // cannot look: treat as holding something
}

std::string key_scope(const fs::path &settings)
{
	OBSDataAutoRelease app = obs_data_create_from_json_file(utf8(settings / L"app.json").c_str());
	return app ? obs_data_get_string(app, "credentialScope") : "";
}

bool check_target(const Context &ctx, const std::wstring &name, std::string &error)
{
	std::error_code ec;
	if (name.empty()) {
		error = "instance_default|";
		return false;
	}
	if (!valid_name(name) || !fs::is_directory(ctx.settings_base / L"instances" / name, ec)) {
		error = "instance_missing|";
		return false;
	}
	if (lower(name) == lower(ctx.current)) {
		error = "instance_running|";
		return false;
	}
	for (const auto &f : folders_of(ctx, name))
		if (is_link(f)) {
			error = "instance_link|";
			return false;
		}
	return true;
}

} // namespace

bool rename(const Context &ctx, const std::wstring &from, const std::wstring &to, std::string &error)
{
	if (!check_target(ctx, from, error))
		return false;
	if (!valid_name(to)) {
		error = "instance_name|";
		return false;
	}
	const bool same = lower(from) == lower(to); // only the letter case changes
	std::error_code ec;
	if (!same && (fs::exists(ctx.settings_base / L"instances" / to, ec) || fs::exists(ctx.data_base / L"instances" / to, ec))) {
		error = "instance_exists|";
		return false;
	}
	NameLock old_name(mutex_name(ctx.base_mutex, from));
	std::unique_ptr<NameLock> new_name;
	if (!same)
		new_name = std::make_unique<NameLock>(mutex_name(ctx.base_mutex, to));
	if (!old_name.ok || (new_name && !new_name->ok)) {
		error = "instance_running|";
		return false;
	}
	const auto folders = folders_of(ctx, from);
	std::vector<fs::path> moving = folders;
	// Its default recording folder follows the name, unless the new name already has one.
	const fs::path recordings = ctx.recordings_base / from;
	if (!ctx.recordings_base.empty() && fs::is_directory(recordings, ec) && !is_link(recordings) &&
	    (same || !fs::exists(ctx.recordings_base / to, ec)))
		moving.push_back(recordings);
	std::vector<std::pair<fs::path, fs::path>> done;
	for (const auto &f : moving) {
		const fs::path target = f.parent_path() / to;
		fs::rename(f, target, ec);
		if (ec) {
			host_log::error("instance rename failed (%d)", ec.value());
			for (auto it = done.rbegin(); it != done.rend(); ++it)
				fs::rename(it->second, it->first, ec);
			error = "instance_in_use|";
			return false;
		}
		done.emplace_back(f, target);
	}
	host_log::info("instance renamed");
	return true;
}

bool remove(const Context &ctx, const std::wstring &name, std::string &error)
{
	if (!check_target(ctx, name, error))
		return false;
	NameLock lock(mutex_name(ctx.base_mutex, name));
	if (!lock.ok) {
		error = "instance_running|";
		return false;
	}
	const auto folders = folders_of(ctx, name);
	for (const auto &f : folders)
		if (holds_recordings(f)) { // e.g. the recording folder was pointed inside
			error = "instance_recordings|";
			return false;
		}
	// The keys of this instance only: a scope that another settings folder also names stays.
	std::string scope = key_scope(folders.front() / L"settings");
	std::error_code ec;
	if (!scope.empty()) {
		if (key_scope(ctx.settings_base / L"settings") == scope || key_scope(ctx.current_settings) == scope)
			scope.clear();
		for (fs::directory_iterator it(ctx.settings_base / L"instances", ec), end; !ec && it != end; it.increment(ec))
			if (lower(it->path().filename().wstring()) != lower(name) && key_scope(it->path() / L"settings") == scope)
				scope.clear();
	}
	// The data folder first and the settings last: after a failure the instance is still listed and
	// deleting it can be tried again.
	for (auto f = folders.rbegin(); f != folders.rend(); ++f) {
		std::wstring from = fs::absolute(*f, ec).wstring();
		for (auto &c : from)
			if (c == L'/')
				c = L'\\';
		from.push_back(L'\0'); // double-null terminated
		from.push_back(L'\0');
		SHFILEOPSTRUCTW op{};
		op.wFunc = FO_DELETE;
		op.pFrom = from.c_str();
		// To the Recycle Bin; a drive without one asks instead of deleting for good.
		op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOF_WANTNUKEWARNING;
		const int rc = SHFileOperationW(&op);
		if (rc != 0 || op.fAnyOperationsAborted || fs::exists(*f, ec)) {
			host_log::error("instance delete failed (%d)", rc);
			error = "instance_in_use|";
			return false;
		}
	}
	const int keys = scope.empty() ? 0 : credential_store::purge_scope(scope);
	host_log::info("instance deleted (folders to the Recycle Bin, %d stored key(s) removed)", keys);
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
