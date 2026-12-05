cmake_minimum_required(VERSION 3.28)

project(broadcast_studio LANGUAGES C CXX)

# Product engine layer (Phase 4): libobs runtime, events, encoders, outputs,
# multistream, scenes, audio. Shared by the desktop app and the prototypes.
add_subdirectory(core)

# Technology-validation prototypes (not product code). They link bs_core, so
# the Phase 2/3 regression tests exercise the same engine code as the app.
add_subdirectory(prototypes/libobs-host)       # Phase 2: single output
add_subdirectory(prototypes/multistream-host)  # Phase 3: multistream engine

# Phase 4 desktop app (needs BS_WEBVIEW2_SDK; skipped when it is not set).
if(BS_WEBVIEW2_SDK)
  add_subdirectory(apps/desktop/native)
else()
  message(STATUS "apps/desktop/native skipped: BS_WEBVIEW2_SDK is not set")
endif()
