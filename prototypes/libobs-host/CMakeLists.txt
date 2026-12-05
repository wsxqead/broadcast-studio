# libobs-host: Phase 2 PoC that drives libobs without the OBS Studio UI.
# OBS locations are injected as cache variables (see CMakeUserPresets.example.json).
#
# libobs-host-common holds the parts reused by other prototypes
# (multistream-host): logging, libobs runtime, scenes, preview, event queue.

set(OBS_SOURCE_DIR "" CACHE PATH "OBS Studio source tree (tag 33.0.3)")
set(OBS_BUILD_DIR "" CACHE PATH "OBS Studio build tree configured with the windows-x64 preset")
set(OBS_BUILD_CONFIG "RelWithDebInfo" CACHE STRING "Configuration the OBS build tree was built with")

foreach(required_file IN ITEMS "${OBS_SOURCE_DIR}/libobs/obs.h" "${OBS_SOURCE_DIR}/libobs/obs.hpp"
                               "${OBS_BUILD_DIR}/config/obsconfig.h"
                               "${OBS_BUILD_DIR}/libobs/${OBS_BUILD_CONFIG}/obs.lib")
  if(NOT EXISTS "${required_file}")
    message(FATAL_ERROR "libobs-host: missing ${required_file}. Set OBS_SOURCE_DIR / OBS_BUILD_DIR / OBS_BUILD_CONFIG.")
  endif()
endforeach()

add_library(libobs-host-common STATIC
  src/host_log.cpp
  src/obs_runtime.cpp
  src/preview_window.cpp
  src/scene_builder.cpp
  src/event_queue.cpp)

target_compile_features(libobs-host-common PUBLIC cxx_std_20)
target_compile_definitions(libobs-host-common PUBLIC NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
target_include_directories(libobs-host-common PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/src")

# libobs headers are external code: include them as SYSTEM so their warnings
# do not hide ours (/external:W0), without touching the OBS sources.
target_include_directories(libobs-host-common SYSTEM PUBLIC "${OBS_SOURCE_DIR}/libobs" "${OBS_BUILD_DIR}/config")
target_link_libraries(libobs-host-common PUBLIC "${OBS_BUILD_DIR}/libobs/${OBS_BUILD_CONFIG}/obs.lib" psapi)
target_compile_options(libobs-host-common PUBLIC /W4 /permissive- /utf-8 /external:W0)

# obs.dll is built against the release CRT (/MD). Use the same CRT in every
# configuration, so a Debug build of this host does not mix /MDd and /MD.
set_property(TARGET libobs-host-common PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")

add_executable(libobs-host
  src/main.cpp
  src/output_controller.cpp
  libobs-host.manifest)
target_link_libraries(libobs-host PRIVATE libobs-host-common)
set_property(TARGET libobs-host PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
