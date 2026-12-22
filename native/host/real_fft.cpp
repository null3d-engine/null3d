#include "real_fft.h"

#include <cmath>
#include <cstring>
#include <numbers>
#include <utility>

namespace null3d::host {

namespace {

constexpr size_t kPoints = kFftHalf;
constexpr size_t kQuarter = kPoints / 4;
static_assert((kPoints & (kPoints - 1)) == 0 && (kPoints & 0x55555555) != 0, "a power of four");

/** Four numbers that the processor works on at once. */
using Four = float __attribute__((vector_size(16)));
constexpr size_t kLanes = 4;

Four Load(const float* from) {
	Four four;
	std::memcpy(&four, from, sizeof(four));
	return four;
}

void Store(float* to, Four four) {
	std::memcpy(to, &four, sizeof(four));
}

/** The four numbers in the opposite order. */
Four Mirror(Four four) {
	return __builtin_shufflevector(four, four, 3, 2, 1, 0);
}

/** Four complex numbers. */
struct Complex {
	Four re, im;

	friend Complex operator+(Complex a, Complex b) { return {a.re + b.re, a.im + b.im}; }
	friend Complex operator-(Complex a, Complex b) { return {a.re - b.re, a.im - b.im}; }
	friend Complex operator*(Complex a, Complex b) {
		return {a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re};
	}
};

using Run = std::array<float, kPoints>;

/** A run of complex numbers to read, as its real and its imaginary parts. */
struct ConstPlace {
	const float* re;
	const float* im;

	Complex operator[](size_t at) const { return {Load(re + at), Load(im + at)}; }
};

/** A run of complex numbers to read and write. */
struct Place {
	float* re;
	float* im;

	operator ConstPlace() const { return {re, im}; }
	Complex operator[](size_t at) const { return ConstPlace(*this)[at]; }
	void Put(size_t at, Complex value) const {
		Store(re + at, value.re);
		Store(im + at, value.im);
	}
};

/** The turns that the transforms need, worked out once. */
struct Turns {
	/** Of the steps of four: the first, second and third power of each turn. */
	alignas(16) std::array<std::array<float, kQuarter>, 3> re;
	alignas(16) std::array<std::array<float, kQuarter>, 3> im;
	/** Of the split between the even and the odd samples. */
	alignas(16) Run split_re;
	alignas(16) Run split_im;

	Turns() {
		constexpr double kCircle = 2 * std::numbers::pi;
		for (size_t power = 1; power <= 3; ++power) {
			for (size_t p = 0; p < kQuarter; ++p) {
				const double angle = -kCircle * static_cast<double>(p * power) / kPoints;
				re[power - 1][p] = static_cast<float>(std::cos(angle));
				im[power - 1][p] = static_cast<float>(std::sin(angle));
			}
		}
		for (size_t k = 0; k < kPoints; ++k) {
			const double angle = -kCircle * static_cast<double>(k) / kFftSize;
			split_re[k] = static_cast<float>(std::cos(angle));
			split_im[k] = static_cast<float>(std::sin(angle));
		}
	}

	/** The turns of four groups side by side. */
	std::array<Complex, 3> Each(size_t p) const {
		return {
			Complex{Load(&re[0][p]), Load(&im[0][p])}, Complex{Load(&re[1][p]), Load(&im[1][p])},
			Complex{Load(&re[2][p]), Load(&im[2][p])}};
	}
	/** The turns of one group, for four of its members. */
	std::array<Complex, 3> One(size_t p) const {
		const auto all = [](float value) { return Four{value, value, value, value}; };
		return {
			Complex{all(re[0][p]), all(im[0][p])}, Complex{all(re[1][p]), all(im[1][p])},
			Complex{all(re[2][p]), all(im[2][p])}};
	}
};

const Turns kTurns;

/** The transform of the four numbers that lie a quarter of the run apart, turned by `turns`. */
std::array<Complex, 4> Step(ConstPlace from, size_t at, const std::array<Complex, 3>& turns) {
	const Complex a = from[at], b = from[at + kQuarter];
	const Complex c = from[at + 2 * kQuarter], d = from[at + 3 * kQuarter];
	const Complex ac = a + c, bd = b + d, across = a - c, side = b - d;
	// The last difference, turned by a quarter circle.
	const Complex turned{-side.im, side.re};
	return {
		ac + bd, (across - turned) * turns[0], (ac - bd) * turns[1], (across + turned) * turns[2]};
}

/** Stores the first number of each of the four, then the second of each, and so on. */
void StoreAcross(float* to, Four a, Four b, Four c, Four d) {
	const Four ab_low = __builtin_shufflevector(a, b, 0, 4, 1, 5);
	const Four ab_high = __builtin_shufflevector(a, b, 2, 6, 3, 7);
	const Four cd_low = __builtin_shufflevector(c, d, 0, 4, 1, 5);
	const Four cd_high = __builtin_shufflevector(c, d, 2, 6, 3, 7);
	Store(to, __builtin_shufflevector(ab_low, cd_low, 0, 1, 4, 5));
	Store(to + kLanes, __builtin_shufflevector(ab_low, cd_low, 2, 3, 6, 7));
	Store(to + 2 * kLanes, __builtin_shufflevector(ab_high, cd_high, 0, 1, 4, 5));
	Store(to + 3 * kLanes, __builtin_shufflevector(ab_high, cd_high, 2, 3, 6, 7));
}

/**
 * Transforms a run of complex numbers in steps of four that leave them in order. Each step writes to
 * the other of two places, and their number is even, so the result is back in `run`. A run whose
 * real and imaginary parts change places takes the way back.
 */
void Transform(Place run) {
	alignas(16) Run other_re, other_im;
	const Place other{other_re.data(), other_im.data()};
	for (size_t p = 0; p < kQuarter; p += kLanes) {
		const auto [a, b, c, d] = Step(run, p, kTurns.Each(p));
		StoreAcross(other.re + 4 * p, a.re, b.re, c.re, d.re);
		StoreAcross(other.im + 4 * p, a.im, b.im, c.im, d.im);
	}
	Place from = other, to = run;
	for (size_t group = 4; group < kPoints; group *= 4) {
		for (size_t p = 0; p < kQuarter; p += group) {
			const auto turns = kTurns.One(p);
			for (size_t q = 0; q < group; q += kLanes) {
				const auto made = Step(from, p + q, turns);
				for (size_t part = 0; part < made.size(); ++part)
					to.Put(4 * p + part * group + q, made[part]);
			}
		}
		std::swap(from, to);
	}
}

static_assert(kPoints == 4 * 4 * 4 * 4, "an even number of steps");

/** Four entries of a spectrum from `at` on, and the four that mirror them. */
struct Pair {
	Complex ahead, mirrored;
};

Pair PairAt(ConstPlace from, size_t at) {
	const size_t mirror = kPoints - at - (kLanes - 1);
	return {from[at], {Mirror(Load(from.re + mirror)), Mirror(Load(from.im + mirror))}};
}

} // namespace

void ForwardFft(const std::array<float, kFftSize>& samples, Spectrum* out) {
	// The even samples and the odd ones go through one transform, as its real and imaginary parts.
	Spectrum both;
	const Place run{both.re.data(), both.im.data()};
	for (size_t i = 0; i < kPoints; i += kLanes) {
		const Four a = Load(&samples[2 * i]), b = Load(&samples[2 * i + kLanes]);
		run.Put(
			i, {__builtin_shufflevector(a, b, 0, 2, 4, 6), __builtin_shufflevector(a, b, 1, 3, 5, 7)});
	}
	Transform(run);
	const float even = both.re[0], odd = both.im[0];
	// The steady part is its own mirror.
	both.re[kPoints] = even;
	both.im[kPoints] = odd;
	const Place to{out->re.data(), out->im.data()};
	const Four half = {0.5f, 0.5f, 0.5f, 0.5f};
	for (size_t k = 0; k < kPoints; k += kLanes) {
		const auto [a, b] = PairAt(run, k);
		const Complex evens{half * (a.re + b.re), half * (a.im - b.im)};
		const Complex odds{half * (a.im + b.im), half * (b.re - a.re)};
		to.Put(k, evens + odds * Complex{Load(&kTurns.split_re[k]), Load(&kTurns.split_im[k])});
	}
	to.Put(kPoints, {{even - odd, 0, 0, 0}, {0, 0, 0, 0}});
}

void Multiply(const Spectrum& a, const Spectrum& b, Spectrum* out) {
	const ConstPlace from_a{a.re.data(), a.im.data()}, from_b{b.re.data(), b.im.data()};
	const Place to{out->re.data(), out->im.data()};
	for (size_t k = 0; k < kSpectrumRoom; k += kLanes) to.Put(k, from_a[k] * from_b[k]);
}

void InverseFft(const Spectrum& spectrum, std::array<float, kFftSize>* out) {
	Spectrum both;
	const ConstPlace from{spectrum.re.data(), spectrum.im.data()};
	const Place run{both.re.data(), both.im.data()};
	for (size_t k = 0; k < kPoints; k += kLanes) {
		const auto [a, b] = PairAt(from, k);
		const Complex evens{a.re + b.re, a.im - b.im};
		const Complex odds = Complex{a.re - b.re, a.im + b.im} *
							 Complex{Load(&kTurns.split_re[k]), -Load(&kTurns.split_im[k])};
		run.Put(k, {evens.re - odds.im, evens.im + odds.re});
	}
	Transform({run.im, run.re});
	for (size_t i = 0; i < kPoints; i += kLanes) {
		const auto [a, b] = run[i];
		Store(&(*out)[2 * i], __builtin_shufflevector(a, b, 0, 4, 1, 5));
		Store(&(*out)[2 * i + kLanes], __builtin_shufflevector(a, b, 2, 6, 3, 7));
	}
}

} // namespace null3d::host
