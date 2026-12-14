// The WebGPU words of a record, such as "depth32float", as Dawn's enum values.
#pragma once

#include <string_view>

#include <webgpu/webgpu_cpp.h>

/** Gives the enum value that `word` names. Throws for a word that the tables lack. */
template <typename Enum>
Enum FromWord(std::string_view word);

/** The word for a texture format. Throws for a format that the table lacks. */
std::string_view FormatWord(wgpu::TextureFormat format);
