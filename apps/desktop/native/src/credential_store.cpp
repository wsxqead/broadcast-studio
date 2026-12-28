#include "credential_store.hpp"

#include "host_log.hpp"

#include <windows.h>
#include <wincred.h>

#include <cstdio>
#include <vector>

namespace credential_store {
namespace {

std::string g_prefix = "app";
std::string g_scope = "default";

std::wstring wide(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

std::wstring target(const std::string &preset_id)
{
	return wide(g_prefix + "/" + g_scope + "/stream/" + preset_id);
}

void wipe(std::string &s)
{
	SecureZeroMemory(s.data(), s.size());
	s.clear();
}

std::string narrow(const wchar_t *w)
{
	if (!w)
		return {};
	const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
	std::string s(static_cast<size_t>(n > 0 ? n - 1 : 0), '\0');
	if (n > 1)
		WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
	return s;
}

} // namespace

std::string target_of(const std::string &preset_id)
{
	return g_prefix + "/" + g_scope + "/stream/" + preset_id;
}

std::vector<Entry> list_mine()
{
	std::vector<Entry> out;
	DWORD count = 0;
	PCREDENTIALW *creds = nullptr;
	// The filter matches by target prefix only; values are not read.
	const std::wstring filter = wide(g_prefix + "/*");
	if (!CredEnumerateW(filter.c_str(), 0, &count, &creds))
		return out; // ERROR_NOT_FOUND: none
	for (DWORD i = 0; i < count; ++i) {
		const CREDENTIALW *c = creds[i];
		if (c->Type != CRED_TYPE_GENERIC)
			continue;
		Entry e;
		e.target = narrow(c->TargetName);
		const size_t a = e.target.find('/'), b = a == std::string::npos ? a : e.target.find('/', a + 1);
		if (a != std::string::npos && b != std::string::npos)
			e.scope = e.target.substr(a + 1, b - a - 1);
		e.comment = narrow(c->Comment);
		FILETIME local{};
		SYSTEMTIME st{};
		if (FileTimeToLocalFileTime(&c->LastWritten, &local) && FileTimeToSystemTime(&local, &st)) {
			char buf[32];
			std::snprintf(buf, sizeof(buf), "%04u-%02u-%02u %02u:%02u", st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute);
			e.written = buf;
		}
		out.push_back(std::move(e));
	}
	CredFree(creds);
	return out;
}

int copy_scope(const std::string &from_prefix, const std::string &to_prefix, const std::string &scope)
{
	if (scope.empty())
		return 0;
	const std::string below = from_prefix + "/" + scope + "/";
	DWORD count = 0;
	PCREDENTIALW *creds = nullptr;
	if (!CredEnumerateW(wide(below + "*").c_str(), 0, &count, &creds))
		return 0;
	int copied = 0;
	for (DWORD i = 0; i < count; ++i) {
		if (creds[i]->Type != CRED_TYPE_GENERIC)
			continue;
		const std::string from = narrow(creds[i]->TargetName);
		if (from.rfind(below, 0) != 0)
			continue;
		std::wstring to = wide(to_prefix + from.substr(from_prefix.size()));
		PCREDENTIALW there = nullptr;
		if (CredReadW(to.c_str(), CRED_TYPE_GENERIC, 0, &there)) {
			CredFree(there);
			continue;
		}
		CREDENTIALW copy = *creds[i];
		copy.TargetName = to.data();
		if (CredWriteW(&copy, 0))
			++copied;
	}
	for (DWORD i = 0; i < count; ++i)
		if (creds[i]->CredentialBlob)
			SecureZeroMemory(creds[i]->CredentialBlob, creds[i]->CredentialBlobSize);
	CredFree(creds);
	return copied;
}

int purge_scope(const std::string &scope)
{
	if (scope.empty())
		return 0;
	int removed = 0;
	for (const auto &e : list_mine()) {
		// Exact scope match, and only below "<prefix>/<scope>/" (nothing else is touched).
		if (e.scope != scope || e.target.rfind(g_prefix + "/" + scope + "/", 0) != 0)
			continue;
		if (CredDeleteW(wide(e.target).c_str(), CRED_TYPE_GENERIC, 0))
			++removed;
	}
	return removed;
}

void configure(const std::string &prefix, const std::string &scope)
{
	g_prefix = prefix;
	g_scope = scope;
}

bool set(const std::string &preset_id, const std::string &value, std::string &error, const std::string &comment)
{
	if (value.empty() || value.size() > kMaxSecretBytes) {
		error = "the key must be 1 to 512 bytes";
		return false;
	}
	for (unsigned char c : value)
		if (c < 0x20 || c == 0x7F) {
			error = "the key contains control characters";
			return false;
		}
	const std::wstring t = target(preset_id);
	CREDENTIALW cred = {};
	cred.Type = CRED_TYPE_GENERIC;
	cred.TargetName = const_cast<LPWSTR>(t.c_str());
	cred.CredentialBlobSize = static_cast<DWORD>(value.size());
	cred.CredentialBlob = reinterpret_cast<LPBYTE>(const_cast<char *>(value.data()));
	cred.Persist = CRED_PERSIST_LOCAL_MACHINE; // this user, this PC (not roaming)
	cred.UserName = const_cast<LPWSTR>(L"stream-key");
	const std::wstring wcomment = wide(comment);
	if (!comment.empty())
		cred.Comment = const_cast<LPWSTR>(wcomment.c_str());
	if (!CredWriteW(&cred, 0)) {
		error = "Credential Manager write failed (" + std::to_string(GetLastError()) + ")";
		host_log::error("credentials: write failed for a stream preset (error %lu)", GetLastError());
		return false;
	}
	host_log::info("credentials: stream key stored for a preset (value not logged)");
	return true;
}

bool get(const std::string &preset_id, std::string &value)
{
	PCREDENTIALW cred = nullptr;
	if (!CredReadW(target(preset_id).c_str(), CRED_TYPE_GENERIC, 0, &cred))
		return false;
	value.assign(reinterpret_cast<const char *>(cred->CredentialBlob), cred->CredentialBlobSize);
	SecureZeroMemory(cred->CredentialBlob, cred->CredentialBlobSize);
	CredFree(cred);
	return true;
}

bool exists(const std::string &preset_id)
{
	std::string v;
	const bool ok = get(preset_id, v);
	wipe(v);
	return ok;
}

bool remove(const std::string &preset_id)
{
	return CredDeleteW(target(preset_id).c_str(), CRED_TYPE_GENERIC, 0) != FALSE;
}

int self_test()
{
	int failures = 0;
	const auto check = [&](bool ok, const char *what) {
		host_log::info("SELFTEST %s credentials: %s", ok ? "pass" : "FAIL", what);
		if (!ok)
			++failures;
	};
	const std::string saved_prefix = g_prefix, saved_scope = g_scope;
	configure(g_prefix, "selftest");
	const std::string id = "selftest-preset";
	std::string err, back;
	remove(id);
	check(!exists(id), "absent before");
	check(set(id, "fake-key-for-selftest", err) && get(id, back) && back == "fake-key-for-selftest", "write + read");
	wipe(back);
	check(!set(id, std::string("bad\nkey"), err), "control characters rejected");
	check(!set(id, std::string(600, 'x'), err), "too long rejected");
	check(remove(id) && !exists(id), "delete");
	// Phase 5.4: purge removes one scope only, and keeps the comment marker.
	configure(g_prefix, "selftest-keep");
	check(set("keep", "fake-key-keep", err, "selftest"), "write (other scope)");
	configure(g_prefix, "selftest-purge");
	check(set("a", "fake-key-a", err, "selftest test key") && set("b", "fake-key-b", err, "selftest test key"),
	      "write two (purged scope)");
	bool commented = false;
	for (const auto &e : list_mine())
		if (e.scope == "selftest-purge" && e.comment == "selftest test key")
			commented = true;
	check(commented, "list shows scope and comment (no values)");
	check(purge_scope("selftest-purge") == 2 && !exists("a") && !exists("b"), "purge removes the two of its scope");
	configure(g_prefix, "selftest-keep");
	check(exists("keep"), "other scope untouched");
	remove("keep");
	configure(saved_prefix, saved_scope);
	return failures;
}

} // namespace credential_store
