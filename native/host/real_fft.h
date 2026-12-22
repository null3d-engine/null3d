#pragma once

#include <array>
#include <cstddef>

namespace null3d::host {

/** The samples that a transform of the ear filters takes, and half of them. */
inline constexpr size_t kFftSize = 512;
inline constexpr size_t kFftHalf = kFftSize / 2;

/** The numbers in each part of a spectrum, with room up to a whole group of four. */
inline constexpr size_t kSpectrumRoom = kFftHalf + 4;

/**
 * The spectrum of a run of real samples: its real and its imaginary part at each frequency, from the
 * steady part up to the highest frequency. The room after them holds zeros.
 */
struct Spectrum {
	alignas(16) std::array<float, kSpectrumRoom> re;
	alignas(16) std::array<float, kSpectrumRoom> im;
};

/** The spectrum of `samples`. */
void ForwardFft(const std::array<float, kFftSize>& samples, Spectrum* out);

/** Multiplies two spectra, frequency by frequency. */
void Multiply(const Spectrum& a, const Spectrum& b, Spectrum* out);

/** The samples of a spectrum, each times the transform's size. */
void InverseFft(const Spectrum& spectrum, std::array<float, kFftSize>* out);

} // namespace null3d::host
