#pragma once
// Phase 7 (D-76, D-77): pure decision logic of the updater (no network, no disk, no UI).
// Everything that decides "do we trust this update" lives here so it can be unit-tested with forged inputs.
#include <string>
#include <vector>

namespace update_verify {

struct TrustedKey {
	std::string id;
	std::string public_b64;
};

struct Policy {
	std::string product_id;      // e.g. "broadcast-studio"
	std::string channel;         // e.g. "dev"
	std::string platform;        // "win-x64"
	std::string current_version; // "0.1.0-dev"
	long long now = 0;           // unix seconds
	std::vector<TrustedKey> keys;
	std::vector<std::string> revoked_key_ids;
	int keyset_version = 1;           // the newest keyset this build knows
	std::string floor_version;        // highest version ever accepted (anti-rollback across runs), may be empty
	long long floor_issued_at = 0;    // highest issuedAt ever accepted
	unsigned long long max_size = 2ull << 30;
	long long max_validity = 30ll * 24 * 3600; // expiresAt - issuedAt may not exceed this
	bool allow_loopback_http = false;  // dev builds only
};

struct Manifest {
	std::string product, channel, platform, version, min_updatable_from, file_name, sha256, url, key_id;
	std::vector<std::string> notes;
	long long issued_at = 0, expires_at = 0;
	unsigned long long size = 0;
	int keyset_version = 0;
};

// "1.2.3" or "1.2.3-suffix"; a version without suffix is newer than the same triple with a suffix.
bool parse_version(const std::string &v, int out[3], std::string &suffix);
int compare_version(const std::string &a, const std::string &b); // -1/0/1, 2 = invalid
bool parse_iso_utc(const std::string &s, long long &epoch);       // YYYY-MM-DDTHH:MM:SSZ only

// Verifies the detached signature over the EXACT manifest bytes, then every field. On failure `code` is a stable
// machine-readable reason (see update-test), `detail` a human sentence. Nothing in `out` may be used on failure.
bool verify_manifest(const std::string &manifest_bytes, const std::string &signature_json, const Policy &p,
		     Manifest &out, std::string &code, std::string &detail);

// Download file name: letters, digits, '.', '-', '_' only, must end with ".exe", no separators or "..".
bool valid_file_name(const std::string &name);
// Resolves the installer URL against the manifest URL. The result must be on the same scheme+host+port as the manifest.
// https always; http only for loopback when allowed. Returns empty string on rejection.
std::string resolve_download_url(const std::string &manifest_url, const std::string &file_name, bool allow_loopback_http);
bool valid_manifest_url(const std::string &url, bool allow_loopback_http);
bool same_origin(const std::string &a, const std::string &b);

// JSON duplicate-key / structure pre-check (the signature covers bytes, but a parser that silently keeps the last
// duplicate could be tricked into reading another value than the signer meant).
bool json_has_duplicate_keys(const std::string &json);

int self_test();

} // namespace update_verify
