#include "credential_store.hpp"

#include "host_log.hpp"

#include <windows.h>
#include <wincred.h>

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

} // namespace

void configure(const std::string &prefix, const std::string &scope)
{
	g_prefix = prefix;
	g_scope = scope;
}

bool set(const std::string &preset_id, const std::string &value, std::string &error)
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
	configure(saved_prefix, saved_scope);
	return failures;
}

} // namespace credential_store
