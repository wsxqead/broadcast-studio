/* Test-only OBS plugin for plugins.mjs: one video source that draws a solid magenta square. Not part of the
 * product. CRASH_ON_LOAD builds a variant that ends the program while loading. */
#include <obs-module.h>
#include <stdio.h>
#include <stdlib.h>
#ifdef FRONTEND_EXTRAS
#include "obs-frontend-api.h"
#endif

OBS_DECLARE_MODULE()

static const char *name(void *unused)
{
	UNUSED_PARAMETER(unused);
	return "BS test square";
}

static void *create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	return source;
}

static void destroy(void *data)
{
	UNUSED_PARAMETER(data);
}

static uint32_t size(void *data)
{
	UNUSED_PARAMETER(data);
	return 640;
}

static void render(void *data, gs_effect_t *effect)
{
	UNUSED_PARAMETER(data);
	UNUSED_PARAMETER(effect);
	gs_effect_t *solid = obs_get_base_effect(OBS_EFFECT_SOLID);
	struct vec4 color;
	vec4_set(&color, 1.0f, 0.0f, 1.0f, 1.0f);
	gs_effect_set_vec4(gs_effect_get_param_by_name(solid, "color"), &color);
	while (gs_effect_loop(solid, "Solid"))
		gs_draw_sprite(NULL, 0, 640, 640);
}

static struct obs_source_info info = {
	.id = "bs_test_square",
	.type = OBS_SOURCE_TYPE_INPUT,
	.output_flags = OBS_SOURCE_VIDEO | OBS_SOURCE_CUSTOM_DRAW,
	.get_name = name,
	.create = create,
	.destroy = destroy,
	.get_width = size,
	.get_height = size,
	.video_render = render,
};

#ifdef FRONTEND_EXTRAS
/* A shortcut and a tools menu item; each use appends a line to <dll>.hit. */
static void mark(const char *what)
{
	char path[1024];
	snprintf(path, sizeof(path), "%s.hit", obs_get_module_binary_path(obs_current_module()));
	FILE *f = fopen(path, "a");
	if (f) {
		fprintf(f, "%s\n", what);
		fclose(f);
	}
}

static void on_hotkey(void *data, obs_hotkey_id id, obs_hotkey_t *hotkey, bool pressed)
{
	UNUSED_PARAMETER(data);
	UNUSED_PARAMETER(id);
	UNUSED_PARAMETER(hotkey);
	mark(pressed ? "key down" : "key up");
}

static void on_tool(void *data)
{
	UNUSED_PARAMETER(data);
	mark("tool");
}
#endif

bool obs_module_load(void)
{
#ifdef CRASH_ON_LOAD
	abort();
#endif
	obs_register_source(&info);
#ifdef FRONTEND_EXTRAS
	obs_hotkey_register_frontend("bs_test_key", "BS test key", on_hotkey, NULL);
	obs_frontend_add_tools_menu_item("BS test tool", on_tool, NULL);
#endif
	return true;
}
