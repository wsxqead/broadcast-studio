# Onframe's virtual camera (WP2), built from the OBS 33.0.3 virtual camera sources (GPL-2.0-or-later).
# The OBS tree is not modified: copies with our own names are generated here, so it never shares a
# device name, class id, shared memory or settings file with an installed OBS.
set(BS_VCAM_GUID "DEE60473-4952-402A-B810-1C10A8B62F1A")
set(obs_vcam "${OBS_SOURCE_DIR}/plugins/win-dshow")
set(obs_queue "${OBS_SOURCE_DIR}/shared/obs-shared-memory-queue")
set(obs_scale "${OBS_SOURCE_DIR}/shared/obs-tiny-nv12-scale")
set(obs_dshow "${OBS_SOURCE_DIR}/deps/libdshowcapture/src")
set(gen "${CMAKE_CURRENT_BINARY_DIR}/gen")

function(bs_copy in out)
  file(READ "${in}" text)
  string(REPLACE "L\"OBSVirtualCamVideo\"" "L\"OnframeVirtualCamVideo\"" text "${text}")
  string(REPLACE "OBS Virtual Camera" "Onframe Virtual Camera" text "${text}")
  string(REPLACE "obs-virtualcam.txt" "onframe-virtualcam.txt" text "${text}")
  string(REPLACE "L\"obs64.exe\"" "L\"broadcast-studio-desktop.exe\"" text "${text}")
  file(CONFIGURE OUTPUT "${gen}/${out}" CONTENT "${text}" @ONLY)
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${in}")
endfunction()

foreach(f virtualcam-filter.cpp virtualcam-filter.hpp virtualcam-module.cpp placeholder.cpp sleepto.c sleepto.h)
  file(COPY "${obs_vcam}/virtualcam-module/${f}" DESTINATION "${gen}/raw")
  bs_copy("${gen}/raw/${f}" ${f})
endforeach()
bs_copy("${obs_queue}/shared-memory-queue.c" shared-memory-queue.c)
bs_copy("${obs_vcam}/virtualcam.c" virtualcam-output.c)

string(REPLACE "-" "" hex "${BS_VCAM_GUID}")
set(parts "")
foreach(pair "0;8" "8;4" "12;4" "16;2" "18;2" "20;2" "22;2" "24;2" "26;2" "28;2" "30;2")
  list(GET pair 0 at)
  list(GET pair 1 len)
  string(SUBSTRING "${hex}" ${at} ${len} value)
  list(APPEND parts "0x${value}")
endforeach()
list(JOIN parts ", " guid_fields)
file(CONFIGURE OUTPUT "${gen}/virtualcam-guid.h" CONTENT
"#pragma once
#include <windows.h>
#include <initguid.h>
DEFINE_GUID(CLSID_OBS_VirtualVideo, ${guid_fields});
" @ONLY)
file(CONFIGURE OUTPUT "${gen}/onframe-virtualcam.def" CONTENT
"LIBRARY     onframe-virtualcam-module64.dll
EXPORTS
    DllMain                 PRIVATE
    DllGetClassObject       PRIVATE
    DllCanUnloadNow         PRIVATE
    DllRegisterServer       PRIVATE
    DllUnregisterServer     PRIVATE
    DllInstall              PRIVATE
")

# The DirectShow filter other programs load. Registering it needs administrator rights (not done by the build).
add_library(onframe-virtualcam-module64 MODULE
  "${gen}/virtualcam-filter.cpp" "${gen}/virtualcam-module.cpp" "${gen}/placeholder.cpp" "${gen}/sleepto.c"
  "${gen}/shared-memory-queue.c" "${obs_scale}/tiny-nv12-scale.c" "${gen}/onframe-virtualcam.def"
  "${obs_dshow}/source/output-filter.cpp" "${obs_dshow}/source/dshow-formats.cpp"
  "${obs_dshow}/source/dshow-media-type.cpp" "${obs_dshow}/source/log.cpp" "${obs_dshow}/source/dshow-base.cpp" "${obs_dshow}/source/dshow-enum.cpp")
target_include_directories(onframe-virtualcam-module64 PRIVATE "${gen}" "${obs_queue}" "${obs_scale}" "${obs_dshow}"
  "${OBS_SOURCE_DIR}/libobs" "${OBS_SOURCE_DIR}/deps/w32-pthreads")
target_compile_definitions(onframe-virtualcam-module64 PRIVATE VIRTUALCAM_AVAILABLE _UP_WINDOWS=1 UNICODE _UNICODE)
target_compile_options(onframe-virtualcam-module64 PRIVATE /wd4005 /wd4018)
target_link_libraries(onframe-virtualcam-module64 PRIVATE gdiplus strmiids winmm setupapi cfgmgr32)
set_property(TARGET onframe-virtualcam-module64 PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded")

# The libobs output that feeds it, linked into the program.
add_library(bs-virtualcam-output STATIC "${gen}/virtualcam-output.c" "${gen}/shared-memory-queue.c" "${obs_scale}/tiny-nv12-scale.c")
target_include_directories(bs-virtualcam-output PRIVATE "${obs_queue}" "${obs_scale}" "${OBS_SOURCE_DIR}/libobs"
  "${OBS_BUILD_DIR}/config" "${OBS_SOURCE_DIR}/deps/w32-pthreads")
set_property(TARGET bs-virtualcam-output PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
string(TOLOWER "${BS_VCAM_GUID}" unused)
set(BS_VCAM_GUID "${BS_VCAM_GUID}" PARENT_SCOPE)
