cmake_minimum_required(VERSION 3.28)

project(broadcast_studio LANGUAGES C CXX)

# Technology-validation prototypes (not product code).
add_subdirectory(prototypes/libobs-host)       # Phase 2: single output
add_subdirectory(prototypes/multistream-host)  # Phase 3: multistream engine
