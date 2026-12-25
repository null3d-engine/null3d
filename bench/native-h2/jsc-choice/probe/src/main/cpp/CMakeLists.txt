cmake_minimum_required(VERSION 3.22.1)

project(jscprobe CXX)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../../../engine.cmake")

add_library(jscprobe SHARED probe.cpp)

target_link_libraries(jscprobe jsc log dl)
