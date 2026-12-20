#pragma once
// Phase 8 (O-16): external widget URLs (Browser Source / Browser Dock) often carry an access token
// in the path, the query or the fragment. Such a URL is a credential. This module finds the parts that
// look secret and replaces only those parts, so that a normal helper URL stays unchanged.
//
// Web analogy: like stripping `?access_token=...` and `Authorization` values before pasting a request
// into a bug report -- the rest of the request is left alone.
#include <string>

struct obs_data;
typedef struct obs_data obs_data_t;

namespace url_redact {

inline constexpr const char *kMarker = "REDACTED";

// Returns `url` with user:pass@, secret-looking query/fragment values and opaque long path segments
// replaced by kMarker. Non-http(s) URLs (file:// etc.) are returned unchanged. `changed` tells whether
// anything was replaced.
std::string redact(const std::string &url, bool &changed);

// Walks an exported scene-collection document (`sources[].settings.url` of browser sources) and redacts
// each URL in place. The document must be a private copy (never the cached store document).
// Returns the number of sources that were changed.
int redact_collection(obs_data_t *collection);

int self_test();

} // namespace url_redact
