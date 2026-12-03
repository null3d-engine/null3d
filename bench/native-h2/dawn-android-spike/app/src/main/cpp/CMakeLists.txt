cmake_minimum_required(VERSION 3.22.1)

project(h2dawn CXX)

add_library(h2dawn SHARED h2dawn.cpp H2PackedDecoder.cpp H2HandleTable.cpp)

set(DAWN_LIB "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libwebgpu_dawn.so")
set(JSC_LIB "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libjsc.so")

if(NOT EXISTS "${DAWN_LIB}")
    message(FATAL_ERROR "Missing ${DAWN_LIB}. Run scripts/fetch-deps.sh first.")
endif()

if(NOT EXISTS "${JSC_LIB}")
    message(FATAL_ERROR "Missing ${JSC_LIB}. Run scripts/fetch-deps.sh first.")
endif()

add_library(dawn SHARED IMPORTED)
set_target_properties(dawn PROPERTIES IMPORTED_LOCATION "${DAWN_LIB}")

add_library(jsc SHARED IMPORTED)
set_target_properties(jsc PROPERTIES IMPORTED_LOCATION "${JSC_LIB}")

target_include_directories(h2dawn PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/include")

target_link_libraries(h2dawn dawn jsc android log)
