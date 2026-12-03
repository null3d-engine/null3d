cmake_minimum_required(VERSION 3.22.1)

project(h2jsc CXX)

add_library(h2jsc SHARED h2jsc.cpp)

set(JSC_LIB "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libjsc.so")

if(NOT EXISTS "${JSC_LIB}")
    message(FATAL_ERROR "Missing ${JSC_LIB}. Run scripts/fetch-jsc.sh first.")
endif()

add_library(jsc SHARED IMPORTED)
set_target_properties(jsc PROPERTIES IMPORTED_LOCATION "${JSC_LIB}")

target_include_directories(h2jsc PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/include")

target_link_libraries(h2jsc jsc log android)
