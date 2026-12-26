// The ocean's wave spectrum and the CPU form of its inverse transform. A band of the ocean is a
// square tile of the sea whose waves are a sum of plane waves: the spectrum gives each wave's
// amplitude from the wind, a seeded random number gives its phase, and the inverse transform turns
// the sum into the height of the sea at each point of the tile. The GPU runs the same transform as
// a chain of butterfly passes, and this module gives the tests and a page's own reads the height that
// the GPU draws.

/** The meters a second squared that gravity adds to a falling object. */
export const GRAVITY = 9.81;
/** The texels of a band's tile across each way, which the butterfly passes run on. */
export const GRID = 128;
/** The stages of one axis' butterfly: the radix-2 steps that 128 points take. */
export const STAGES = 7;
/** The passes that one band's two axes take: a horizontal chain, then a vertical one. */
export const PASSES = STAGES * 2;

/**
 * One band of the ocean: a tile of sea of its own, whose waves run at its own scale.
 *
 * @category api/water
 */
export interface OceanBand {
	/** The meters that one tile covers each way. */
	readonly tile: number;
	/** The significant wave height of the band, in meters: about four times its own spread. */
	readonly height: number;
	/** The wind's speed in meters a second. */
	readonly wind: number;
	/** The wind's heading in radians, where 0 blows toward +x and pi/2 toward +z. */
	readonly direction: number;
	/** The seed of the band's random waves, so the same seed draws the same sea. */
	readonly seed: number;
}

/** The small waves that a band drops, in meters: the length below which the wind leaves the sea smooth. */
const CUTOFF = 0.15;
/** The least wind a band takes, so a still wind leaves a flat but finite spectrum. */
const MIN_WIND = 0.5;

/** A random number in [0, 1), from a seed, as the same sequence on every machine. */
function randomOf(seed: number): () => number {
	let state = (seed | 0) >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** One Gaussian number from two uniforms, as Box and Muller drew them. */
function gaussian(next: () => number): number {
	const first = Math.max(next(), 1e-12);
	const second = next();
	return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
}

/** The frequency index that a texel holds, from -n/2 to n/2 less one. */
export function signedIndex(texel: number, n: number): number {
	return texel < n / 2 ? texel : texel - n;
}

/** The wave number that a texel holds on each axis, in radians a meter. */
function waveNumber(texel: number, n: number, tile: number): number {
	return (2 * Math.PI * signedIndex(texel, n)) / tile;
}

/**
 * The waves of `band` as four numbers a texel: the real and imaginary parts of the spectrum, then
 * two channels that hold zero, in rows from the tile's near edge. The field is scaled so that its
 * time-averaged height has a spread of one meter, which the ocean then scales to the band's height.
 */
export function spectrum(band: OceanBand, n: number = GRID): Float32Array {
	const data = new Float32Array(n * n * 4);
	const windX = Math.cos(band.direction);
	const windZ = Math.sin(band.direction);
	const wind = Math.max(band.wind, MIN_WIND);
	const length = (wind * wind) / GRAVITY;
	const next = randomOf(band.seed);
	let spread = 0;
	for (let j = 0; j < n; j++)
		for (let i = 0; i < n; i++) {
			const at = (j * n + i) * 4;
			const kx = waveNumber(i, n, band.tile);
			const kz = waveNumber(j, n, band.tile);
			const k2 = kx * kx + kz * kz;
			if (k2 === 0) continue;
			const k = Math.sqrt(k2);
			const along = ((kx / k) * windX + (kz / k) * windZ) ** 2;
			const fall = Math.exp(-1 / (k * length) ** 2) / (k2 * k2);
			const amplitude = along * fall * Math.exp(-k2 * CUTOFF * CUTOFF);
			const scale = Math.sqrt(amplitude / 2);
			const real = gaussian(next) * scale;
			const imaginary = gaussian(next) * scale;
			data[at] = real;
			data[at + 1] = imaginary;
			spread += real * real + imaginary * imaginary;
		}
	// The time-averaged spread of the height is twice the spectrum's own. The transform's chain adds
	// the spectrum straight, with no scaling of its own, so this factor also holds the grid's area
	// that a textbook inverse would divide out. Every intermediate value then stays within the range
	// that a 16-bit float keeps, and the last pass writes the height in meters.
	if (spread <= 0) return data;
	const norm = 1 / Math.sqrt(2 * spread);
	for (let at = 0; at < data.length; at += 4) {
		data[at] = (data[at] as number) * norm;
		data[at + 1] = (data[at + 1] as number) * norm;
	}
	return data;
}

/**
 * What the transform of a grid of one size needs: the turns of its butterflies, each index with its
 * bits turned around, and the grid that a transform works in.
 */
interface Tables {
	readonly cos: Float64Array;
	readonly sin: Float64Array;
	readonly reversed: Uint16Array;
	readonly real: Float64Array;
	readonly imaginary: Float64Array;
}

/** The tables of each grid size, made once. */
const TABLES = new Map<number, Tables>();

function tablesOf(n: number): Tables {
	const held = TABLES.get(n);
	if (held) return held;
	const cos = new Float64Array(n / 2);
	const sin = new Float64Array(n / 2);
	for (let i = 0; i < n / 2; i++) {
		cos[i] = Math.cos((2 * Math.PI * i) / n);
		sin[i] = Math.sin((2 * Math.PI * i) / n);
	}
	const reversed = new Uint16Array(n);
	for (let i = 1; i < n; i++)
		reversed[i] = ((reversed[i >> 1] as number) >> 1) | (i & 1 ? n >> 1 : 0);
	const made = {
		cos,
		sin,
		reversed,
		real: new Float64Array(n * n),
		imaginary: new Float64Array(n * n),
	};
	TABLES.set(n, made);
	return made;
}

/** Swaps two runs of `count` points of the grid. */
function swap(grid: Float64Array, a: number, b: number, count: number): void {
	for (let k = 0; k < count; k++) {
		const held = grid[a + k] as number;
		grid[a + k] = grid[b + k] as number;
		grid[b + k] = held;
	}
}

/**
 * One butterfly over two runs of `count` points, which start at `p` and `q` and turn by the table's
 * entry `turn`.
 */
function butterfly(tables: Tables, p: number, q: number, count: number, turn: number): void {
	const { real, imaginary } = tables;
	const cos = tables.cos[turn] as number;
	const sin = tables.sin[turn] as number;
	for (let k = 0; k < count; k++) {
		const vr = (real[q + k] as number) * cos - (imaginary[q + k] as number) * sin;
		const vi = (real[q + k] as number) * sin + (imaginary[q + k] as number) * cos;
		const ur = real[p + k] as number;
		const ui = imaginary[p + k] as number;
		real[p + k] = ur + vr;
		imaginary[p + k] = ui + vi;
		real[q + k] = ur - vr;
		imaginary[q + k] = ui - vi;
	}
}

/**
 * The inverse transform of the tables' grid, in place: along each row, then across the rows. The
 * second axis moves whole rows at a time, so both axes read the grid in the order that memory holds.
 */
function transform(tables: Tables, n: number): void {
	const { real, imaginary, reversed, cos: cosines, sin: sines } = tables;
	for (let row = 0; row < n * n; row += n) {
		for (let i = 0; i < n; i++) {
			const j = reversed[i] as number;
			if (j <= i) continue;
			swap(real, row + i, row + j, 1);
			swap(imaginary, row + i, row + j, 1);
		}
		for (let half = 1; half < n; half <<= 1) {
			const turn = n / (half * 2);
			for (let start = row; start < row + n; start += half * 2)
				for (let j = 0; j < half; j++) {
					const cos = cosines[j * turn] as number;
					const sin = sines[j * turn] as number;
					const p = start + j;
					const q = p + half;
					const vr = (real[q] as number) * cos - (imaginary[q] as number) * sin;
					const vi = (real[q] as number) * sin + (imaginary[q] as number) * cos;
					const ur = real[p] as number;
					const ui = imaginary[p] as number;
					real[p] = ur + vr;
					imaginary[p] = ui + vi;
					real[q] = ur - vr;
					imaginary[q] = ui - vi;
				}
		}
	}
	for (let i = 0; i < n; i++) {
		const j = reversed[i] as number;
		if (j <= i) continue;
		swap(real, i * n, j * n, n);
		swap(imaginary, i * n, j * n, n);
	}
	for (let half = 1; half < n; half <<= 1) {
		const turn = n / (half * 2);
		for (let start = 0; start < n; start += half * 2)
			for (let j = 0; j < half; j++)
				butterfly(tables, (start + j) * n, (start + j + half) * n, n, j * turn);
	}
}

/** The numbers that a band's waves keep for each frequency. */
const WAVE = 5;

/**
 * A band's waves as the transform on this thread takes them. A frequency and its mirror turn at one
 * rate, so one entry holds the pair: the sums and the differences of their two parts, and the rate
 * in radians a second. The entries cover the rows up to the middle one, which hold every pair.
 */
export interface BandWaves {
	readonly n: number;
	readonly pairs: Float64Array;
}

/** The waves of a spectrum that `spectrum` gives, over a tile of `tile` meters. */
export function bandWaves(data: Float32Array, tile: number, n: number = GRID): BandWaves {
	const pairs = new Float64Array((n / 2 + 1) * n * WAVE);
	for (let j = 0; j <= n / 2; j++)
		for (let i = 0; i < n; i++) {
			const at = (j * n + i) * 4;
			const mirror = (((n - j) % n) * n + ((n - i) % n)) * 4;
			const to = (j * n + i) * WAVE;
			pairs[to] = (data[at] as number) + (data[mirror] as number);
			pairs[to + 1] = (data[at + 1] as number) + (data[mirror + 1] as number);
			pairs[to + 2] = (data[at] as number) - (data[mirror] as number);
			pairs[to + 3] = (data[at + 1] as number) - (data[mirror + 1] as number);
			pairs[to + 4] = Math.sqrt(
				GRAVITY * Math.hypot(waveNumber(i, n, tile), waveNumber(j, n, tile)),
			);
		}
	return { n, pairs };
}

/**
 * Writes the sea at the time `at[0]` into `out`, two numbers for each point of the tile in rows from
 * its near edge: the height, in multiples of the band's height spread, and what the height gains in
 * `at[1]` seconds at its present rate. Both are real fields, so one transform gives them as the two
 * parts of its complex numbers. The times come in a list, since the browser makes an object for each
 * fraction that a call passes.
 */
export function waveMotion(waves: BandWaves, at: ArrayLike<number>, out: Float32Array): void {
	const { n, pairs } = waves;
	const tables = tablesOf(n);
	const { real, imaginary } = tables;
	const time = at[0] as number;
	const span = at[1] as number;
	for (let j = 0; j <= n / 2; j++)
		for (let i = 0; i < n; i++) {
			const from = (j * n + i) * WAVE;
			const sumReal = pairs[from] as number;
			const sumImaginary = pairs[from + 1] as number;
			const lessReal = pairs[from + 2] as number;
			const lessImaginary = pairs[from + 3] as number;
			const rate = pairs[from + 4] as number;
			const cos = Math.cos(rate * time);
			const sin = Math.sin(rate * time);
			const turn = rate * span;
			// The height's number at this frequency, and that of the height's gain.
			const heightReal = sumReal * cos - sumImaginary * sin;
			const heightImaginary = lessReal * sin + lessImaginary * cos;
			const gainReal = -turn * (sumReal * sin + sumImaginary * cos);
			const gainImaginary = turn * (lessReal * cos - lessImaginary * sin);
			const to = j * n + i;
			real[to] = heightReal - gainImaginary;
			imaginary[to] = heightImaginary + gainReal;
			// The mirrored frequency holds the conjugates of both.
			const mirror = ((n - j) % n) * n + ((n - i) % n);
			real[mirror] = heightReal + gainImaginary;
			imaginary[mirror] = gainReal - heightImaginary;
		}
	transform(tables, n);
	for (let k = 0; k < n * n; k++) {
		out[k * 2] = real[k] as number;
		out[k * 2 + 1] = imaginary[k] as number;
	}
}

/**
 * The seconds between two transforms of a band. A blend of heights and rates over this span stays
 * within a millimeter of the exact sea, also in a storm.
 */
export const MOTION_STEP = 0.2;
/** A band's transforms: the two that the time lies between, and the one that comes next. */
const SLOTS = 3;
/** The number of no step, for a transform that holds nothing yet. */
const NO_STEP = -(2 ** 31);
/** The seconds after a read in which the sea's next transforms are worked out ahead. */
const READ_LATELY = 1;

/** One band of the sea that a page reads: its waves, and its transforms with their steps. */
interface BandMotion {
	readonly waves: BandWaves;
	readonly tile: number;
	/** The meters of the band's height spread. */
	readonly spread: number;
	readonly fields: readonly Float32Array[];
	readonly steps: Int32Array;
}

/**
 * The height of the sea on this thread, for something that floats. Each band is transformed at whole
 * steps of the sketch time alone, and a read blends the two steps about its time by their heights
 * and their rates. The height so moves with no jump, and depends on the time alone. `prepare` works
 * out one band's next step in a frame, so no single frame pays for every band.
 */
export class SeaHeights {
	/** The height that the last read gave, in meters. */
	readonly height = new Float64Array(1);
	private readonly bands: BandMotion[];
	/** The time and the span that a transform takes. */
	private readonly at = new Float64Array(2);
	/** The sketch time of the last read. */
	private readonly lastRead = Float64Array.of(Number.NEGATIVE_INFINITY);
	/** The blend's shares: the height and the gain at the step before, then those at the step after. */
	private readonly shares = new Float64Array(4);

	/** `spectra` holds what `spectrum` gives for each band. */
	constructor(
		bands: readonly Pick<OceanBand, 'tile' | 'height'>[],
		spectra: readonly Float32Array[],
		private readonly n: number = GRID,
	) {
		this.bands = bands.map(({ tile, height }, band) => ({
			waves: bandWaves(spectra[band] as Float32Array, tile, n),
			tile,
			// A significant height is about four times the spread, as the transform's field has one.
			spread: height / 4,
			fields: Array.from({ length: SLOTS }, () => new Float32Array(n * n * 2)),
			steps: new Int32Array(SLOTS).fill(NO_STEP),
		}));
	}

	/** Works out one missing step ahead of the time in `now[0]`, when a page read the sea lately. */
	prepare(now: ArrayLike<number>): void {
		const time = now[0] as number;
		if (!(Math.abs(time - (this.lastRead[0] as number)) <= READ_LATELY)) return;
		const step = Math.floor(time / MOTION_STEP);
		for (let ahead = 0; ahead < SLOTS; ahead++)
			for (let b = 0; b < this.bands.length; b++) {
				const band = this.bands[b] as BandMotion;
				if (band.steps.indexOf(step + ahead) >= 0) continue;
				this.slotOf(band, step + ahead, step);
				return;
			}
	}

	/**
	 * Writes the height that the bands sum to into `height`, at the x, z and time in `place`. `only`
	 * names one band to read alone. A time that is not finite gives NaN, and leaves the steps that
	 * the bands hold as they are.
	 */
	read(place: ArrayLike<number>, only = -1): void {
		const time = place[2] as number;
		// The difference is NaN for a time that is not finite. A call would make an object for the time.
		if (time - time !== 0) {
			this.height[0] = Number.NaN;
			return;
		}
		const step = Math.floor(time / MOTION_STEP);
		const u = time / MOTION_STEP - step;
		const { shares, lastRead } = this;
		lastRead[0] = time;
		shares[0] = (1 + 2 * u) * (1 - u) * (1 - u);
		shares[1] = u * (1 - u) * (1 - u);
		shares[2] = u * u * (3 - 2 * u);
		shares[3] = u * u * (u - 1);
		this.height[0] = 0;
		for (let b = 0; b < this.bands.length; b++) {
			if (only >= 0 && b !== only) continue;
			const band = this.bands[b] as BandMotion;
			const before = band.fields[this.slotOf(band, step, step)] as Float32Array;
			const after = band.fields[this.slotOf(band, step + 1, step)] as Float32Array;
			this.add(band, before, after, place);
		}
	}

	/** The slot that holds a band's step, which is transformed first when none does. */
	private slotOf(band: BandMotion, step: number, from: number): number {
		const { steps } = band;
		const held = steps.indexOf(step);
		if (held >= 0) return held;
		// The steps about the present time stay; any other one makes room.
		let slot = 0;
		while ((steps[slot] as number) >= from && (steps[slot] as number) < from + SLOTS) slot++;
		this.at[0] = step * MOTION_STEP;
		this.at[1] = MOTION_STEP;
		waveMotion(band.waves, this.at, band.fields[slot] as Float32Array);
		steps[slot] = step;
		return slot;
	}

	/** Adds a band's height at a place, blended between the four points about it. */
	private add(
		band: BandMotion,
		before: Float32Array,
		after: Float32Array,
		place: ArrayLike<number>,
	): void {
		const { n, shares, height } = this;
		const u = ((place[0] as number) / band.tile) * n;
		const v = ((place[1] as number) / band.tile) * n;
		const column = Math.floor(u);
		const row = Math.floor(v);
		let sum = 0;
		for (let corner = 0; corner < 4; corner++) {
			const right = corner & 1;
			const far = corner >> 1;
			// The tile repeats, and its side is a power of two.
			const k = (((row + far) & (n - 1)) * n + ((column + right) & (n - 1))) * 2;
			const share = (right ? u - column : 1 - (u - column)) * (far ? v - row : 1 - (v - row));
			sum +=
				share *
				((before[k] as number) * (shares[0] as number) +
					(before[k + 1] as number) * (shares[1] as number) +
					(after[k] as number) * (shares[2] as number) +
					(after[k + 1] as number) * (shares[3] as number));
		}
		height[0] = (height[0] as number) + sum * band.spread;
	}
}
