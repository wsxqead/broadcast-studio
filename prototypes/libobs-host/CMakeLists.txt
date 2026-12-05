# libobs-host: Phase 2 PoC that drives libobs without the OBS Studio UI.
# The engine parts it validated now live in core/ (bs_core); this folder keeps
# only the PoC-specific code. libobs-host-common = test scene + Win32 preview
# window, shared with multistream-host.

add_library(libobs-host-common STATIC
  src/preview_window.cpp
  src/scene_builder.cpp)
target_include_directories(libobs-host-common PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/src")
target_link_libraries(libobs-host-common PUBLIC bs_core)
set_property(TARGET libobs-host-common PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")

add_executable(libobs-host
  src/main.cpp
  src/output_controller.cpp
  libobs-host.manifest)
target_link_libraries(libobs-host PRIVATE libobs-host-common)
set_property(TARGET libobs-host PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
