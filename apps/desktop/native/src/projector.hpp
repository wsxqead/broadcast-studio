#pragma once

// Projectors: windows of their own that show Program, the edited (preview) scene, one scene or
// source, or the multiview, full screen on a chosen monitor or as a normal window. Drawn by libobs
// (obs_display); nothing here reaches the outputs. Main thread, except the draw callbacks.

#include <obs.hpp>

#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include <windows.h>

namespace projector {

// Interact: one browser source in a window that passes the mouse and the keyboard on to the page.
enum class Type { Program, Preview, Multiview, Source, Interact };

struct Monitor {
	RECT rect{};
	bool primary = false;
};
std::vector<Monitor> monitors();

// What the multiview and the preview projector show; the app refreshes it.
struct Cell {
	std::string id, name;
	OBSSource scene;
};
struct State {
	std::string program_id, preview_id;
	OBSSource preview; // the scene being edited (Program when not in studio mode)
	bool studio = false;
	std::vector<Cell> scenes;
};

// How a multiview is laid out (OBS "Multiview layout"): where Preview and Program sit, how many
// scenes the grid holds, and whether names and safe areas are drawn.
struct Layout {
	enum class Side { Top, Bottom, Left, Right, None };
	Side side = Side::Top; // of Preview and Program; None: scenes only
	int scenes = 8;        // with them 8, 16, 18 or 24; scenes only 4, 9, 16 or 25
	bool names = true;
	bool safe_areas = false;
};
constexpr int kMaxScenes = 25;

// The scene cell (0-based) at a point of a w x h multiview, or -1.
int multiview_cell(int x, int y, int w, int h, const Layout &layout = {});

class Projectors {
public:
	// `picked`: a scene of the multiview was clicked (again = double click).
	using PickFn = std::function<void(const std::string &scene_id, bool twice)>;
	Projectors();
	~Projectors();
	Projectors(const Projectors &) = delete;
	Projectors &operator=(const Projectors &) = delete;

	// monitor < 0: a normal window. `source` for Type::Source and Interact. false: no window could be made.
	bool open(Type type, obs_source_t *source, const std::wstring &title, int monitor, PickFn picked,
		  const Layout &layout = {});
	void set_state(const State &state);
	void close_all(); // also before obs_shutdown
	size_t count() const { return windows_.size(); }

private:
	struct Window;
	static LRESULT CALLBACK proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);
	static void draw(void *param, uint32_t cx, uint32_t cy);
	static bool interact(Window *w, UINT msg, WPARAM wparam, LPARAM lparam); // true: handled
	void destroy(Window *w);
	std::vector<std::unique_ptr<Window>> windows_;
};

} // namespace projector
