#include "url_redact.hpp"

#include <obs.h>
#include "host_log.hpp"

#include <obs.hpp>

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <vector>

namespace url_redact {
namespace {

std::string lower(std::string s)
{
	std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	return s;
}

// Parameter names whose value is treated as secret. Long words match as a substring, short words
// (which would also hit "design", "keyboard", "zipcode") only match the whole name.
bool secret_key(const std::string &key)
{
	static const char *const words[] = {"token", "secret", "passw", "apikey", "api_key", "api-key", "signature",
					    "session", "bearer", "credential", "private", "access", "auth",
					    "passphrase"};
	static const char *const exact[] = {"key", "sig", "code", "sid", "otp", "pwd", "jwt", "ticket", "pass",
					    "streamid"};
	const std::string k = lower(key);
	for (const char *w : words)
		if (k.find(w) != std::string::npos)
			return true;
	for (const char *w : exact)
		if (k == w)
			return true;
	return false;
}

// A long run of URL-safe characters that mixes letters and digits is an identifier/token, not a word.
bool opaque_token(const std::string &s)
{
	if (s.size() < 24)
		return false;
	bool digit = false, alpha = false;
	for (unsigned char c : s) {
		if (std::isdigit(c))
			digit = true;
		else if (std::isalpha(c))
			alpha = true;
		else if (c != '_' && c != '-' && c != '.' && c != '~' && c != '%' && c != '=')
			return false;
	}
	return digit && alpha;
}

// "a=1&token=x" -> secret values replaced.
std::string redact_params(const std::string &s, bool &changed)
{
	std::string out;
	size_t pos = 0;
	while (pos <= s.size()) {
		size_t amp = s.find('&', pos);
		const std::string part = s.substr(pos, amp == std::string::npos ? std::string::npos : amp - pos);
		const size_t eq = part.find('=');
		if (eq != std::string::npos) {
			const std::string key = part.substr(0, eq), val = part.substr(eq + 1);
			if (!val.empty() && (secret_key(key) || opaque_token(val))) {
				out += key + "=" + kMarker;
				changed = true;
			} else {
				out += part;
			}
		} else {
			out += part;
		}
		if (amp == std::string::npos)
			break;
		out += '&';
		pos = amp + 1;
	}
	return out;
}

} // namespace

std::string redact(const std::string &url, bool &changed)
{
	changed = false;
	const std::string lo = lower(url);
	const size_t mark = lo.find("://");
	if (mark == std::string::npos || mark == 0 || !std::isalpha(static_cast<unsigned char>(lo[0])) ||
	    lo.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789+.-") != mark || lo.compare(0, mark, "file") == 0)
		return url;
	const size_t scheme_len = mark + 3;

	const size_t auth_end = url.find_first_of("/?#", scheme_len);
	std::string authority = url.substr(scheme_len, auth_end == std::string::npos ? std::string::npos : auth_end - scheme_len);
	const size_t at = authority.rfind('@');
	if (at != std::string::npos) {
		authority = std::string(kMarker) + "@" + authority.substr(at + 1);
		changed = true;
	}
	std::string rest = auth_end == std::string::npos ? "" : url.substr(auth_end);

	std::string frag;
	bool has_frag = false;
	if (const size_t h = rest.find('#'); h != std::string::npos) {
		frag = rest.substr(h + 1);
		rest.erase(h);
		has_frag = true;
	}
	std::string query;
	bool has_query = false;
	if (const size_t q = rest.find('?'); q != std::string::npos) {
		query = rest.substr(q + 1);
		rest.erase(q);
		has_query = true;
	}

	// Path: replace opaque segments.
	std::string path;
	size_t pos = 0;
	while (pos <= rest.size()) {
		size_t sl = rest.find('/', pos);
		std::string seg = rest.substr(pos, sl == std::string::npos ? std::string::npos : sl - pos);
		if (opaque_token(seg)) {
			seg = kMarker;
			changed = true;
		}
		path += seg;
		if (sl == std::string::npos)
			break;
		path += '/';
		pos = sl + 1;
	}

	std::string out = url.substr(0, scheme_len) + authority + path;
	if (has_query)
		out += "?" + redact_params(query, changed);
	if (has_frag) {
		if (frag.find('=') != std::string::npos) {
			frag = redact_params(frag, changed);
		} else if (opaque_token(frag)) {
			frag = kMarker;
			changed = true;
		}
		out += "#" + frag;
	}
	return changed ? out : url;
}

int redact_collection(obs_data_t *collection)
{
	// Any text value that is an address, in sources, filters, transitions: a media input or a plugin setting
	// carries credentials as well as a widget page does. Shown text and CSS are left alone.
	int n = 0;
	std::vector<std::pair<std::string, std::string>> replaced;
	for (obs_data_item_t *item = obs_data_first(collection); item; obs_data_item_next(&item)) {
		const obs_data_type type = obs_data_item_gettype(item);
		const std::string name = obs_data_item_get_name(item);
		if (type == OBS_DATA_STRING && name != "text" && name != "css") {
			bool changed = false;
			std::string value = obs_data_item_get_string(item);
			value.erase(0, value.find_first_not_of(" \t\r\n"));
			std::string red = redact(value, changed);
			// "example.com/w?token=...", typed without a scheme, carries its secret all the same.
			if (name == "url" && value.find("://") == std::string::npos && value.rfind("about:", 0) != 0) {
				red = redact("http://" + value, changed);
				red.erase(0, 7);
			}
			// A plugin's own password or token setting is not an address but is as secret.
			const std::string lname = lower(name);
			for (const char *word : {"password", "passwd", "secret", "token", "apikey", "api_key"})
				if (!value.empty() && lname.find(word) != std::string::npos) {
					red = kMarker;
					changed = true;
				}
			if (changed)
				replaced.emplace_back(name, red);
		} else if (type == OBS_DATA_OBJECT) {
			OBSDataAutoRelease child = obs_data_item_get_obj(item);
			n += redact_collection(child);
		} else if (type == OBS_DATA_ARRAY) {
			OBSDataArrayAutoRelease array = obs_data_item_get_array(item);
			for (size_t i = 0; i < obs_data_array_count(array); i++) {
				OBSDataAutoRelease entry = obs_data_array_item(array, i);
				n += redact_collection(entry);
			}
		}
	}
	for (const auto &r : replaced)
		obs_data_set_string(collection, r.first.c_str(), r.second.c_str());
	return n + static_cast<int>(replaced.size());
}

int self_test()
{
	int failures = 0;
	const auto expect = [&](const char *name, const std::string &in, const std::string &want) {
		bool ch = false;
		const std::string got = redact(in, ch);
		if (got != want || ch != (in != want)) {
			std::fprintf(stderr, "url_redact FAIL %s\n", name);
			failures++;
		}
	};
	expect("plain", "https://example.invalid/widget?theme=dark&size=3", "https://example.invalid/widget?theme=dark&size=3");
	expect("local file", "file:///C:/overlay/index.html?token=abc", "file:///C:/overlay/index.html?token=abc");
	expect("query token", "https://example.invalid/w?token=abc123&theme=dark", "https://example.invalid/w?token=REDACTED&theme=dark");
	expect("api key case", "https://example.invalid/w?ApiKey=zzz", "https://example.invalid/w?ApiKey=REDACTED");
	expect("userinfo", "https://user:pw@example.invalid/w", "https://REDACTED@example.invalid/w");
	expect("path token", "https://example.invalid/overlay/a1b2c3d4e5f6a7b8c9d0e1f2a3b4/chat",
	       "https://example.invalid/overlay/REDACTED/chat");
	expect("long word path", "https://example.invalid/internationalization-and-localization-guide", "https://example.invalid/internationalization-and-localization-guide");
	expect("fragment params", "https://example.invalid/w#access_token=xyz&x=1", "https://example.invalid/w#access_token=REDACTED&x=1");
	expect("fragment opaque", "https://example.invalid/w#a1b2c3d4e5f6a7b8c9d0e1f2a3b4", "https://example.invalid/w#REDACTED");
	expect("empty value kept", "https://example.invalid/w?token=", "https://example.invalid/w?token=");
	expect("host only", "https://example.invalid", "https://example.invalid");
	// A whole collection: every address in it, whatever holds it; shown text is not one.
	{
		OBSDataAutoRelease doc = obs_data_create_from_json(
			R"({"sources":[{"type":"browser_source","settings":{"url":"https://example.invalid/w?token=a"}},)"
			R"({"type":"ffmpeg_source","settings":{"input":"rtsp://u:p@example.invalid/cam"},)"
			R"("filters":[{"settings":{"path":"srt://example.invalid:9000?passphrase=c"}}]},)"
			R"({"type":"browser_source","settings":{"url":"example.invalid/w?token=e"}},)"
			R"({"type":"text_gdiplus","settings":{"text":"https://example.invalid/w?token=d"}}]})");
		const int n = redact_collection(doc);
		const std::string json = obs_data_get_json(doc);
		const auto has = [&](const char *part) { return json.find(part) != std::string::npos; };
		if (n != 4 || has("token=e") || has("token=a") || has("u:p@") || has("passphrase=c") || !has("token=d")) {
			std::fprintf(stderr, "url_redact FAIL collection (%d)\n", n);
			failures++;
		}
	}
	// libobs/obs-browser log lines: only scheme://host survives
	const auto log_expect = [&](const char *in, const char *want) {
		const std::string got = host_log::origin_only(in);
		if (got != want) {
			std::fprintf(stderr, "origin_only FAIL: %s -> %s\n", in, got.c_str());
			failures++;
		}
	};
	log_expect("no url here, http is a word", "no url here, http is a word");
	log_expect("JS error source: https://u:p@example.invalid:8443/overlay/abc?token=1#x line 3",
		   "JS error source: https://example.invalid:8443/... line 3");
	log_expect("a http://127.0.0.1:5173/ b", "a http://127.0.0.1:5173/... b");
	log_expect("two https://a.invalid/x?k=1 and (http://b.invalid)", "two https://a.invalid/... and (http://b.invalid)");
	return failures;
}

} // namespace url_redact
