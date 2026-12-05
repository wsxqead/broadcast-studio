# multistream-host: Phase 3 PoC for independent multi-destination RTMP output.
# Reuses libobs-host-common (logging, libobs runtime, scenes, preview, event queue).

add_executable(multistream-host
  src/main.cpp
  src/encoder_manager.cpp
  src/output_session.cpp
  src/multistream_controller.cpp
  src/serial_worker.cpp
  src/diag_symbols.cpp
  src/diag_handles.cpp
  src/diag_allocs.cpp
  src/control_panel.cpp
  ../libobs-host/libobs-host.manifest)

target_link_libraries(multistream-host PRIVATE libobs-host-common dbghelp)
set_property(TARGET multistream-host PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
