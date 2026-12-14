cmake_minimum_required(VERSION 3.22.1)

project(zcbridge CXX)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../../../engine.cmake")

set(SPIKE "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../zero-copy-spike")

add_library(zcbridge SHARED
    "${SPIKE}/android/app/src/main/cpp/zcbridge_android.cpp"
    "${SPIKE}/shared/zc_bridge.cpp")

target_include_directories(zcbridge PRIVATE "${SPIKE}/shared")

target_link_libraries(zcbridge jsc log android)
