#pragma once
// Phase 7 (D-76): the only crypto the update system uses: SHA-256 and ECDSA P-256 through Windows CNG
// (bcrypt.dll). No third-party crypto library. Shared by the host (verify) and the release tool (sign).
// Web analogy: a JWT with alg=ES256, except the signature is detached and the "payload" is the exact manifest bytes.
#include <string>
#include <vector>

namespace update_crypto {

std::string base64_encode(const std::vector<unsigned char> &in);
bool base64_decode(const std::string &in, std::vector<unsigned char> &out); // strict: rejects any non-base64 character

bool sha256(const void *data, size_t size, std::vector<unsigned char> &out);
std::string hex(const std::vector<unsigned char> &in);
// Streams the file; `size` receives its length. Empty string on failure.
std::string sha256_file_hex(const std::wstring &path, unsigned long long *size = nullptr);
// Same, but over a handle the caller already holds (the handle's position is rewound first).
std::string sha256_handle_hex(void *file_handle, unsigned long long *size = nullptr);

// Key pair as base64 of the CNG blobs (BCRYPT_ECCPUBLIC_BLOB / BCRYPT_ECCPRIVATE_BLOB).
bool generate_keypair(std::string &public_b64, std::string &private_b64);
// Signature = 64 bytes r||s (IEEE P1363), base64.
bool sign(const std::string &private_b64, const void *data, size_t size, std::string &signature_b64);
// true only for a well-formed key, a well-formed 64-byte signature and a matching digest.
bool verify(const std::string &public_b64, const void *data, size_t size, const std::string &signature_b64);

int self_test();

} // namespace update_crypto
