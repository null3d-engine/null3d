cmake_minimum_required(VERSION 3.22.1)
project(creekframe CXX)

set(SHARED "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native")
set(DAWN "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libwebgpu_dawn.so")

add_library(dawn SHARED IMPORTED)
set_target_properties(dawn PROPERTIES IMPORTED_LOCATION "${DAWN}")

add_library(creekframe SHARED
    creekframe.cpp "${SHARED}/json.cpp" "${SHARED}/enums.cpp" "${SHARED}/replay.cpp")
target_compile_options(creekframe PRIVATE -Wall -Wextra)
target_include_directories(creekframe PRIVATE "${SHARED}" "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_link_libraries(creekframe dawn android log)
