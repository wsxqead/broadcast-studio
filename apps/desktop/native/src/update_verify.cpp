#include "update_verify.hpp"

#include "host_log.hpp"
#include "update_crypto.hpp"

#include <obs.h>

#include <ctime>
#include <set>

namespace update_verify {

namespace {

struct DataRef {
	obs_data_t *d = nullptr;
	explicit DataRef(obs_data_t *x) : d(x) {}
	~DataRef()
	{
		if (d)
			obs_data_release(d);
	}
	DataRef(const DataRef &) = delete;
	DataRef &operator=(const DataRef &) = delete;
};

bool has_string(obs_data_t *d, const char *k) { return obs_data_has_user_value(d, k); }

std::string lower(std::string s)
{
	for (auto &c : s)
		c = static_cast<char>(tolower(static_cast<unsigned char>(c)));
	return s;
}

// scheme://host[:port]/rest -> parts. Rejects userinfo, query, fragment, whitespace, backslash.
struct Url {
	std::string scheme, host, port, path, origin; // origin = scheme://authority exactly as written
};
bool parse_url(const std::string &u, Url &out)
{
	if (u.empty() || u.size() > 2048)
		return false;
	for (unsigned char c : u)
		if (c <= 0x20 || c >= 0x7f || c == '\\' || c == '?' || c == '#')
			return false;
	const auto sep = u.find("://");
	if (sep == std::string::npos)
		return false;
	out.scheme = lower(u.substr(0, sep));
	std::string rest = u.substr(sep + 3);
	const auto slash = rest.find('/');
	std::string auth = slash == std::string::npos ? rest : rest.substr(0, slash);
	if (slash == std::string::npos || u.back() == '/')
		return false; // a file URL needs a path that names a file (https://host/dir/file.json)
	out.path = rest.substr(slash);
	out.origin = u.substr(0, sep + 3 + slash);
	if (auth.empty() || auth.find('@') != std::string::npos)
		return false;
	const auto colon = auth.rfind(':');
	if (colon != std::string::npos && auth.find(']') == std::string::npos) {
		out.host = lower(auth.substr(0, colon));
		out.port = auth.substr(colon + 1);
		if (out.port.empty() || out.port.size() > 5 || out.port.find_first_not_of("0123456789") != std::string::npos)
			return false;
	} else {
		out.host = lower(auth);
	}
	if (out.host.empty())
		return false;
	if (out.scheme != "http" && out.scheme != "https")
		return false;
	if (out.port.empty())
		out.port = out.scheme == "https" ? "443" : "80";
	return true;
}

bool is_loopback(const std::string &host) { return host == "127.0.0.1" || host == "localhost" || host == "[::1]"; }

bool scheme_ok(const Url &u, bool allow_loopback_http)
{
	return u.scheme == "https" || (u.scheme == "http" && allow_loopback_http && is_loopback(u.host));
}

} // namespace

bool parse_version(const std::string &v, int out[3], std::string &suffix)
{
	suffix.clear();
	size_t i = 0;
	for (int part = 0; part < 3; ++part) {
		size_t start = i;
		while (i < v.size() && isdigit(static_cast<unsigned char>(v[i])))
			++i;
		if (i == start || i - start > 6)
			return false;
		out[part] = std::stoi(v.substr(start, i - start));
		if (part < 2) {
			if (i >= v.size() || v[i] != '.')
				return false;
			++i;
		}
	}
	if (i < v.size()) {
		if (v[i] != '-' || i + 1 >= v.size() || v.size() - i > 32)
			return false;
		suffix = v.substr(i + 1);
		for (unsigned char c : suffix)
			if (!isalnum(c) && c != '.' && c != '-')
				return false;
	}
	return true;
}

int compare_version(const std::string &a, const std::string &b)
{
	int x[3], y[3];
	std::string sa, sb;
	if (!parse_version(a, x, sa) || !parse_version(b, y, sb))
		return 2;
	for (int i = 0; i < 3; ++i)
		if (x[i] != y[i])
			return x[i] < y[i] ? -1 : 1;
	if (sa.empty() != sb.empty())
		return sa.empty() ? 1 : -1;
	// Same triple, both prerelease or both release: the suffix is a label (not ordered), treat as equal.
	return 0;
}

bool parse_iso_utc(const std::string &s, long long &epoch)
{
	int Y, M, D, h, m, sec;
	char z = 0;
	if (s.size() != 20 || sscanf_s(s.c_str(), "%4d-%2d-%2dT%2d:%2d:%2d%c", &Y, &M, &D, &h, &m, &sec, &z, 1) != 7 ||
	    z != 'Z' || s[4] != '-' || s[7] != '-' || s[10] != 'T' || s[13] != ':' || s[16] != ':')
		return false;
	if (Y < 2020 || Y > 2200 || M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || m > 59 || sec > 59)
		return false;
	tm t{};
	t.tm_year = Y - 1900;
	t.tm_mon = M - 1;
	t.tm_mday = D;
	t.tm_hour = h;
	t.tm_min = m;
	t.tm_sec = sec;
	const __time64_t e = _mkgmtime64(&t);
	if (e < 0)
		return false;
	epoch = e;
	return true;
}

bool valid_file_name(const std::string &n)
{
	if (n.size() < 5 || n.size() > 100)
		return false;
	for (unsigned char c : n)
		if (!isalnum(c) && c != '.' && c != '-' && c != '_')
			return false;
	return n.find("..") == std::string::npos && n.compare(n.size() - 4, 4, ".exe") == 0 && n[0] != '.';
}

bool valid_manifest_url(const std::string &url, bool allow_loopback_http)
{
	Url u;
	return parse_url(url, u) && scheme_ok(u, allow_loopback_http);
}

bool same_origin(const std::string &a, const std::string &b)
{
	Url x, y;
	return parse_url(a, x) && parse_url(b, y) && x.scheme == y.scheme && x.host == y.host && x.port == y.port;
}

std::string resolve_download_url(const std::string &manifest_url, const std::string &file_name, bool allow_loopback_http)
{
	Url u;
	if (!parse_url(manifest_url, u) || !scheme_ok(u, allow_loopback_http) || !valid_file_name(file_name))
		return {};
	const auto cut = u.path.rfind('/');
	const std::string dir = u.path.substr(0, cut + 1);
	const std::string result = u.origin + dir + file_name;
	return same_origin(manifest_url, result) ? result : std::string();
}

bool json_has_duplicate_keys(const std::string &s)
{
	// Minimal scanner: tracks keys per object, skips strings with escapes. Returns true on duplicates or malformed input.
	std::vector<std::set<std::string>> stack;
	std::vector<bool> expect_key;
	size_t i = 0;
	auto read_string = [&](std::string &out) {
		out.clear();
		++i; // opening quote
		while (i < s.size() && s[i] != '"') {
			if (s[i] == '\\') {
				out += s[i++];
				if (i >= s.size())
					return false;
			}
			out += s[i++];
		}
		if (i >= s.size())
			return false;
		++i;
		return true;
	};
	while (i < s.size()) {
		const char c = s[i];
		if (c == '{') {
			stack.emplace_back();
			expect_key.push_back(true);
			++i;
		} else if (c == '[') {
			stack.emplace_back();
			expect_key.push_back(false);
			++i;
		} else if (c == '}' || c == ']') {
			if (stack.empty())
				return true;
			stack.pop_back();
			expect_key.pop_back();
			++i;
		} else if (c == '"') {
			std::string str;
			if (!read_string(str))
				return true;
			if (!stack.empty() && expect_key.back()) {
				size_t j = i;
				while (j < s.size() && isspace(static_cast<unsigned char>(s[j])))
					++j;
				if (j < s.size() && s[j] == ':') {
					if (!stack.back().insert(str).second)
						return true;
				}
			}
		} else {
			++i;
		}
	}
	return !stack.empty();
}

bool verify_manifest(const std::string &bytes, const std::string &sig_json, const Policy &p, Manifest &m,
		     std::string &code, std::string &detail)
{
	auto fail = [&](const char *c, const std::string &d) {
		code = c;
		detail = d;
		return false;
	};
	if (bytes.empty() || bytes.size() > 64 * 1024 || sig_json.empty() || sig_json.size() > 4096)
		return fail("size", "manifest or signature missing or too large");
	if (json_has_duplicate_keys(bytes) || json_has_duplicate_keys(sig_json))
		return fail("malformed", "duplicate keys or malformed JSON");

	// 1. signature (before trusting any manifest field)
	DataRef sig(obs_data_create_from_json(sig_json.c_str()));
	if (!sig.d || !has_string(sig.d, "keyId") || !has_string(sig.d, "sig") || !has_string(sig.d, "alg"))
		return fail("signature-format", "signature file is not valid");
	if (std::string(obs_data_get_string(sig.d, "alg")) != "ECDSA-P256-SHA256")
		return fail("signature-format", "unsupported signature algorithm");
	const std::string key_id = obs_data_get_string(sig.d, "keyId");
	for (const auto &r : p.revoked_key_ids)
		if (r == key_id)
			return fail("key-revoked", "signing key was revoked");
	const TrustedKey *key = nullptr;
	for (const auto &k : p.keys)
		if (k.id == key_id)
			key = &k;
	if (!key)
		return fail("untrusted-key", "signed by a key this build does not trust");
	if (!update_crypto::verify(key->public_b64, bytes.data(), bytes.size(), obs_data_get_string(sig.d, "sig")))
		return fail("bad-signature", "signature does not match the update information");

	// 2. fields of the signed manifest
	DataRef d(obs_data_create_from_json(bytes.c_str()));
	if (!d.d)
		return fail("malformed", "manifest is not valid JSON");
	DataRef file(nullptr);
	{
		obs_data_t *f = obs_data_get_obj(d.d, "file");
		file.d = f;
	}
	if (!file.d || !has_string(d.d, "version") || !has_string(d.d, "issuedAt") || !has_string(d.d, "expiresAt"))
		return fail("malformed", "manifest lacks required fields");
	m = Manifest{};
	m.key_id = key_id;
	m.product = obs_data_get_string(d.d, "productId");
	m.channel = obs_data_get_string(d.d, "channel");
	m.platform = obs_data_get_string(d.d, "platform");
	m.version = obs_data_get_string(d.d, "version");
	m.min_updatable_from = obs_data_get_string(d.d, "minUpdatableFrom");
	m.keyset_version = static_cast<int>(obs_data_get_int(d.d, "keysetVersion"));
	m.file_name = obs_data_get_string(file.d, "name");
	m.sha256 = obs_data_get_string(file.d, "sha256");
	m.size = static_cast<unsigned long long>(obs_data_get_int(file.d, "size"));
	if (obs_data_get_int(d.d, "schema") != 1)
		return fail("schema", "unknown manifest schema");
	if (m.product != p.product_id)
		return fail("wrong-product", "update is for another product");
	if (m.channel != p.channel)
		return fail("wrong-channel", "update is for another channel");
	if (m.platform != p.platform)
		return fail("wrong-platform", "update is for another platform");
	if (m.keyset_version < p.keyset_version)
		return fail("keyset-old", "update was signed against an older key set");
	if (!parse_iso_utc(obs_data_get_string(d.d, "issuedAt"), m.issued_at) ||
	    !parse_iso_utc(obs_data_get_string(d.d, "expiresAt"), m.expires_at))
		return fail("malformed", "dates are not valid");
	if (m.expires_at <= m.issued_at || m.expires_at - m.issued_at > p.max_validity)
		return fail("validity", "validity period is not allowed");
	if (p.now >= m.expires_at)
		return fail("expired", "update information has expired");
	if (m.issued_at > p.now + 24 * 3600)
		return fail("from-future", "update information is dated in the future");
	if (compare_version(m.version, p.current_version) == 2)
		return fail("malformed", "version is not valid");
	if (compare_version(m.version, p.current_version) <= 0)
		return fail("not-newer", "update is not newer than the installed version");
	if (!p.floor_version.empty() && (compare_version(m.version, p.floor_version) < 0 ||
					 (compare_version(m.version, p.floor_version) == 0 && m.issued_at < p.floor_issued_at)))
		return fail("replay", "update information is older than one already seen");
	if (p.floor_issued_at && m.issued_at < p.floor_issued_at)
		return fail("replay", "update information is older than one already seen");
	if (!m.min_updatable_from.empty()) {
		const int c = compare_version(p.current_version, m.min_updatable_from);
		if (c == 2)
			return fail("malformed", "minUpdatableFrom is not valid");
		if (c < 0)
			return fail("too-old", "installed version is too old for a direct update");
	}
	if (!valid_file_name(m.file_name))
		return fail("file-name", "installer file name is not allowed");
	if (m.sha256.size() != 64 || m.sha256.find_first_not_of("0123456789abcdef") != std::string::npos)
		return fail("hash-format", "installer hash is not valid");
	if (m.size == 0 || m.size > p.max_size)
		return fail("file-size", "installer size is not allowed");
	// notes: plain strings only, bounded
	if (obs_data_array_t *arr = obs_data_get_array(d.d, "notes")) {
		const size_t n = obs_data_array_count(arr);
		for (size_t i = 0; i < n && i < 50; ++i) {
			obs_data_t *it = obs_data_array_item(arr, i);
			std::string t = obs_data_get_string(it, "text");
			obs_data_release(it);
			if (t.size() > 500)
				t.resize(500);
			m.notes.push_back(t);
		}
		obs_data_array_release(arr);
	}
	return true;
}

int self_test()
{
	int failures = 0;
	auto check = [&](bool c, const char *what) {
		if (!c) {
			++failures;
			host_log::error("SELFTEST update_verify FAIL: %s", what);
		}
	};
	check(compare_version("0.1.1-dev", "0.1.0-dev") == 1, "newer patch");
	check(compare_version("0.1.0", "0.1.0-dev") == 1, "release newer than prerelease");
	check(compare_version("0.1.0-dev", "0.1.0-dev") == 0, "equal");
	check(compare_version("0.2.0-dev", "0.10.0-dev") == -1, "numeric not lexical");
	check(compare_version("abc", "0.1.0") == 2 && compare_version("1.2", "1.2.3") == 2 && compare_version("1.2.3-", "1.2.3") == 2,
	      "invalid versions");
	long long e1 = 0, e2 = 0;
	check(parse_iso_utc("2026-12-20T00:00:00Z", e1) && parse_iso_utc("2026-12-21T00:00:00Z", e2) && e2 - e1 == 86400,
	      "iso dates");
	check(!parse_iso_utc("2026-12-20 00:00:00", e1) && !parse_iso_utc("2026-13-20T00:00:00Z", e1), "iso dates strict");
	check(valid_file_name("setup-0.1.1-dev.exe") && !valid_file_name("..\\x.exe") && !valid_file_name("a/b.exe") &&
		      !valid_file_name("a b.exe") && !valid_file_name("x.msi") && !valid_file_name(".exe") && !valid_file_name("a..b.exe"),
	      "file names");
	check(valid_manifest_url("https://example.org/u/m.json", false) && !valid_manifest_url("http://example.org/m.json", true) &&
		      !valid_manifest_url("http://127.0.0.1:8/m.json", false) && valid_manifest_url("http://127.0.0.1:8/m.json", true) &&
		      !valid_manifest_url("https://user:pw@example.org/m.json", false) && !valid_manifest_url("https://e.org/m.json?x=1", false) &&
		      !valid_manifest_url("ftp://e.org/m.json", false) && !valid_manifest_url("https://e.org/a b", false) &&
		      !valid_manifest_url("http://127.0.0.1.evil.org/m.json", true),
	      "manifest urls");
	check(resolve_download_url("https://e.org/u/m.json", "s.exe", false) == "https://e.org/u/s.exe" &&
		      resolve_download_url("https://e.org:8443/m.json", "s.exe", false) == "https://e.org:8443/s.exe" &&
		      resolve_download_url("https://e.org/m.json", "../s.exe", false).empty(),
	      "resolve url");
	check(!valid_manifest_url("https://e.org", false) && !valid_manifest_url("https://e.org:8443", false) &&
		      !valid_manifest_url("https://e.org/dir/", false),
	      "URL without a file path refused");
	check(same_origin("https://e.org/a", "https://E.org:443/b") && !same_origin("https://e.org/a", "https://e.org:444/b") &&
		      !same_origin("https://e.org/a", "http://e.org/a"),
	      "same origin");
	check(json_has_duplicate_keys("{\"a\":1,\"a\":2}") && !json_has_duplicate_keys("{\"a\":1,\"b\":{\"a\":2}}") &&
		      json_has_duplicate_keys("{\"a\":1") && !json_has_duplicate_keys("{\"a\":\"x\\\"a\\\":1\"}"),
	      "duplicate keys");

	// forged-input matrix against a throw-away key
	std::string pub, priv, pub2, priv2;
	update_crypto::generate_keypair(pub, priv);
	update_crypto::generate_keypair(pub2, priv2);
	Policy p;
	p.product_id = "prod";
	p.channel = "dev";
	p.platform = "win-x64";
	p.current_version = "0.1.0-dev";
	p.now = 1800000000; // 2027-01-15
	p.keys = {{"k1", pub}};
	long long base = p.now - 3600;
	auto iso = [](long long t) {
		tm g;
		gmtime_s(&g, &t);
		char b[32];
		strftime(b, sizeof b, "%Y-%m-%dT%H:%M:%SZ", &g);
		return std::string(b);
	};
	auto make = [&](const std::string &version, long long issued, long long expires, const std::string &extra = "",
			const std::string &file_name = "s.exe", const std::string &channel = "dev") {
		return std::string("{\"schema\":1,\"productId\":\"prod\",\"channel\":\"") + channel +
		       "\",\"platform\":\"win-x64\",\"keysetVersion\":1,\"version\":\"" + version + "\",\"issuedAt\":\"" + iso(issued) +
		       "\",\"expiresAt\":\"" + iso(expires) + "\",\"minUpdatableFrom\":\"0.1.0-dev\"" + extra +
		       ",\"notes\":[{\"text\":\"n\"}],\"file\":{\"name\":\"" + file_name + "\",\"size\":10,\"sha256\":\"" +
		       std::string(64, 'a') + "\"}}";
	};
	auto sig_for = [&](const std::string &priv_key, const std::string &bytes, const std::string &key_id = "k1") {
		std::string s;
		update_crypto::sign(priv_key, bytes.data(), bytes.size(), s);
		return "{\"keyId\":\"" + key_id + "\",\"alg\":\"ECDSA-P256-SHA256\",\"sig\":\"" + s + "\"}";
	};
	Manifest m;
	std::string code, detail;
	auto expect = [&](const std::string &man, const std::string &sg, const Policy &pol, const char *want, const char *what) {
		code.clear();
		const bool ok = verify_manifest(man, sg, pol, m, code, detail);
		if (std::string(want).empty() ? !ok : (ok || code != want)) {
			++failures;
			host_log::error("SELFTEST update_verify FAIL: %s (got ok=%d code=%s)", what, ok ? 1 : 0, code.c_str());
		}
	};
	const std::string good = make("0.1.1-dev", base, base + 7 * 86400);
	expect(good, sig_for(priv, good), p, "", "valid manifest accepted");
	check(m.version == "0.1.1-dev" && m.file_name == "s.exe" && m.size == 10 && m.notes.size() == 1, "fields parsed");
	std::string tampered = good;
	tampered[tampered.find("0.1.1-dev")] = '9';
	expect(tampered, sig_for(priv, good), p, "bad-signature", "tampered manifest");
	expect(good, sig_for(priv2, good), p, "bad-signature", "signature by another key under a trusted id");
	expect(good, sig_for(priv2, good, "other"), p, "untrusted-key", "unknown key id");
	Policy rev = p;
	rev.revoked_key_ids = {"k1"};
	expect(good, sig_for(priv, good), rev, "key-revoked", "revoked key");
	// Key rotation: the spare key is built in beside the first one; a later build revokes the first and asks for
	// the newer key set.
	Policy two = p;
	two.keys = {{"k1", pub}, {"k2", pub2}};
	expect(good, sig_for(priv2, good, "k2"), two, "", "spare key accepted before the rotation");
	Policy rotated = two;
	rotated.revoked_key_ids = {"k1"};
	rotated.keyset_version = 2;
	std::string next = good;
	next.replace(next.find("\"keysetVersion\":1"), 17, "\"keysetVersion\":2");
	expect(next, sig_for(priv2, next, "k2"), rotated, "", "new key accepted after the rotation");
	expect(next, sig_for(priv, next), rotated, "key-revoked", "old key refused after the rotation");
	expect(good, sig_for(priv2, good, "k2"), rotated, "keyset-old", "older key set refused after the rotation");
	Policy none = p;
	none.keys.clear();
	expect(good, sig_for(priv, good), none, "untrusted-key", "release build without trusted keys rejects all");
	std::string badalg = sig_for(priv, good);
	badalg.replace(badalg.find("ECDSA-P256-SHA256"), 17, "ECDSA-P256-SHA1  ");
	expect(good, badalg, p, "signature-format", "unsupported algorithm");
	const std::string expired = make("0.1.1-dev", base - 10 * 86400, base - 86400);
	expect(expired, sig_for(priv, expired), p, "expired", "expired");
	const std::string longv = make("0.1.1-dev", base, base + 90 * 86400);
	expect(longv, sig_for(priv, longv), p, "validity", "validity too long");
	const std::string fut = make("0.1.1-dev", p.now + 3 * 86400, p.now + 5 * 86400);
	expect(fut, sig_for(priv, fut), p, "from-future", "issued in the future");
	const std::string same = make("0.1.0-dev", base, base + 86400);
	expect(same, sig_for(priv, same), p, "not-newer", "same version");
	const std::string older = make("0.0.9-dev", base, base + 86400);
	expect(older, sig_for(priv, older), p, "not-newer", "downgrade");
	Policy fl = p;
	fl.floor_version = "0.1.5-dev";
	fl.floor_issued_at = base;
	expect(good, sig_for(priv, good), fl, "replay", "older than the highest version seen");
	const std::string wc = make("0.1.1-dev", base, base + 86400, "", "s.exe", "stable");
	expect(wc, sig_for(priv, wc), p, "wrong-channel", "other channel");
	const std::string bn = make("0.1.1-dev", base, base + 86400, "", "..\\\\evil.exe");
	expect(bn, sig_for(priv, bn), p, "file-name", "path in file name");
	const std::string dup = make("0.1.1-dev", base, base + 86400, ",\"version\":\"9.9.9\"");
	expect(dup, sig_for(priv, dup), p, "malformed", "duplicate key");
	Policy old = p;
	old.current_version = "0.0.1-dev";
	expect(good, sig_for(priv, good), old, "too-old", "installed version below minUpdatableFrom");
	expect("", "", p, "size", "empty input");
	expect("{", sig_for(priv, "{"), p, "malformed", "truncated JSON");
	host_log::info("SELFTEST update_verify: %d failure(s)", failures);
	return failures;
}

} // namespace update_verify
