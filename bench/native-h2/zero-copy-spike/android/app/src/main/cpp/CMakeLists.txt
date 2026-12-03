cmake_minimum_required(VERSION 3.22.1)

project(zcbridge CXX)

add_library(zcbridge SHARED zcbridge_android.cpp "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../shared/zc_bridge.cpp")

set(JSC_LIB "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libjsc.so")

if(NOT EXISTS "${JSC_LIB}")
    message(FATAL_ERROR "Missing ${JSC_LIB}. Run scripts/fetch-jsc.sh first.")
endif()

add_library(jsc SHARED IMPORTED)
set_target_properties(jsc PROPERTIES IMPORTED_LOCATION "${JSC_LIB}")

target_include_directories(zcbridge PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/include"
    "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../shared")

target_link_libraries(zcbridge jsc log android)
