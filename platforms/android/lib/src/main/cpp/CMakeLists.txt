cmake_minimum_required(VERSION 3.22.1)

project(null3d_host CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT DEFINED NULL3D_ROOT)
    message(FATAL_ERROR "NULL3D_ROOT must name the repository root")
endif()

if(ANDROID_ABI STREQUAL "x86_64")
    set(NULL3D_RUST_TARGET "x86_64-linux-android")
else()
    set(NULL3D_RUST_TARGET "aarch64-linux-android")
endif()

if(NOT DEFINED NULL3D_NATIVE_LIB)
    set(NULL3D_NATIVE_LIB
        "${NULL3D_ROOT}/target/${NULL3D_RUST_TARGET}/release/libnull3d_native.so")
endif()

if(NOT DEFINED NULL3D_JSC_DIR)
    set(NULL3D_JSC_DIR
        "${NULL3D_ROOT}/bench/native-h2/jsc-choice/engines/webkit2545")
endif()

if(NOT DEFINED NULL3D_DECODERS_LIB)
    set(NULL3D_DECODERS_LIB
        "${NULL3D_ROOT}/target/native-decoders/build/android-${ANDROID_ABI}/libnull3d_decoders.a")
endif()

if(NOT DEFINED NULL3D_REPLAY_LIB)
    set(NULL3D_REPLAY_LIB
        "${NULL3D_ROOT}/target/${NULL3D_RUST_TARGET}/release/libnull3d_replay.a")
endif()

if(NOT DEFINED NULL3D_DAWN_LIB)
    set(NULL3D_DAWN_LIB
        "${NULL3D_ROOT}/target/native-dawn/android-${ANDROID_ABI}/${ANDROID_ABI}/libwebgpu_dawn.so")
endif()

if(NOT DEFINED NULL3D_DAWN_INCLUDE)
    set(NULL3D_DAWN_INCLUDE "${NULL3D_ROOT}/target/native-dawn/android-${ANDROID_ABI}/include")
endif()

set(NULL3D_JSC_LIB "${NULL3D_JSC_DIR}/jniLibs/${ANDROID_ABI}/libjsc.so")

if(NOT EXISTS "${NULL3D_NATIVE_LIB}")
    message(FATAL_ERROR
        "Missing ${NULL3D_NATIVE_LIB}. Run `bun run build:native --android` first, or set null3dNativeLib.")
endif()

if(NOT EXISTS "${NULL3D_JSC_LIB}")
    message(FATAL_ERROR
        "Missing ${NULL3D_JSC_LIB}. Run bench/native-h2/jsc-choice/scripts/build-webkit.sh first, or set null3dJscDir.")
endif()

if(NOT EXISTS "${NULL3D_DECODERS_LIB}")
    message(FATAL_ERROR
        "Missing ${NULL3D_DECODERS_LIB}. Run bun tools/native/build-decoders.ts --android first, or set null3dDecodersLib.")
endif()

if(NOT EXISTS "${NULL3D_REPLAY_LIB}")
    message(FATAL_ERROR
        "Missing ${NULL3D_REPLAY_LIB}. Run `bun tools/native/build-android-lib.ts --prepare-only` first, or set null3dReplayLib.")
endif()

if(NOT EXISTS "${NULL3D_DAWN_LIB}")
    message(FATAL_ERROR
        "Missing ${NULL3D_DAWN_LIB}. Run bun tools/native/build-android-lib.ts first, or set null3dDawnLib.")
endif()

if(NOT IS_DIRECTORY "${NULL3D_DAWN_INCLUDE}")
    message(FATAL_ERROR
        "Missing ${NULL3D_DAWN_INCLUDE}. Run bun tools/native/build-android-lib.ts first, or set null3dDawnInclude.")
endif()

add_library(null3d_native SHARED IMPORTED)
set_target_properties(null3d_native PROPERTIES IMPORTED_LOCATION "${NULL3D_NATIVE_LIB}")

add_library(jsc SHARED IMPORTED)
set_target_properties(jsc PROPERTIES IMPORTED_LOCATION "${NULL3D_JSC_LIB}")

add_library(webgpu_dawn SHARED IMPORTED)
set_target_properties(webgpu_dawn PROPERTIES IMPORTED_LOCATION "${NULL3D_DAWN_LIB}")

add_library(native_host SHARED
    "${NULL3D_ROOT}/native/host/memory_bridge.cpp"
    "${NULL3D_ROOT}/native/host/text.cpp"
    "${NULL3D_ROOT}/native/host/js_util.cpp"
    "${NULL3D_ROOT}/native/host/platform.cpp"
    "${NULL3D_ROOT}/native/host/event_loop.cpp"
    "${NULL3D_ROOT}/native/host/host_hooks.cpp"
    "${NULL3D_ROOT}/native/host/blob_urls.cpp"
    "${NULL3D_ROOT}/native/host/close_log.cpp"
    "${NULL3D_ROOT}/native/host/decoder_hooks.cpp"
    "${NULL3D_ROOT}/native/host/image_decode.cpp"
    "${NULL3D_ROOT}/native/host/audio_nodes.cpp"
    "${NULL3D_ROOT}/native/host/real_fft.cpp"
    "${NULL3D_ROOT}/native/host/hrtf_panner.cpp"
    "${NULL3D_ROOT}/native/host/audio_decode.cpp"
    "${NULL3D_ROOT}/native/host/audio_mixer.cpp"
    "${NULL3D_ROOT}/native/host/app_sound.cpp"
    "${NULL3D_ROOT}/native/host/sound_hooks.cpp"
    "${NULL3D_ROOT}/native/host/structured_clone.cpp"
    "${NULL3D_ROOT}/native/host/save_files.cpp"
    "${NULL3D_ROOT}/native/host/save_hooks.cpp"
    "${NULL3D_ROOT}/native/host/web_storage.cpp"
    "${NULL3D_ROOT}/native/host/worker.cpp"
    "${NULL3D_ROOT}/native/host/webgpu/webgpu_bridge.cpp"
    "${NULL3D_ROOT}/native/host/webgpu/window_surface.cpp"
    "${NULL3D_ROOT}/native/host/webgpu/shader_store.cpp"
    "${NULL3D_ROOT}/native/host/webgpu/replay_bridge.cpp"
    "${NULL3D_ROOT}/native/host/webgpu/webgpu_js.cpp"
    "${NULL3D_ROOT}/native/host/label_snapshot.cpp"
    "${NULL3D_ROOT}/native/host/host.cpp"
    "${NULL3D_ROOT}/native/host/jsc_glue.cpp"
    android_audio.cpp
    android_platform.cpp
    frame_clock.cpp
    jni_host.cpp
)

# The store of compiled shaders trusts only pieces that this very library made. A changed library
# runs this file again.
file(SHA256 "${NULL3D_DAWN_LIB}" NULL3D_DAWN_HASH)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${NULL3D_DAWN_LIB}")
set_source_files_properties(android_platform.cpp PROPERTIES
    COMPILE_DEFINITIONS "NULL3D_DAWN_HASH=\"${NULL3D_DAWN_HASH}\"")

target_include_directories(native_host PRIVATE
    "${NULL3D_ROOT}/native/host"
    "${NULL3D_ROOT}/crates/null3d-native/include"
    "${NULL3D_JSC_DIR}/include"
    "${NULL3D_DAWN_INCLUDE}"
)

target_compile_options(native_host PRIVATE -O2 -Wall -Wextra -Werror)

# The assembler reads the ear measurements, which the compiler's list of inputs leaves out.
set(NULL3D_EAR_FILE "${NULL3D_ROOT}/native/third_party/chromium-audio/composite.wav")
set_source_files_properties("${NULL3D_ROOT}/native/host/hrtf_panner.cpp" PROPERTIES
    COMPILE_DEFINITIONS "NULL3D_EAR_FILE=\"${NULL3D_EAR_FILE}\""
    OBJECT_DEPENDS "${NULL3D_EAR_FILE}")

if(DEFINED NULL3D_LABEL_TIMING AND NULL3D_LABEL_TIMING)
    target_compile_definitions(native_host PRIVATE NULL3D_LABEL_TIMING=1)
endif()

target_link_libraries(native_host PRIVATE null3d_native jsc webgpu_dawn "${NULL3D_REPLAY_LIB}" aaudio android log mediandk dl z)

target_link_options(native_host PRIVATE
    "-Wl,-z,max-page-size=16384"
    "-Wl,--no-undefined"
    "-Wl,--whole-archive"
    "${NULL3D_DECODERS_LIB}"
    "-Wl,--no-whole-archive"
)
