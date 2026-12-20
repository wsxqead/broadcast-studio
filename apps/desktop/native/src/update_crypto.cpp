#include "update_crypto.hpp"

#ifndef BS_RELEASE_TOOL
#include "host_log.hpp"
#endif

#include <windows.h>

#include <bcrypt.h>

#include <cstring>
#include <memory>

namespace update_crypto {

namespace {

bool ok(NTSTATUS s) { return s >= 0; }

struct AlgHandle {
	BCRYPT_ALG_HANDLE h = nullptr;
	~AlgHandle()
	{
		if (h)
			BCryptCloseAlgorithmProvider(h, 0);
	}
};
struct KeyHandle {
	BCRYPT_KEY_HANDLE h = nullptr;
	~KeyHandle()
	{
		if (h)
			BCryptDestroyKey(h);
	}
};
struct FileHandle {
	HANDLE h = INVALID_HANDLE_VALUE;
	~FileHandle()
	{
		if (h != INVALID_HANDLE_VALUE)
			CloseHandle(h);
	}
};

const char kB64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

bool hash_stream(HANDLE file, unsigned long long *size, std::vector<unsigned char> &out)
{
	AlgHandle alg;
	if (!ok(BCryptOpenAlgorithmProvider(&alg.h, BCRYPT_SHA256_ALGORITHM, nullptr, 0)))
		return false;
	BCRYPT_HASH_HANDLE hash = nullptr;
	if (!ok(BCryptCreateHash(alg.h, &hash, nullptr, 0, nullptr, 0, 0)))
		return false;
	std::vector<unsigned char> buf(1 << 20);
	unsigned long long total = 0;
	bool good = true;
	for (;;) {
		DWORD got = 0;
		if (!ReadFile(file, buf.data(), static_cast<DWORD>(buf.size()), &got, nullptr)) {
			good = false;
			break;
		}
		if (got == 0)
			break;
		total += got;
		if (!ok(BCryptHashData(hash, buf.data(), got, 0))) {
			good = false;
			break;
		}
	}
	out.assign(32, 0);
	if (good)
		good = ok(BCryptFinishHash(hash, out.data(), 32, 0));
	BCryptDestroyHash(hash);
	if (size)
		*size = total;
	return good;
}

bool import_public(const std::string &b64, KeyHandle &key, AlgHandle &alg)
{
	std::vector<unsigned char> blob;
	if (!base64_decode(b64, blob) || blob.size() != sizeof(BCRYPT_ECCKEY_BLOB) + 64)
		return false;
	const auto *hdr = reinterpret_cast<const BCRYPT_ECCKEY_BLOB *>(blob.data());
	if (hdr->dwMagic != BCRYPT_ECDSA_PUBLIC_P256_MAGIC || hdr->cbKey != 32)
		return false;
	if (!ok(BCryptOpenAlgorithmProvider(&alg.h, BCRYPT_ECDSA_P256_ALGORITHM, nullptr, 0)))
		return false;
	return ok(BCryptImportKeyPair(alg.h, nullptr, BCRYPT_ECCPUBLIC_BLOB, &key.h, blob.data(),
				      static_cast<ULONG>(blob.size()), 0));
}

} // namespace

std::string base64_encode(const std::vector<unsigned char> &in)
{
	std::string out;
	size_t i = 0;
	for (; i + 2 < in.size(); i += 3) {
		const unsigned v = (in[i] << 16) | (in[i + 1] << 8) | in[i + 2];
		out += kB64[v >> 18];
		out += kB64[(v >> 12) & 63];
		out += kB64[(v >> 6) & 63];
		out += kB64[v & 63];
	}
	if (i + 1 == in.size()) {
		const unsigned v = in[i] << 16;
		out += kB64[v >> 18];
		out += kB64[(v >> 12) & 63];
		out += "==";
	} else if (i + 2 == in.size()) {
		const unsigned v = (in[i] << 16) | (in[i + 1] << 8);
		out += kB64[v >> 18];
		out += kB64[(v >> 12) & 63];
		out += kB64[(v >> 6) & 63];
		out += '=';
	}
	return out;
}

bool base64_decode(const std::string &in, std::vector<unsigned char> &out)
{
	out.clear();
	if (in.empty() || in.size() % 4 != 0)
		return false;
	auto val = [](char c) -> int {
		const char *p = strchr(kB64, c);
		return (c && p) ? static_cast<int>(p - kB64) : -1;
	};
	for (size_t i = 0; i < in.size(); i += 4) {
		int v[4];
		int pad = 0;
		for (int k = 0; k < 4; ++k) {
			const char c = in[i + k];
			if (c == '=') {
				// padding only in the last two positions of the last quad
				if (i + 4 != in.size() || k < 2)
					return false;
				v[k] = 0;
				++pad;
			} else {
				if (pad)
					return false;
				v[k] = val(c);
				if (v[k] < 0)
					return false;
			}
		}
		const unsigned n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
		out.push_back(static_cast<unsigned char>(n >> 16));
		if (pad < 2)
			out.push_back(static_cast<unsigned char>((n >> 8) & 255));
		if (pad < 1)
			out.push_back(static_cast<unsigned char>(n & 255));
	}
	return true;
}

bool sha256(const void *data, size_t size, std::vector<unsigned char> &out)
{
	AlgHandle alg;
	if (!ok(BCryptOpenAlgorithmProvider(&alg.h, BCRYPT_SHA256_ALGORITHM, nullptr, 0)))
		return false;
	out.assign(32, 0);
	return ok(BCryptHash(alg.h, nullptr, 0, static_cast<PUCHAR>(const_cast<void *>(data)), static_cast<ULONG>(size),
			     out.data(), 32));
}

std::string hex(const std::vector<unsigned char> &in)
{
	static const char d[] = "0123456789abcdef";
	std::string s;
	for (unsigned char c : in) {
		s += d[c >> 4];
		s += d[c & 15];
	}
	return s;
}

std::string sha256_handle_hex(void *file_handle, unsigned long long *size)
{
	LARGE_INTEGER zero{};
	if (!SetFilePointerEx(file_handle, zero, nullptr, FILE_BEGIN))
		return {};
	std::vector<unsigned char> d;
	return hash_stream(file_handle, size, d) ? hex(d) : std::string();
}

std::string sha256_file_hex(const std::wstring &path, unsigned long long *size)
{
	FileHandle f;
	f.h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL,
			  nullptr);
	if (f.h == INVALID_HANDLE_VALUE)
		return {};
	return sha256_handle_hex(f.h, size);
}

bool generate_keypair(std::string &public_b64, std::string &private_b64)
{
	AlgHandle alg;
	KeyHandle key;
	if (!ok(BCryptOpenAlgorithmProvider(&alg.h, BCRYPT_ECDSA_P256_ALGORITHM, nullptr, 0)) ||
	    !ok(BCryptGenerateKeyPair(alg.h, &key.h, 256, 0)) || !ok(BCryptFinalizeKeyPair(key.h, 0)))
		return false;
	auto export_blob = [&](const wchar_t *type, std::string &dst) {
		ULONG n = 0;
		if (!ok(BCryptExportKey(key.h, nullptr, type, nullptr, 0, &n, 0)))
			return false;
		std::vector<unsigned char> b(n);
		if (!ok(BCryptExportKey(key.h, nullptr, type, b.data(), n, &n, 0)))
			return false;
		b.resize(n);
		dst = base64_encode(b);
		return true;
	};
	return export_blob(BCRYPT_ECCPUBLIC_BLOB, public_b64) && export_blob(BCRYPT_ECCPRIVATE_BLOB, private_b64);
}

bool sign(const std::string &private_b64, const void *data, size_t size, std::string &signature_b64)
{
	std::vector<unsigned char> blob;
	if (!base64_decode(private_b64, blob) || blob.size() != sizeof(BCRYPT_ECCKEY_BLOB) + 96)
		return false;
	AlgHandle alg;
	KeyHandle key;
	if (!ok(BCryptOpenAlgorithmProvider(&alg.h, BCRYPT_ECDSA_P256_ALGORITHM, nullptr, 0)) ||
	    !ok(BCryptImportKeyPair(alg.h, nullptr, BCRYPT_ECCPRIVATE_BLOB, &key.h, blob.data(),
				    static_cast<ULONG>(blob.size()), 0)))
		return false;
	std::vector<unsigned char> digest;
	if (!sha256(data, size, digest))
		return false;
	std::vector<unsigned char> sig(64);
	ULONG got = 0;
	if (!ok(BCryptSignHash(key.h, nullptr, digest.data(), 32, sig.data(), 64, &got, 0)) || got != 64)
		return false;
	signature_b64 = base64_encode(sig);
	return true;
}

bool verify(const std::string &public_b64, const void *data, size_t size, const std::string &signature_b64)
{
	std::vector<unsigned char> sig;
	if (!base64_decode(signature_b64, sig) || sig.size() != 64)
		return false;
	AlgHandle alg;
	KeyHandle key;
	if (!import_public(public_b64, key, alg))
		return false;
	std::vector<unsigned char> digest;
	if (!sha256(data, size, digest))
		return false;
	return BCryptVerifySignature(key.h, nullptr, digest.data(), 32, sig.data(), 64, 0) == 0; // STATUS_SUCCESS only
}

#ifdef BS_RELEASE_TOOL
int self_test() { return 0; }
#else
int self_test()
{
	int failures = 0;
	auto check = [&](bool c, const char *what) {
		if (!c) {
			++failures;
			host_log::error("SELFTEST update_crypto FAIL: %s", what);
		}
	};
	// known SHA-256 vector ("abc")
	std::vector<unsigned char> d;
	check(sha256("abc", 3, d) && hex(d) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
	      "sha256 abc");
	std::vector<unsigned char> b;
	check(base64_decode("TWFu", b) && b.size() == 3 && base64_encode(b) == "TWFu", "base64 roundtrip");
	check(!base64_decode("TWF", b) && !base64_decode("TW=u", b) && !base64_decode("TWF*", b), "base64 strict");
	std::string pub, priv, sig;
	check(generate_keypair(pub, priv), "keypair");
	const std::string msg = "manifest bytes";
	check(sign(priv, msg.data(), msg.size(), sig), "sign");
	check(verify(pub, msg.data(), msg.size(), sig), "verify ok");
	std::string tampered = msg;
	tampered[0] ^= 1;
	check(!verify(pub, tampered.data(), tampered.size(), sig), "verify rejects tampered data");
	std::string pub2, priv2;
	check(generate_keypair(pub2, priv2) && !verify(pub2, msg.data(), msg.size(), sig), "verify rejects other key");
	std::vector<unsigned char> sb;
	base64_decode(sig, sb);
	sb[10] ^= 0x40;
	check(!verify(pub, msg.data(), msg.size(), base64_encode(sb)), "verify rejects damaged signature");
	check(!verify(pub, msg.data(), msg.size(), "") && !verify("", msg.data(), msg.size(), sig) &&
		      !verify(pub, msg.data(), msg.size(), base64_encode(std::vector<unsigned char>(63, 1))),
	      "verify rejects malformed input");
	host_log::info("SELFTEST update_crypto: %d failure(s)", failures);
	return failures;
}
#endif

} // namespace update_crypto
