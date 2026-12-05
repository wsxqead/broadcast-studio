#pragma once

// UI <-> native message protocol, version 1 (contract: apps/desktop/protocol/protocol.json).
//
//   request  {"v":1,"type":"req","id":7,"cmd":"output.start","params":{"id":"A"}}
//   response {"v":1,"type":"res","id":7,"ok":true,"result":{...}}
//            {"v":1,"type":"res","id":7,"ok":false,"error":{"code":"invalid_params","message":"..."}}
//   event    {"v":1,"type":"evt","event":"output.stateChanged","seq":42,"data":{...}}
//
// A response only says whether the command was accepted. The resulting
// engine state always arrives later as an event (the UI never shows success
// just because it sent a request).
//
// JSON is handled with libobs' obs_data (already a dependency): no extra
// JSON library is added to the native host.

#include <obs.hpp>

#include <cstdint>
#include <string>
#include <vector>

namespace protocol {

constexpr int kVersion = 1;

// Every command and event the native side implements. Checked against
// protocol.json by --selftest (and the UI checks its own list in npm test).
const std::vector<std::string> &commands();
const std::vector<std::string> &events();

struct Request {
	int64_t id = -1;
	std::string cmd;
	OBSDataAutoRelease params; // never null after a successful parse
};

struct Error {
	std::string code;
	std::string message;
};

// Parses and validates the envelope. On failure fills `error` and, when the
// id could be read, `request.id` (so the error can be answered).
bool parse_request(const char *json, Request &request, Error &error);

std::string make_response(int64_t id, obs_data_t *result);
std::string make_error(int64_t id, const Error &error);
std::string make_event(const char *event, uint64_t seq, obs_data_t *data);

// Parameter helpers: return false (and fill `error`) if the key is missing or
// has the wrong JSON type.
bool get_string(obs_data_t *params, const char *key, std::string &out, Error &error, size_t max_len = 64);
bool get_bool(obs_data_t *params, const char *key, bool &out, Error &error);
bool get_number(obs_data_t *params, const char *key, double &out, Error &error);
bool get_int(obs_data_t *params, const char *key, int64_t &out, Error &error);
// JSON object parameter. optional=true: a missing key gives a null `out`.
bool get_object(obs_data_t *params, const char *key, OBSDataAutoRelease &out, Error &error, bool optional = false);

// Optional list of rectangles [{x,y,width,height}, ...] (finite numbers,
// width/height >= 0). A missing key is an empty list; more than max_count
// items, a non-array or a malformed item is invalid_params.
struct RectF {
	double x, y, width, height;
};
bool get_rects(obs_data_t *params, const char *key, std::vector<RectF> &out, Error &error, size_t max_count = 16);

// Self-test of parsing/validation and of the command/event lists against
// protocol.json. Returns the number of failures (0 = pass) and logs details.
int self_test(const std::string &protocol_json_path);

} // namespace protocol
