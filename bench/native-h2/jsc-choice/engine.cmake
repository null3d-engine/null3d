# Imports the JavaScriptCore library and C API headers of the engine under test.
set(JSC_LIB "${JSC_ENGINE_DIR}/jniLibs/${ANDROID_ABI}/libjsc.so")

if(NOT EXISTS "${JSC_LIB}")
    message(FATAL_ERROR
        "Missing ${JSC_LIB}. Run scripts/build-webkit.sh for webkit2545, or scripts/fetch-engines.sh for the prebuilt engines.")
endif()

add_library(jsc SHARED IMPORTED)
set_target_properties(jsc PROPERTIES IMPORTED_LOCATION "${JSC_LIB}")
include_directories("${JSC_ENGINE_DIR}/include")
