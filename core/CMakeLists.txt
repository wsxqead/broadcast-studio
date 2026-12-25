# bs_core: product engine layer (Phase 4). Shared by apps/desktop and the
# prototypes, so there is only one copy of the engine code.
# OBS locations are injected as cache variables (see CMakeUserPresets.example.json).

set(OBS_SOURCE_DIR "" CACHE PATH "OBS Studio source tree (tag 33.0.3)")
set(OBS_BUILD_DIR "" CACHE PATH "OBS Studio build tree configured with the windows-x64 preset")
set(OBS_BUILD_CONFIG "RelWithDebInfo" CACHE STRING "Configuration the OBS build tree was built with")

foreach(required_file IN ITEMS "${OBS_SOURCE_DIR}/libobs/obs.h" "${OBS_SOURCE_DIR}/libobs/obs.hpp"
                               "${OBS_BUILD_DIR}/config/obsconfig.h"
                               "${OBS_BUILD_DIR}/libobs/${OBS_BUILD_CONFIG}/obs.lib")
  if(NOT EXISTS "${required_file}")
    message(FATAL_ERROR "bs_core: missing ${required_file}. Set OBS_SOURCE_DIR / OBS_BUILD_DIR / OBS_BUILD_CONFIG.")
  endif()
endforeach()

add_library(bs_core STATIC
  events/event_queue.cpp
  media/host_log.cpp
  media/obs_runtime.cpp
  encoder/encoder_manager.cpp
  encoder/vertical_canvas.cpp
  encoder/encoder_options.cpp
  output/serial_worker.cpp
  output/output_session.cpp
  output/ffmpeg_custom.cpp
  output/whip_relay.cpp
  multistream/multistream_controller.cpp
  scene/scene_catalog.cpp
  scene/source_properties.cpp
  scene/item_transform.cpp
  scene/source_filters.cpp
  audio/audio_mixer.cpp
  audio/audio_source.cpp
  audio/global_audio.cpp)

target_compile_features(bs_core PUBLIC cxx_std_20)
target_compile_definitions(bs_core PUBLIC NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
target_include_directories(bs_core PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}/events" "${CMAKE_CURRENT_SOURCE_DIR}/media" "${CMAKE_CURRENT_SOURCE_DIR}/encoder"
  "${CMAKE_CURRENT_SOURCE_DIR}/output" "${CMAKE_CURRENT_SOURCE_DIR}/multistream" "${CMAKE_CURRENT_SOURCE_DIR}/scene"
  "${CMAKE_CURRENT_SOURCE_DIR}/audio")

# libobs headers are external code: include them as SYSTEM so their warnings
# do not hide ours (/external:W0), without touching the OBS sources.
target_include_directories(bs_core SYSTEM PUBLIC "${OBS_SOURCE_DIR}/libobs" "${OBS_BUILD_DIR}/config")
target_link_libraries(bs_core PUBLIC "${OBS_BUILD_DIR}/libobs/${OBS_BUILD_CONFIG}/obs.lib" psapi)
target_compile_options(bs_core PUBLIC /W4 /permissive- /utf-8 /external:W0)
# obs.dll is built against the release CRT (/MD): use it in every configuration.
set_property(TARGET bs_core PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
