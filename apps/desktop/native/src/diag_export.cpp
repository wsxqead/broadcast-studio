#include "diag_export.hpp"

#include <windows.h>
#include <lmcons.h>

#include <algorithm>
#include <fstream>
#include <regex>

namespace diag_export {
namespace {

constexpr std::streamoff kMaxLog = 2 * 1024 * 1024; // the end of each log

std::string narrow(const wchar_t *w)
{
	const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
	std::string s(n > 1 ? static_cast<size_t>(n - 1) : 0, '\0');
	if (n > 1)
		WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
	return s;
}

// Every case and either slash direction.
void replace_all(std::string &text, std::string what, const std::string &with)
{
	if (what.size() < 3)
		return; // too short to tell apart from ordinary text
	const auto fold = [](std::string s) {
		for (char &c : s)
			c = c == '\\' ? '/' : (c >= 'A' && c <= 'Z') ? static_cast<char>(c + 32) : c;
		return s;
	};
	what = fold(what);
	std::string folded = fold(text);
	for (size_t at = folded.find(what); at != std::string::npos; at = folded.find(what, at + with.size())) {
		text.replace(at, what.size(), with);
		folded.replace(at, what.size(), fold(with));
	}
}

std::string tail(const std::filesystem::path &file)
{
	std::ifstream in(file, std::ios::binary);
	if (!in)
		return "(없음)\n";
	in.seekg(0, std::ios::end);
	const std::streamoff size = in.tellg();
	in.seekg(std::max<std::streamoff>(0, size - kMaxLog));
	std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
	if (size > kMaxLog) // the cut line could be half an address that no rule recognises any more
		text.erase(0, text.find('\n') == std::string::npos ? text.size() : text.find('\n') + 1);
	return text;
}

} // namespace

std::string redact(std::string text, const std::string &profile_dir, const std::string &user,
		   const std::string &computer)
{
	replace_all(text, profile_dir, "%USERPROFILE%");
	replace_all(text, computer, "(computer)");
	replace_all(text, user, "(user)");
	// Line by line: std::regex can run out of stack on very long input.
	static const std::regex url(R"(\b([A-Za-z][A-Za-z0-9+.\-]{1,15})://[^\s"'<>]+)");
	static const std::regex mail(R"([A-Za-z0-9._%+\-]{1,64}@[A-Za-z0-9.\-]{1,190}\.[A-Za-z]{2,24})");
	static const std::regex ip(R"(\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)(?:\d{1,3}\.){3}\d{1,3}\b)");
	// api_key=, access_token:, clientSecret=, "Authorization: Bearer x" ...
	static const std::regex secret(
		R"(([A-Za-z0-9_\-]*(?:key|password|passwd|token|secret|authorization))(["']?\s*[=:]\s*["']?)((?:bearer|basic)\s+)?[^\s,;&}"']+)",
		std::regex::icase);
	static const std::regex home(R"(([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"'<>|]+)", std::regex::icase); // other accounts
	std::string out;
	out.reserve(text.size());
	for (size_t start = 0; start < text.size();) {
		size_t end = text.find('\n', start);
		end = end == std::string::npos ? text.size() : end + 1;
		std::string line = text.substr(start, end - start);
		start = end;
		if (line.size() > 4000)
			line = line.substr(0, 4000) + " (잘림)\n";
		line = std::regex_replace(line, url, "$1://REDACTED");
		line = std::regex_replace(line, mail, "(email)");
		line = std::regex_replace(line, ip, "(ip)");
		line = std::regex_replace(line, secret, "$1$2$3REDACTED");
		line = std::regex_replace(line, home, "$1(user)");
		out += line;
	}
	return out;
}

bool write(const std::filesystem::path &file, const std::filesystem::path &log_file, const std::string &facts)
{
	wchar_t user[UNLEN + 1] = L"", computer[MAX_COMPUTERNAME_LENGTH + 1] = L"";
	DWORD n = UNLEN + 1, m = MAX_COMPUTERNAME_LENGTH + 1;
	GetUserNameW(user, &n);
	GetComputerNameW(computer, &m);
	wchar_t profile[MAX_PATH] = L"";
	if (GetEnvironmentVariableW(L"USERPROFILE", profile, MAX_PATH) >= MAX_PATH)
		profile[0] = L'\0';
	std::filesystem::path previous = log_file;
	previous += L".prev";
	std::string text = facts + "\n===== 현재 실행 로그 =====\n" + tail(log_file) + "\n===== 이전 실행 로그 =====\n" +
			   tail(previous);
	text = redact(std::move(text), narrow(profile), narrow(user), narrow(computer));
	std::ofstream out(file, std::ios::binary | std::ios::trunc);
	out << "\xEF\xBB\xBF" << text;
	out.close();
	return out.good();
}

} // namespace diag_export
