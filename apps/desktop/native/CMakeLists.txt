# broadcast-studio-desktop: Phase 4 desktop app (Win32 + WebView2 host,
# React UI in apps/desktop/ui, engine in core/).
#
# Cache variables (set them in CMakeUserPresets.json, never in this file):
#   BS_WEBVIEW2_SDK  folder of the extracted Microsoft.Web.WebView2 NuGet package
#   BS_QT_PREFIX     optional Qt 6 prefix (obs-deps qt6) for the --qt experiment

set(BS_WEBVIEW2_SDK "" CACHE PATH "Extracted Microsoft.Web.WebView2 NuGet package")
set(BS_QT_PREFIX "" CACHE PATH "Optional Qt 6 prefix (for the QApplication coexistence experiment)")

if(NOT EXISTS "${BS_WEBVIEW2_SDK}/build/native/include/WebView2.h")
  message(FATAL_ERROR "broadcast-studio-desktop: set BS_WEBVIEW2_SDK to the extracted WebView2 SDK package")
endif()

# Product name/version: single source apps/desktop/product.json -> product.hpp
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/../product.json" BS_PRODUCT_JSON)
string(JSON BS_PRODUCT_NAME GET "${BS_PRODUCT_JSON}" name)
string(JSON BS_PRODUCT_VERSION GET "${BS_PRODUCT_JSON}" version)
configure_file(src/product.hpp.in "${CMAKE_CURRENT_BINARY_DIR}/generated/product.hpp" @ONLY)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/../product.json")

add_executable(broadcast-studio-desktop WIN32
  src/main.cpp
  src/platform_adapters.cpp
  src/config_service.cpp
  src/credential_store.cpp
  src/desktop_app.cpp
  src/dock_host.cpp
  src/engine_controller.cpp
  src/hotkeys.cpp
  src/preview_host.cpp
  src/protocol.cpp
  src/qt_support.cpp
  src/scene_editor.cpp
  src/settings_store.cpp
  src/webview_host.cpp
  app.manifest)

target_include_directories(broadcast-studio-desktop PRIVATE src "${CMAKE_CURRENT_BINARY_DIR}/generated")
target_include_directories(broadcast-studio-desktop SYSTEM PRIVATE "${BS_WEBVIEW2_SDK}/build/native/include")
# Static WebView2 loader: no WebView2Loader.dll to ship. version.lib is its dependency.
target_link_libraries(broadcast-studio-desktop PRIVATE bs_core
  "${BS_WEBVIEW2_SDK}/build/native/x64/WebView2LoaderStatic.lib" version ole32 shell32 advapi32 comdlg32)
set_property(TARGET broadcast-studio-desktop PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")

if(BS_QT_PREFIX)
  list(APPEND CMAKE_PREFIX_PATH "${BS_QT_PREFIX}")
  find_package(Qt6 REQUIRED COMPONENTS Widgets)
  # QT_NO_VERSION_TAGGING: the version tag is a data import, which cannot be delay-loaded.
  target_compile_definitions(broadcast-studio-desktop PRIVATE BS_WITH_QT QT_NO_VERSION_TAGGING)
  target_link_libraries(broadcast-studio-desktop PRIVATE Qt6::Widgets delayimp)
  # Delay-load: Qt DLLs load only when --qt creates the QApplication, so the
  # app still runs on a runtime without Qt.
  target_link_options(broadcast-studio-desktop PRIVATE
    /DELAYLOAD:Qt6Core.dll /DELAYLOAD:Qt6Gui.dll /DELAYLOAD:Qt6Widgets.dll)
  message(STATUS "broadcast-studio-desktop: Qt ${Qt6_VERSION} enabled for --qt (delay-loaded)")
endif()
