cmake_minimum_required(VERSION 3.22.1)

project(h2jsc CXX)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../../../engine.cmake")

add_library(h2jsc SHARED
    "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../android/app/src/main/cpp/h2jsc.cpp")

target_link_libraries(h2jsc jsc log android)
