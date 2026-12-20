// bs-release-tool: key generation and signing for the update system (Phase 7, D-76). Console tool, not shipped.
//   keygen <private-key-file> <public-key-file>   (refuses to overwrite)
//   sign   <private-key-file> <key-id> <manifest-file> <signature-out>
//   verify <public-key-b64-or-file> <manifest-file> <signature-file-or-json>
//   sha256 <file>
// The private key file is written once; keep it OUT of the repository (see docs/35).
#include "update_crypto.hpp"

#include <windows.h>

#include <cstdio>
#include <fstream>
#include <sstream>
#include <string>

namespace {
bool read_all(const char *path, std::string &out)
{
	std::ifstream f(path, std::ios::binary);
	if (!f)
		return false;
	std::ostringstream ss;
	ss << f.rdbuf();
	out = ss.str();
	return true;
}
std::string trim(std::string s)
{
	while (!s.empty() && (s.back() == '\n' || s.back() == '\r' || s.back() == ' '))
		s.pop_back();
	return s;
}
std::string json_field(const std::string &j, const std::string &k)
{
	const auto p = j.find("\"" + k + "\"");
	if (p == std::string::npos)
		return {};
	const auto q1 = j.find('"', j.find(':', p) + 1);
	const auto q2 = j.find('"', q1 + 1);
	return q1 == std::string::npos || q2 == std::string::npos ? std::string() : j.substr(q1 + 1, q2 - q1 - 1);
}
} // namespace

int main(int argc, char **argv)
{
	if (argc >= 2 && std::string(argv[1]) == "keygen" && argc == 4) {
		DWORD attr = GetFileAttributesA(argv[2]);
		if (attr != INVALID_FILE_ATTRIBUTES) {
			fprintf(stderr, "refusing to overwrite %s\n", argv[2]);
			return 2;
		}
		std::string pub, priv;
		if (!update_crypto::generate_keypair(pub, priv))
			return 1;
		std::ofstream(argv[2], std::ios::binary) << priv << "\n";
		std::ofstream(argv[3], std::ios::binary) << pub << "\n";
		printf("public key: %s\n", pub.c_str()); // the public half is meant to be shared
		return 0;
	}
	if (argc >= 2 && std::string(argv[1]) == "sign" && argc == 6) {
		std::string priv, man;
		if (!read_all(argv[2], priv) || !read_all(argv[4], man))
			return 1;
		std::string sig;
		if (!update_crypto::sign(trim(priv), man.data(), man.size(), sig))
			return 1;
		std::ofstream(argv[5], std::ios::binary) << "{\"keyId\":\"" << argv[3] << "\",\"alg\":\"ECDSA-P256-SHA256\",\"sig\":\"" << sig << "\"}";
		return 0;
	}
	if (argc >= 2 && std::string(argv[1]) == "verify" && argc == 5) {
		std::string pub = argv[2], man, sg;
		std::string fromfile;
		if (read_all(argv[2], fromfile))
			pub = trim(fromfile);
		if (!read_all(argv[3], man) || !read_all(argv[4], sg))
			return 1;
		const bool ok = update_crypto::verify(pub, man.data(), man.size(), json_field(sg, "sig"));
		printf("%s\n", ok ? "signature OK" : "signature INVALID");
		return ok ? 0 : 3;
	}
	if (argc >= 2 && std::string(argv[1]) == "sha256" && argc == 3) {
		wchar_t w[MAX_PATH];
		MultiByteToWideChar(CP_UTF8, 0, argv[2], -1, w, MAX_PATH);
		unsigned long long n = 0;
		const std::string h = update_crypto::sha256_file_hex(w, &n);
		if (h.empty())
			return 1;
		printf("%s %llu\n", h.c_str(), n);
		return 0;
	}
	fprintf(stderr, "usage: bs-release-tool keygen|sign|verify|sha256 ...\n");
	return 64;
}
