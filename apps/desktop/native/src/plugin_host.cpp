#include "plugin_host.hpp"

#include "host_log.hpp"
#include "scene_catalog.hpp"
#include "source_filters.hpp"
#include "update_crypto.hpp"

#include <windows.h>

#include <algorithm>
#include <cctype>
#include <cstring>
#include <memory>
#include <set>

namespace {

constexpr size_t kMaxPlugins = 20;

std::string utf8(const std::filesystem::path &p)
{
	const auto s = p.u8string();
	return std::string(reinterpret_cast<const char *>(s.data()), s.size());
}

std::string lowered(std::string s)
{
	std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	return s;
}

bool local_dll(const std::filesystem::path &p)
{
	std::error_code ec;
	return p.is_absolute() && p.wstring().rfind(L"\\\\", 0) != 0 && p.wstring().rfind(L"//", 0) != 0 &&
	       GetDriveTypeW(p.root_path().c_str()) != DRIVE_REMOTE && utf8(p.extension()) == ".dll" && p.wstring().size() < MAX_PATH &&
	       std::filesystem::is_regular_file(p, ec);
}

// What the file is, read from its headers without running any of it.
struct Image {
	bool plugin = false; // exports the OBS module functions
	bool qt = false, frontend = false;
};

Image inspect(const std::filesystem::path &p)
{
	Image out;
	HMODULE mapped = LoadLibraryExW(p.c_str(), nullptr, LOAD_LIBRARY_AS_IMAGE_RESOURCE);
	if (!mapped)
		return out;
	const auto *base = reinterpret_cast<const BYTE *>(reinterpret_cast<ULONG_PTR>(mapped) & ~static_cast<ULONG_PTR>(3));
	const auto *dos = reinterpret_cast<const IMAGE_DOS_HEADER *>(base);
	const auto *nt = reinterpret_cast<const IMAGE_NT_HEADERS64 *>(base + dos->e_lfanew);
	if (dos->e_magic == IMAGE_DOS_SIGNATURE && nt->Signature == IMAGE_NT_SIGNATURE &&
	    nt->FileHeader.Machine == IMAGE_FILE_MACHINE_AMD64) {
		const DWORD size = nt->OptionalHeader.SizeOfImage;
		// Every read stays inside the image: the file is not trusted.
		const auto at = [&](DWORD rva, size_t length) -> const BYTE * {
			return rva && rva < size && length <= size - rva ? base + rva : nullptr;
		};
		const auto text = [&](DWORD rva) -> std::string {
			const BYTE *s = at(rva, 1);
			return s ? std::string(reinterpret_cast<const char *>(s), strnlen(reinterpret_cast<const char *>(s), std::min<size_t>(size - rva, 260)))
				 : std::string();
		};
		const auto &dirs = nt->OptionalHeader.DataDirectory;
		if (const BYTE *e = at(dirs[IMAGE_DIRECTORY_ENTRY_EXPORT].VirtualAddress, sizeof(IMAGE_EXPORT_DIRECTORY))) {
			const auto *ex = reinterpret_cast<const IMAGE_EXPORT_DIRECTORY *>(e);
			const DWORD count = std::min<DWORD>(ex->NumberOfNames, 4096);
			const auto *names = reinterpret_cast<const DWORD *>(at(ex->AddressOfNames, count * sizeof(DWORD)));
			bool load = false, pointer = false, version = false;
			for (DWORD i = 0; names && i < count; ++i) {
				const std::string n = text(names[i]);
				load = load || n == "obs_module_load";
				pointer = pointer || n == "obs_module_set_pointer";
				version = version || n == "obs_module_ver";
			}
			out.plugin = load && pointer && version;
		}
		const DWORD imports = dirs[IMAGE_DIRECTORY_ENTRY_IMPORT].VirtualAddress;
		for (DWORD i = 0; imports && i < 512; ++i) {
			const BYTE *d = at(imports + i * static_cast<DWORD>(sizeof(IMAGE_IMPORT_DESCRIPTOR)), sizeof(IMAGE_IMPORT_DESCRIPTOR));
			const auto *im = reinterpret_cast<const IMAGE_IMPORT_DESCRIPTOR *>(d);
			if (!im || !im->Name)
				break;
			const std::string name = lowered(text(im->Name));
			out.qt = out.qt || name.rfind("qt5", 0) == 0 || name.rfind("qt6", 0) == 0;
			out.frontend = out.frontend || name == "obs-frontend-api.dll";
		}
	}
	FreeLibrary(mapped);
	return out;
}

std::set<std::string> registered(bool filters)
{
	std::set<std::string> out;
	const char *id = nullptr;
	for (size_t i = 0; filters ? obs_enum_filter_types(i, &id) : obs_enum_input_types(i, &id); ++i)
		out.insert(id);
	return out;
}

} // namespace

PluginHost::PluginHost(std::filesystem::path list_file) : file_(std::move(list_file))
{
	read();
}

void PluginHost::read()
{
	OBSDataAutoRelease doc = obs_data_create_from_json_file(utf8(file_).c_str());
	OBSDataArrayAutoRelease arr = doc ? obs_data_get_array(doc, "plugins") : nullptr;
	for (size_t i = 0; arr && i < obs_data_array_count(arr) && entries_.size() < kMaxPlugins; ++i) {
		OBSDataAutoRelease d = obs_data_array_item(arr, i);
		Entry e;
		e.id = "plugin-" + std::to_string(next_++);
		e.path = obs_data_get_string(d, "path");
		e.sha256 = obs_data_get_string(d, "sha256");
		e.loading = obs_data_get_bool(d, "loading");
		if (obs_data_get_bool(d, "crashed") || e.loading)
			e.status = "crashed";
		e.loading = false;
		e.disabled = obs_data_get_bool(d, "disabled");
		entries_.push_back(std::move(e));
	}
}

bool PluginHost::save() const
{
	OBSDataAutoRelease doc = obs_data_create();
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &e : entries_) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "path", e.path.c_str());
		obs_data_set_string(d, "sha256", e.sha256.c_str());
		if (e.loading)
			obs_data_set_bool(d, "loading", true);
		if (e.disabled)
			obs_data_set_bool(d, "disabled", true);
		if (e.status == "crashed")
			obs_data_set_bool(d, "crashed", true);
		obs_data_array_push_back(arr, d);
	}
	obs_data_set_array(doc, "plugins", arr);
	return obs_data_save_json_safe(doc, utf8(file_).c_str(), "tmp", "bak");
}

void PluginHost::load_all()
{
	for (auto &e : entries_)
		if (e.status != "crashed" && !e.disabled)
			load(e);
}

void PluginHost::load(Entry &e)
{
	const std::filesystem::path path = std::filesystem::u8path(e.path);
	if (!local_dll(path)) {
		e.status = "missing";
		return;
	}
	// Held until the module is initialized: the file that was hashed is the one that is loaded.
	const std::unique_ptr<void, decltype(&CloseHandle)> hold(
		CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr), &CloseHandle);
	if (hold.get() == INVALID_HANDLE_VALUE) {
		e.status = "missing";
		return;
	}
	if (e.sha256.empty() || update_crypto::sha256_file_hex(path.wstring()) != e.sha256) {
		e.status = "changed";
		return;
	}
	const Image image = inspect(path);
	e.frontend = image.frontend;
	if (!image.plugin || image.qt) {
		e.status = image.qt ? "ui_plugin" : "not_plugin";
		return;
	}
	const std::string name = utf8(path.stem());
	if (obs_get_module(name.c_str())) {
		e.status = "name_taken"; // one of OBS's own modules, or the same plugin twice
		return;
	}
	// The plugin's data folder: beside it, or as OBS installs one (obs-plugins/64bit, data/obs-plugins/<name>).
	std::filesystem::path data = path.parent_path() / L"data";
	std::error_code ec;
	if (!std::filesystem::is_directory(data, ec))
		data = path.parent_path().parent_path().parent_path() / L"data" / L"obs-plugins" / path.stem();

	const auto inputs = registered(false), filters = registered(true);
	e.loading = true; // if the program ends inside the plugin, the next start leaves it out
	if (!save()) {
		e.loading = false;
		e.status = "save_failed"; // without the mark a crash would repeat at every start
		return;
	}
	obs_module_t *module = nullptr;
	// Forward slashes: libobs takes the module's name from after the last one.
	const auto slashed = [](const std::filesystem::path &f) {
		const auto s = f.generic_u8string();
		return std::string(reinterpret_cast<const char *>(s.data()), s.size());
	};
	const int code = obs_open_module(&module, slashed(path).c_str(), slashed(data).c_str());
	if (code != MODULE_SUCCESS)
		e.status = code == MODULE_INCOMPATIBLE_VER ? "version" : "dependencies";
	else
		e.status = obs_init_module(module) ? "loaded" : "init_failed";
	e.loading = false; // only the file being loaded carries the mark
	save();
	e.types.clear();
	if (e.status == "loaded") {
		for (const auto &id : registered(false))
			if (!inputs.count(id)) {
				SceneCatalog::allow_plugin_type(id);
				e.types += (e.types.empty() ? "" : ", ") + id;
			}
		for (const auto &id : registered(true))
			if (!filters.count(id)) {
				source_filters::allow_plugin_type(id, (obs_get_source_output_flags(id.c_str()) & OBS_SOURCE_VIDEO) != 0);
				e.types += (e.types.empty() ? "" : ", ") + id;
			}
	}
	host_log::info("plugins: '%s' %s", name.c_str(), e.status.c_str());
}

obs_data_t *PluginHost::list() const
{
	obs_data_t *out = obs_data_create();
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &e : entries_) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "id", e.id.c_str());
		obs_data_set_string(d, "path", e.path.c_str());
		obs_data_set_string(d, "status", e.status.c_str());
		obs_data_set_string(d, "types", e.types.c_str());
		obs_data_set_bool(d, "frontend", e.frontend);
		obs_data_set_bool(d, "enabled", !e.disabled);
		obs_data_array_push_back(arr, d);
	}
	obs_data_set_array(out, "plugins", arr);
	obs_data_set_bool(out, "restartNeeded", changed_);
	return out;
}

bool PluginHost::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	if (c == "plugin.list") {
		result = list();
		return true;
	}
	if (c == "plugin.add") {
		std::string text;
		if (!protocol::get_string(req.params, "path", text, err, 4096))
			return false;
		const std::filesystem::path path = std::filesystem::u8path(text);
		if (!local_dll(path)) {
			err = {"invalid_params", "plugin_path|"};
			return false;
		}
		const Image image = inspect(path);
		if (!image.plugin || image.qt) {
			err = {"rejected", image.qt ? "plugin_ui|" : "plugin_not|"};
			return false;
		}
		// Adding a file again replaces its entry (a new version, or a retry after a crash).
		std::erase_if(entries_, [&](const Entry &e) {
			std::error_code ec;
			return std::filesystem::equivalent(path, std::filesystem::u8path(e.path), ec);
		});
		if (entries_.size() >= kMaxPlugins) {
			err = {"rejected", "limit|" + std::to_string(kMaxPlugins)};
			return false;
		}
		Entry e;
		e.id = "plugin-" + std::to_string(next_++);
		e.path = text;
		e.sha256 = update_crypto::sha256_file_hex(path.wstring());
		if (e.sha256.empty()) {
			err = {"invalid_params", "plugin_path|"};
			return false;
		}
		e.frontend = image.frontend;
		entries_.push_back(std::move(e));
	} else if (c == "plugin.setEnabled") {
		std::string id;
		bool enabled = false;
		if (!protocol::get_string(req.params, "id", id, err, 32) || !protocol::get_bool(req.params, "enabled", enabled, err))
			return false;
		const auto it = std::find_if(entries_.begin(), entries_.end(), [&](const Entry &e) { return e.id == id; });
		if (it == entries_.end()) {
			err = {"not_found", "not_found|plugin"};
			return false;
		}
		it->disabled = !enabled; // takes effect at the next start
	} else if (c == "plugin.remove") {
		std::string id;
		if (!protocol::get_string(req.params, "id", id, err, 32))
			return false;
		if (!std::erase_if(entries_, [&](const Entry &e) { return e.id == id; })) {
			err = {"not_found", "not_found|plugin"};
			return false;
		}
	} else {
		err = {"unknown_command", "not handled by the plugin host: " + c};
		return false;
	}
	changed_ = true;
	if (!save()) {
		err = {"internal", "save_failed|plugins.json"};
		return false;
	}
	result = list();
	return true;
}
