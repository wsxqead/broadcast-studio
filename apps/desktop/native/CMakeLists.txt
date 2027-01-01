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
string(JSON BS_DISPLAY_NAME GET "${BS_PRODUCT_JSON}" displayName)
string(JSON BS_PRODUCT_VERSION GET "${BS_PRODUCT_JSON}" version)
set(BS_VERSION_OVERRIDE "" CACHE STRING "Test builds only: report this version instead of product.json (update tests)")
if(BS_VERSION_OVERRIDE)
  set(BS_PRODUCT_VERSION "${BS_VERSION_OVERRIDE}")
endif()
string(JSON BS_PRODUCT_ID GET "${BS_PRODUCT_JSON}" id)
string(JSON BS_PRODUCT_CHANNEL GET "${BS_PRODUCT_JSON}" updateChannel)
string(JSON BS_FLEXTV_CLIENT_ID GET "${BS_PRODUCT_JSON}" flextv clientId)
string(JSON BS_FLEXTV_AUTHORIZE_URL GET "${BS_PRODUCT_JSON}" flextv authorizeUrl)
string(JSON BS_FLEXTV_API_BASE GET "${BS_PRODUCT_JSON}" flextv apiBaseUrl)
# Update trust anchors (D-77). Dev keys exist only in dev builds; a release build must not contain a dev key.
option(BS_RELEASE_BUILD "Release build: trust only usage=release update keys" OFF)
set(BS_KEYS_JSON_FILE "${CMAKE_CURRENT_SOURCE_DIR}/../update/trusted-keys.json")
file(READ "${BS_KEYS_JSON_FILE}" BS_KEYS_JSON)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${BS_KEYS_JSON_FILE}")
if(BS_RELEASE_BUILD)
  set(BS_KEY_USAGE release)
  set(BS_RELEASE_BUILD_01 true)
else()
  set(BS_KEY_USAGE dev)
  set(BS_RELEASE_BUILD_01 false)
endif()
string(JSON BS_KEYSET_VERSION GET "${BS_KEYS_JSON}" keysetVersion)
set(BS_TRUSTED_KEYS_CPP "")
string(JSON BS_KEY_COUNT LENGTH "${BS_KEYS_JSON}" keys)
if(BS_KEY_COUNT GREATER 0)
  math(EXPR BS_KEY_LAST "${BS_KEY_COUNT} - 1")
  foreach(i RANGE ${BS_KEY_LAST})
    string(JSON k_usage GET "${BS_KEYS_JSON}" keys ${i} usage)
    if(k_usage STREQUAL BS_KEY_USAGE)
      string(JSON k_id GET "${BS_KEYS_JSON}" keys ${i} id)
      string(JSON k_pub GET "${BS_KEYS_JSON}" keys ${i} pub)
      string(APPEND BS_TRUSTED_KEYS_CPP "    {\"${k_id}\", \"${k_pub}\"},\n")
    endif()
  endforeach()
endif()
set(BS_REVOKED_KEYS_CPP "")
string(JSON BS_REV_COUNT LENGTH "${BS_KEYS_JSON}" revoked)
if(BS_REV_COUNT GREATER 0)
  math(EXPR BS_REV_LAST "${BS_REV_COUNT} - 1")
  foreach(i RANGE ${BS_REV_LAST})
    string(JSON r_id GET "${BS_KEYS_JSON}" revoked ${i})
    string(APPEND BS_REVOKED_KEYS_CPP "    \"${r_id}\",\n")
  endforeach()
endif()
string(FIND "${BS_PRODUCT_VERSION}" "-dev" BS_VERSION_HAS_DEV)
string(JSON BS_PREVIOUS_NAME GET "${BS_PRODUCT_JSON}" previousName)
string(REPLACE " " "" BS_MUTEX_BASE "${BS_PRODUCT_NAME}Desktop")
if(NOT BS_VERSION_HAS_DEV EQUAL -1)
  string(APPEND BS_MUTEX_BASE "Dev")
endif()
if(BS_RELEASE_BUILD AND NOT BS_VERSION_HAS_DEV EQUAL -1)
  message(FATAL_ERROR "BS_RELEASE_BUILD=ON but the version ${BS_PRODUCT_VERSION} contains -dev (test hooks would be enabled)")
endif()
if(NOT BS_RELEASE_BUILD AND BS_VERSION_HAS_DEV EQUAL -1)
  message(FATAL_ERROR "A build that trusts the development update key must carry a -dev version (got ${BS_PRODUCT_VERSION})")
endif()
if(BS_RELEASE_BUILD AND BS_VERSION_OVERRIDE)
  message(FATAL_ERROR "BS_VERSION_OVERRIDE is for test builds only")
endif()
configure_file(src/trusted_keys.hpp.in "${CMAKE_CURRENT_BINARY_DIR}/generated/trusted_keys.hpp" @ONLY)
configure_file(src/product.hpp.in "${CMAKE_CURRENT_BINARY_DIR}/generated/product.hpp" @ONLY)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/../product.json")

add_executable(broadcast-studio-desktop WIN32
  src/main.cpp
  src/platform_adapters.cpp
  src/video_rules.cpp
  src/account_host.cpp
  src/collab_host.cpp
  src/config_service.cpp
  src/input_secrets.cpp
  src/credential_store.cpp
  src/desktop_app.cpp
  src/dock_host.cpp
  src/panel_windows.cpp
  src/engine_controller.cpp
  src/engine_hotkeys.cpp
  src/scene_switcher.cpp
  src/hotkeys.cpp
  src/remux.cpp
  src/instances.cpp
  src/name_migration.cpp
  src/cef_switches.cpp
  src/script_host.cpp
  src/remote_control.cpp
  src/frontend_api.cpp
  src/plugin_host.cpp
  src/virtual_camera.cpp
  src/screenshot.cpp
  src/diag_export.cpp
  src/obs_import.cpp
  src/preview_host.cpp
  src/projector.cpp
  src/tray.cpp
  src/window_options.cpp
  src/encoder_test.cpp
  src/bandwidth_test.cpp
  src/ingest_probe.cpp
  src/protocol.cpp
  src/qt_support.cpp
  src/scene_editor.cpp
  src/update_crypto.cpp
  src/update_verify.cpp
  src/update_service.cpp
  src/url_redact.cpp
  src/crash_report.cpp
  src/settings_store.cpp
  src/webview_host.cpp
  app.manifest
  app.rc)

# Resource file: icon + version info (numeric version = first three numbers of product version + 0).
string(REGEX MATCH "^([0-9]+)\\.([0-9]+)\\.([0-9]+)" BS_VER_MATCH "${BS_PRODUCT_VERSION}")
set(BS_VERSION_RC "${CMAKE_MATCH_1},${CMAKE_MATCH_2},${CMAKE_MATCH_3},0")
set_source_files_properties(app.rc PROPERTIES OBJECT_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/../brand/app.ico")
target_compile_definitions(broadcast-studio-desktop PRIVATE
  "BS_DISPLAY_NAME=\"${BS_DISPLAY_NAME}\"" "BS_PRODUCT_VERSION_STR=\"${BS_PRODUCT_VERSION}\"" "BS_VERSION_RC=${BS_VERSION_RC}")
target_include_directories(broadcast-studio-desktop PRIVATE src "${CMAKE_CURRENT_BINARY_DIR}/generated")
target_include_directories(broadcast-studio-desktop SYSTEM PRIVATE "${BS_WEBVIEW2_SDK}/build/native/include")
# Static WebView2 loader: no WebView2Loader.dll to ship. version.lib is its dependency.
target_link_libraries(broadcast-studio-desktop PRIVATE bs_core bcrypt winhttp dbghelp
  "${BS_WEBVIEW2_SDK}/build/native/x64/WebView2LoaderStatic.lib" version ole32 shell32 advapi32 comdlg32 ws2_32 windowscodecs shlwapi)
set_property(TARGET broadcast-studio-desktop PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")

# Lua scripts (WP2): OBS's scripting library, loaded only when the user has a script.
target_include_directories(broadcast-studio-desktop SYSTEM PRIVATE "${OBS_SOURCE_DIR}/shared/obs-scripting")
target_link_libraries(broadcast-studio-desktop PRIVATE
  "${OBS_BUILD_DIR}/shared/obs-scripting/${OBS_BUILD_CONFIG}/obs-scripting.lib" delayimp)
target_link_options(broadcast-studio-desktop PRIVATE /DELAYLOAD:obs-scripting.dll)

# The obs_frontend_* functions (frontend_api.cpp).
target_include_directories(broadcast-studio-desktop SYSTEM PRIVATE "${OBS_SOURCE_DIR}/frontend/api")
target_link_libraries(broadcast-studio-desktop PRIVATE
  "${OBS_BUILD_DIR}/frontend/api/${OBS_BUILD_CONFIG}/obs-frontend-api.lib")
target_link_options(broadcast-studio-desktop PRIVATE /DELAYLOAD:obs-frontend-api.dll)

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

# Release/signing tool (console, not shipped): key generation and manifest signing. Only needs CNG.
add_executable(bs-release-tool tools/release_tool.cpp src/update_crypto.cpp)
target_include_directories(bs-release-tool PRIVATE src)
target_compile_definitions(bs-release-tool PRIVATE BS_RELEASE_TOOL)
target_link_libraries(bs-release-tool PRIVATE bcrypt)
set_property(TARGET bs-release-tool PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")

# Onframe's own virtual camera (virtualcam/).
add_subdirectory(virtualcam)
target_link_libraries(broadcast-studio-desktop PRIVATE bs-virtualcam-output)
target_compile_definitions(broadcast-studio-desktop PRIVATE BS_VCAM_GUID_W=L"${BS_VCAM_GUID}")
