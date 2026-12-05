#pragma once

// Local settings files (docs/26 §3, §6; D-46). One JSON file per entity:
//   <root>/app.json
//   <root>/profiles/<id>.json, scene-collections/, presets/stream|recording|audio/, workspaces/
//   <root>/backup/   previous versions, pre-migration originals, deleted entities
//   <root>/corrupt/  files that could not be read (kept, never overwritten)
// Only the native host touches these files; the UI goes through protocol
// commands. Main thread only. Values here never contain stream keys
// (those live in the Windows Credential Manager, credential_store.hpp).

#include <obs.hpp>

#include <filesystem>
#include <map>
#include <string>
#include <vector>

class SettingsStore {
public:
	static constexpr int kVersion = 1; // current schema version of every kind

	struct Notice {
		std::string file;   // relative to the root
		std::string action; // restored-from-backup | quarantined | newer-version-read-only | migrated | backup-also-bad
		std::string detail;
	};

	explicit SettingsStore(std::filesystem::path root) : root_(std::move(root)) {}

	// Kinds with a directory (app.json is separate).
	static const std::vector<std::string> &kinds();
	static bool is_kind(const std::string &kind);

	// Reads every file. Damaged files: try <file>.bak, else move to corrupt/.
	void load();
	const std::vector<Notice> &notices() const { return notices_; }

	const std::map<std::string, OBSData> &all(const std::string &kind) const;
	obs_data_t *get(const std::string &kind, const std::string &id) const; // borrowed, null if missing
	obs_data_t *app() const { return app_; }                              // borrowed, never null after load()
	bool read_only(const std::string &kind, const std::string &id) const;

	// Atomic save: temp file + flush + replace (previous file kept as .bak).
	// Memory changes only after the file was written; on failure the old file
	// and the old in-memory document stay as they were.
	bool save(const std::string &kind, const std::string &id, obs_data_t *doc, std::string &error);
	bool save_app(obs_data_t *doc, std::string &error);
	// Moves the file to backup/ (not deleted) and forgets it.
	bool remove(const std::string &kind, const std::string &id, std::string &error);

	const std::filesystem::path &root() const { return root_; }

	// Test hook (self-test): the next write fails before the target is touched.
	void fail_next_write() { fail_next_write_ = true; }

	// Upgrades a document to kVersion in place. Returns false if it cannot.
	static bool migrate(obs_data_t *doc, const std::string &kind);
	static std::string new_id(); // UUID v4 text
	static std::string now_iso();

	// Self-test in a temporary directory (save/load, corrupt file, backup,
	// newer version, migration, failed write keeps the old file).
	static int self_test(const std::filesystem::path &dir);

private:
	std::filesystem::path dir_of(const std::string &kind) const;
	std::filesystem::path file_of(const std::string &kind, const std::string &id) const;
	OBSData read_file(const std::filesystem::path &file, const std::string &kind, bool &newer);
	bool write_atomic(const std::filesystem::path &file, const std::string &text, std::string &error);
	void quarantine(const std::filesystem::path &file);

	std::filesystem::path root_;
	std::map<std::string, std::map<std::string, OBSData>> docs_;
	std::map<std::string, bool> read_only_; // "kind/id"
	OBSData app_;
	bool app_read_only_ = false;
	std::vector<Notice> notices_;
	bool fail_next_write_ = false;
};
