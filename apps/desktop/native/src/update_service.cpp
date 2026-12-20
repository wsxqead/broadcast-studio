#include "update_service.hpp"

#include "host_log.hpp"
#include "trusted_keys.hpp"
#include "update_crypto.hpp"

#include <obs.h>

#include <winhttp.h>

#include <ctime>
#include <filesystem>
#include <fstream>
#include <sstream>

namespace fs = std::filesystem;

namespace {

std::wstring widen(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

struct Handle {
	HINTERNET h = nullptr;
	~Handle()
	{
		if (h)
			WinHttpCloseHandle(h);
	}
};

// Only the origin (scheme://host[:port]) goes to the log, never the full URL (it may carry a token).
std::string origin_of(const std::string &u)
{
	const auto s = u.find("://");
	if (s == std::string::npos)
		return "?";
	const auto e = u.find('/', s + 3);
	return e == std::string::npos ? u : u.substr(0, e);
}

} // namespace

const char *UpdateService::state_name(State s)
{
	switch (s) {
	case State::Idle: return "idle";
	case State::Checking: return "checking";
	case State::UpToDate: return "upToDate";
	case State::Available: return "available";
	case State::Downloading: return "downloading";
	case State::Verifying: return "verifying";
	case State::Ready: return "ready";
	case State::Applying: return "applying";
	case State::Error: return "error";
	}
	return "idle";
}

void UpdateService::init(const Config &cfg)
{
	cfg_ = cfg;
	std::error_code ec;
	fs::create_directories(cfg_.updates_dir, ec);
	floor_file_ = (fs::path(cfg_.updates_dir) / L"state.json").wstring();
	load_floor();
}

void UpdateService::shutdown()
{
	cancel_ = true;
	if (worker_.joinable())
		worker_.join();
}

UpdateService::Snapshot UpdateService::snapshot()
{
	std::lock_guard<std::mutex> l(mu_);
	return snap_;
}

void UpdateService::notify()
{
	if (cfg_.notify_hwnd)
		PostMessageW(cfg_.notify_hwnd, cfg_.notify_msg, 0, 0);
}

void UpdateService::set_state(State s)
{
	{
		std::lock_guard<std::mutex> l(mu_);
		snap_.state = s;
	}
	notify();
}

void UpdateService::fail(const std::string &code, const std::string &detail)
{
	host_log::error("update: %s (%s)", code.c_str(), detail.c_str());
	{
		std::lock_guard<std::mutex> l(mu_);
		snap_.state = State::Error;
		snap_.error_code = code;
		snap_.error_detail = detail;
	}
	notify();
}

void UpdateService::load_floor()
{
	floor_version_.clear();
	floor_issued_at_ = 0;
	std::ifstream f(floor_file_, std::ios::binary);
	if (!f)
		return;
	std::stringstream ss;
	ss << f.rdbuf();
	obs_data_t *d = obs_data_create_from_json(ss.str().c_str());
	if (!d)
		return;
	floor_version_ = obs_data_get_string(d, "floorVersion");
	floor_issued_at_ = obs_data_get_int(d, "floorIssuedAt");
	obs_data_release(d);
}

void UpdateService::save_floor(const update_verify::Manifest &m)
{
	if (update_verify::compare_version(m.version, floor_version_.empty() ? "0.0.0" : floor_version_) >= 0)
		floor_version_ = m.version;
	if (m.issued_at > floor_issued_at_)
		floor_issued_at_ = m.issued_at;
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "floorVersion", floor_version_.c_str());
	obs_data_set_int(d, "floorIssuedAt", floor_issued_at_);
	const char *j = obs_data_get_json(d);
	const std::wstring tmp = floor_file_ + L".tmp";
	{
		std::ofstream f(tmp, std::ios::binary | std::ios::trunc);
		f << (j ? j : "{}");
	}
	MoveFileExW(tmp.c_str(), floor_file_.c_str(), MOVEFILE_REPLACE_EXISTING);
	obs_data_release(d);
}

update_verify::Policy UpdateService::make_policy()
{
	update_verify::Policy p;
	p.product_id = cfg_.product_id;
	p.channel = cfg_.channel;
	p.platform = "win-x64";
	p.current_version = cfg_.current_version;
	p.now = static_cast<long long>(time(nullptr));
	for (const auto *k = trusted_keys::kKeys; k->id; ++k)
		p.keys.push_back({k->id, k->pub});
	for (const char *const *r = trusted_keys::kRevoked; *r; ++r)
		p.revoked_key_ids.push_back(*r);
	p.keyset_version = trusted_keys::kKeysetVersion;
	p.floor_version = floor_version_;
	p.floor_issued_at = floor_issued_at_;
	p.allow_loopback_http = cfg_.dev_build && !trusted_keys::kReleaseBuild;
	return p;
}

// GET without redirects (a redirect is an error: the origin check would be meaningless otherwise).
bool UpdateService::http_get(const std::string &url, std::vector<unsigned char> *body, const std::wstring *file,
			     unsigned long long limit, std::string &err)
{
	const std::wstring wurl = widen(url);
	URL_COMPONENTSW uc{};
	uc.dwStructSize = sizeof uc;
	wchar_t host[256] = {}, path[2048] = {};
	uc.lpszHostName = host;
	uc.dwHostNameLength = 256;
	uc.lpszUrlPath = path;
	uc.dwUrlPathLength = 2048;
	if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc)) {
		err = "url";
		return false;
	}
	Handle session;
	session.h = WinHttpOpen(L"BroadcastStudioUpdater/1", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, nullptr, nullptr, 0);
	if (!session.h) {
		err = "network";
		return false;
	}
	WinHttpSetTimeouts(session.h, 10000, 10000, 20000, 20000);
	DWORD protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | 0x2000 /* TLS1.3 */;
	WinHttpSetOption(session.h, WINHTTP_OPTION_SECURE_PROTOCOLS, &protocols, sizeof protocols);
	Handle conn;
	conn.h = WinHttpConnect(session.h, host, uc.nPort, 0);
	if (!conn.h) {
		err = "network";
		return false;
	}
	const bool secure = uc.nScheme == INTERNET_SCHEME_HTTPS;
	Handle req;
	req.h = WinHttpOpenRequest(conn.h, L"GET", path, nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, secure ? WINHTTP_FLAG_SECURE : 0);
	if (!req.h) {
		err = "network";
		return false;
	}
	DWORD disable = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
	WinHttpSetOption(req.h, WINHTTP_OPTION_DISABLE_FEATURE, &disable, sizeof disable);
	if (!WinHttpSendRequest(req.h, WINHTTP_NO_ADDITIONAL_HEADERS, 0, nullptr, 0, 0, 0) || !WinHttpReceiveResponse(req.h, nullptr)) {
		err = GetLastError() == ERROR_WINHTTP_SECURE_FAILURE ? "tls" : "network";
		return false;
	}
	DWORD status = 0, sz = sizeof status;
	WinHttpQueryHeaders(req.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &status, &sz, nullptr);
	if (status != 200) {
		err = (status >= 300 && status < 400) ? "redirect" : "http-" + std::to_string(status);
		return false;
	}
	std::ofstream out;
	if (file) {
		out.open(*file, std::ios::binary | std::ios::trunc);
		if (!out) {
			err = "disk";
			return false;
		}
	}
	unsigned long long total = 0;
	std::vector<char> buf(64 * 1024);
	for (;;) {
		if (cancel_) {
			err = "cancelled";
			return false;
		}
		DWORD avail = 0;
		if (!WinHttpQueryDataAvailable(req.h, &avail)) {
			err = "network";
			return false;
		}
		if (avail == 0)
			break;
		DWORD got = 0;
		if (avail > buf.size())
			avail = static_cast<DWORD>(buf.size());
		if (!WinHttpReadData(req.h, buf.data(), avail, &got)) {
			err = "network";
			return false;
		}
		total += got;
		if (total > limit) {
			err = "too-large";
			return false;
		}
		if (body)
			body->insert(body->end(), buf.data(), buf.data() + got);
		if (file) {
			out.write(buf.data(), got);
			if (!out) {
				err = "disk";
				return false;
			}
			{
				std::lock_guard<std::mutex> l(mu_);
				snap_.downloaded = total;
			}
			notify();
		}
	}
	return true;
}

std::string UpdateService::check(const std::string &url)
{
	{
		std::lock_guard<std::mutex> l(mu_);
		if (snap_.state == State::Checking || snap_.state == State::Downloading || snap_.state == State::Verifying ||
		    snap_.state == State::Applying)
			return "busy";
	}
	if (url.empty())
		return "no-server";
	if (!update_verify::valid_manifest_url(url, cfg_.dev_build && !trusted_keys::kReleaseBuild))
		return "bad-url";
	if (worker_.joinable())
		worker_.join();
	cancel_ = false;
	{
		std::lock_guard<std::mutex> l(mu_);
		snap_ = Snapshot{};
		snap_.state = State::Checking;
	}
	notify();
	worker_ = std::thread([this, url] { check_worker(url); });
	return "";
}

void UpdateService::check_worker(std::string url)
{
	host_log::info("update: checking %s", origin_of(url).c_str());
	std::vector<unsigned char> man, sig;
	std::string err;
	if (!http_get(url, &man, nullptr, 64 * 1024, err))
		return fail(err == "cancelled" ? "cancelled" : "fetch-" + err, "update information could not be fetched");
	if (!http_get(url + ".sig", &sig, nullptr, 4096, err))
		return fail("fetch-" + err, "signature could not be fetched");
	update_verify::Manifest m;
	std::string code, detail;
	const std::string mb(man.begin(), man.end()), sb(sig.begin(), sig.end());
	if (!update_verify::verify_manifest(mb, sb, make_policy(), m, code, detail)) {
		// The two benign outcomes are told apart from forged/untrusted input.
		if (code == "not-newer") {
			set_state(State::UpToDate);
			host_log::info("update: up to date");
			return;
		}
		return fail(code, detail);
	}
	if (update_verify::resolve_download_url(url, m.file_name, cfg_.dev_build && !trusted_keys::kReleaseBuild).empty())
		return fail("download-url", "installer location is not allowed");
	save_floor(m);
	{
		std::lock_guard<std::mutex> l(mu_);
		manifest_ = m;
		manifest_url_ = url;
		snap_.latest_version = m.version;
		snap_.notes = m.notes;
		snap_.size = m.size;
		snap_.state = State::Available;
	}
	host_log::info("update: version %s available (signed by %s)", m.version.c_str(), m.key_id.c_str());
	notify();
}

std::string UpdateService::download()
{
	{
		std::lock_guard<std::mutex> l(mu_);
		if (snap_.state != State::Available)
			return "not-available";
	}
	if (worker_.joinable())
		worker_.join();
	cancel_ = false;
	{
		std::lock_guard<std::mutex> l(mu_);
		snap_.downloaded = 0;
		snap_.state = State::Downloading;
	}
	notify();
	worker_ = std::thread([this] { download_worker(); });
	return "";
}

void UpdateService::cancel() { cancel_ = true; }

void UpdateService::download_worker()
{
	update_verify::Manifest m;
	std::string url;
	{
		std::lock_guard<std::mutex> l(mu_);
		m = manifest_;
		url = manifest_url_;
	}
	const std::string dl = update_verify::resolve_download_url(url, m.file_name, cfg_.dev_build && !trusted_keys::kReleaseBuild);
	const fs::path dir = fs::path(cfg_.updates_dir) / widen(m.version);
	std::error_code ec;
	fs::remove_all(dir, ec); // a fresh, single-purpose folder: only the installer lives here
	fs::create_directories(dir, ec);
	const fs::path part = dir / (widen(m.file_name) + L".part"), final_path = dir / widen(m.file_name);
	std::string err;
	host_log::info("update: downloading %s (%llu bytes)", origin_of(dl).c_str(), m.size);
	const std::wstring part_w = part.wstring();
	if (!http_get(dl, nullptr, &part_w, m.size, err)) {
		fs::remove(part, ec);
		return fail(err == "cancelled" ? "cancelled" : "download-" + err, "installer could not be downloaded");
	}
	set_state(State::Verifying);
	unsigned long long size = 0;
	const std::string hash = update_crypto::sha256_file_hex(part.wstring(), &size);
	if (size != m.size || hash != m.sha256) {
		fs::remove(part, ec);
		return fail("hash-mismatch", "downloaded file does not match the signed update information");
	}
	fs::rename(part, final_path, ec);
	if (ec)
		return fail("disk", "could not finalize the downloaded file");
	{
		std::lock_guard<std::mutex> l(mu_);
		installer_path_ = final_path.wstring();
		snap_.state = State::Ready;
	}
	host_log::info("update: downloaded and verified (sha256 matches the signed manifest)");
	notify();
}

std::string UpdateService::apply(const std::string &gate_reason, const std::wstring &install_dir, const std::wstring &extra_args)
{
	update_verify::Manifest m;
	std::wstring path;
	{
		std::lock_guard<std::mutex> l(mu_);
		if (snap_.state != State::Ready)
			return "not-ready";
		m = manifest_;
		path = installer_path_;
	}
	if (!gate_reason.empty())
		return gate_reason; // "busy-streaming" / "busy-recording"
	if (install_dir.empty())
		return "not-installed";
	// Hold the file open WITHOUT write/delete sharing from the re-hash until the installer process exists:
	// nobody can swap the file in between (TOCTOU).
	HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
	if (f == INVALID_HANDLE_VALUE)
		return "file-missing";
	unsigned long long size = 0;
	const std::string hash = update_crypto::sha256_handle_hex(f, &size);
	if (size != m.size || hash != m.sha256) {
		CloseHandle(f);
		fail("hash-mismatch", "installer changed after it was verified");
		return "hash-mismatch";
	}
	// Fixed command line. Nothing from the manifest is put into it. /D= must be last and is unquoted (NSIS rule).
	std::wstring cmd = L"\"" + path + L"\" /UPDATE /WAITPID=" + std::to_wstring(GetCurrentProcessId());
	if (!extra_args.empty())
		cmd += L" " + extra_args;
	cmd += L" /D=" + install_dir;
	STARTUPINFOW si{};
	si.cb = sizeof si;
	PROCESS_INFORMATION pi{};
	std::vector<wchar_t> mut(cmd.begin(), cmd.end());
	mut.push_back(L'\0');
	const std::wstring dir = fs::path(path).parent_path().wstring();
	const BOOL ok = CreateProcessW(path.c_str(), mut.data(), nullptr, nullptr, FALSE, 0, nullptr, dir.c_str(), &si, &pi);
	if (ok) {
		// The process image is mapped by now; the section keeps the file from being written. Close our handle.
		CloseHandle(pi.hThread);
		CloseHandle(pi.hProcess);
	}
	CloseHandle(f);
	if (!ok) {
		fail("launch", "installer could not be started");
		return "launch";
	}
	set_state(State::Applying);
	host_log::info("update: installer started for version %s", m.version.c_str());
	return "";
}

int UpdateService::self_test()
{
	int failures = 0;
	auto check = [&](bool c, const char *w) {
		if (!c) {
			++failures;
			host_log::error("SELFTEST update_service FAIL: %s", w);
		}
	};
	UpdateService s;
	Config c;
	c.updates_dir = (fs::temp_directory_path() / L"bs-update-selftest").wstring();
	c.current_version = "0.1.0-dev";
	c.product_id = "p";
	c.channel = "dev";
	c.dev_build = true;
	std::error_code ec;
	fs::remove_all(c.updates_dir, ec);
	s.init(c);
	check(s.check("") == "no-server", "empty url refused");
	check(s.check("ftp://x/m.json") == "bad-url", "ftp refused");
	check(s.check("https://user:pw@x.org/m.json") == "bad-url", "userinfo refused");
	check(s.apply("", L"C:\\x", L"") == "not-ready", "apply without a verified download refused");
	// floor persistence
	update_verify::Manifest m;
	m.version = "0.2.0-dev";
	m.issued_at = 1800000000;
	s.save_floor(m);
	UpdateService s2;
	s2.init(c);
	check(s2.floor_version_ == "0.2.0-dev" && s2.floor_issued_at_ == 1800000000, "floor persisted across runs");
	s.shutdown();
	s2.shutdown();
	fs::remove_all(c.updates_dir, ec);
	host_log::info("SELFTEST update_service: %d failure(s)", failures);
	return failures;
}
