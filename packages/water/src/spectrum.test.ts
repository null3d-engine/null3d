import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
	bandWaves,
	GRAVITY,
	GRID,
	MOTION_STEP,
	type OceanBand,
	PASSES,
	SeaHeights,
	STAGES,
	signedIndex,
	spectrum,
	waveMotion,
} from './spectrum';

/** The block between two markers of a file, trimmed. */
function marked(file: URL, name: string): string {
	const text = readFileSync(file, 'utf8');
	const start = text.indexOf(`// <${name}>`);
	const end = text.indexOf(`// </${name}>`);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	return text.slice(start + `// <${name}>`.length, end).trim();
}

/** A band for the tests: calm enough that its own numbers stay easy to read. */
const BAND: OceanBand = { tile: 64, height: 2, wind: 8, direction: 0.4, seed: 7 };

/** The heights of a band's sea at one time, as the transform gives them. */
function waveField(data: Float32Array, t: number, band: OceanBand, n: number): Float32Array {
	const motion = new Float32Array(n * n * 2);
	waveMotion(bandWaves(data, band.tile, n), [t, 1], motion);
	return motion.filter((_, at) => at % 2 === 0);
}

/** One axis of the inverse transform as a textbook writes it, for the check of the fast one. */
function plainTransform(real: number[], imaginary: number[], at: (i: number) => number, n: number) {
	const bits = Math.log2(n);
	const line = Array.from({ length: n }, (_, i) => {
		let turned = 0;
		for (let b = 0; b < bits; b++) turned |= ((i >> b) & 1) << (bits - 1 - b);
		return [real[at(turned)] as number, imaginary[at(turned)] as number] as [number, number];
	});
	for (let length = 2; length <= n; length *= 2)
		for (let start = 0; start < n; start += length)
			for (let j = 0; j < length / 2; j++) {
				const [cos, sin] = [
					Math.cos((2 * Math.PI * j) / length),
					Math.sin((2 * Math.PI * j) / length),
				];
				const [ur, ui] = line[start + j] as [number, number];
				const [qr, qi] = line[start + j + length / 2] as [number, number];
				const [vr, vi] = [qr * cos - qi * sin, qr * sin + qi * cos];
				line[start + j] = [ur + vr, ui + vi];
				line[start + j + length / 2] = [ur - vr, ui - vi];
			}
	line.forEach(([r, i], k) => {
		real[at(k)] = r;
		imaginary[at(k)] = i;
	});
}

/** The heights of a band's sea by the textbook transform, with every wave worked out by itself. */
function plainField(data: Float32Array, t: number, band: OceanBand, n: number): Float64Array {
	const real: number[] = [];
	const imaginary: number[] = [];
	for (let j = 0; j < n; j++)
		for (let i = 0; i < n; i++) {
			const at = (j * n + i) * 4;
			const mirror = (((n - j) % n) * n + ((n - i) % n)) * 4;
			const k = (2 * Math.PI * Math.hypot(signedIndex(i, n), signedIndex(j, n))) / band.tile;
			const cos = Math.cos(Math.sqrt(GRAVITY * k) * t);
			const sin = Math.sin(Math.sqrt(GRAVITY * k) * t);
			const [ar, ai] = [data[at] as number, data[at + 1] as number];
			const [br, bi] = [data[mirror] as number, data[mirror + 1] as number];
			real.push(ar * cos - ai * sin + br * cos - bi * sin);
			imaginary.push(ar * sin + ai * cos - br * sin - bi * cos);
		}
	for (let j = 0; j < n; j++) plainTransform(real, imaginary, (i) => j * n + i, n);
	for (let i = 0; i < n; i++) plainTransform(real, imaginary, (j) => j * n + i, n);
	return Float64Array.from(real);
}

/** The largest difference between two lists. */
const farthest = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
	let worst = 0;
	for (let k = 0; k < a.length; k++)
		worst = Math.max(worst, Math.abs((a[k] as number) - (b[k] as number)));
	return worst;
};

describe('the transform', () => {
	test('it gives the heights of the textbook form, also hours into a sketch', () => {
		const data = spectrum(BAND);
		// The tables only save time: what is left is the rounding of the output's 32-bit floats.
		for (const t of [0, 12.3, 7200.7])
			expect(
				farthest(waveField(data, t, BAND, GRID), plainField(data, t, BAND, GRID)),
			).toBeLessThan(1e-6);
	});

	test('it gives what the height gains in the span at its present rate', () => {
		const n = 32;
		const data = spectrum(BAND, n);
		const span = 0.25;
		const motion = new Float32Array(n * n * 2);
		waveMotion(bandWaves(data, BAND.tile, n), [3.7, span], motion);
		const step = 1e-3;
		const [before, after] = [3.7 - step, 3.7 + step].map((t) => plainField(data, t, BAND, n));
		const gain = (before as Float64Array).map(
			(height, k) => (((after as Float64Array)[k] as number) - height) * (span / (2 * step)),
		);
		expect(
			farthest(
				motion.filter((_, at) => at % 2 === 1),
				gain,
			),
		).toBeLessThan(1e-4);
	});

	test('the staged inverse matches a direct sum', () => {
		// The GPU runs the same chain of radix-2 stages that this module does, so the chain is what
		// the test checks: a small grid, a spectrum of random numbers, and the sum the text defines.
		const n = 8;
		const data = new Float32Array(n * n * 4);
		let state = 12345;
		const next = () => {
			state = (Math.imul(state, 1103515245) + 12345) >>> 0;
			return state / 4294967296 - 0.5;
		};
		for (let at = 0; at < n * n; at++) {
			data[at * 4] = next();
			data[at * 4 + 1] = next();
		}
		const field = waveField(data, 0, BAND, n);
		// At time zero the transform's input is each wave plus its mirror's conjugate.
		const wave = (i: number, j: number): [number, number] => {
			const at = (j * n + i) * 4;
			const mirror = (((n - j) % n) * n + ((n - i) % n)) * 4;
			return [
				(data[at] as number) + (data[mirror] as number),
				(data[at + 1] as number) - (data[mirror + 1] as number),
			];
		};
		for (let y = 0; y < n; y++)
			for (let x = 0; x < n; x++) {
				let real = 0;
				for (let j = 0; j < n; j++)
					for (let i = 0; i < n; i++) {
						const [ar, ai] = wave(i, j);
						const angle = (2 * Math.PI * (i * x + j * y)) / n;
						real += ar * Math.cos(angle) - ai * Math.sin(angle);
					}
				expect((field[y * n + x] as number) - real).toBeCloseTo(0, 5);
			}
	});
});

describe('the spectrum', () => {
	test('the field has a spread of one meter, which the ocean scales', () => {
		// `spectrum` normalizes the waves so that the time-averaged spread of the height is one. A
		// frame's own spread wanders about that average, so the test takes several times.
		const data = spectrum(BAND, 32);
		let total = 0;
		const times = 24;
		for (let step = 0; step < times; step++) {
			const field = waveField(data, step * 0.37, BAND, 32);
			for (let at = 0; at < field.length; at++) total += (field[at] as number) ** 2;
		}
		const spread = Math.sqrt(total / (times * 32 * 32));
		expect(spread).toBeGreaterThan(0.75);
		expect(spread).toBeLessThan(1.25);
	});

	test('a calm sea has no waves, and a still one stays flat', () => {
		const flat = new Float32Array(16 * 16 * 4);
		const field = waveField(flat, 2.5, BAND, 16);
		for (const value of field) expect(value).toBe(0);
	});

	test('a band draws the same sea from the same seed', () => {
		const first = spectrum(BAND, 8);
		const second = spectrum(BAND, 8);
		expect(Array.from(first)).toEqual(Array.from(second));
		const other = spectrum({ ...BAND, seed: 8 }, 8);
		expect(Array.from(other)).not.toEqual(Array.from(first));
	});

	test('the wave of zero frequency holds nothing', () => {
		const data = spectrum(BAND, 8);
		expect(data[0]).toBe(0);
		expect(data[1]).toBe(0);
	});

	test('the frequency indices run from minus half the grid to half of it', () => {
		expect(signedIndex(0, 8)).toBe(0);
		expect(signedIndex(3, 8)).toBe(3);
		expect(signedIndex(4, 8)).toBe(-4);
		expect(signedIndex(7, 8)).toBe(-1);
	});
});

describe('the heights that a page reads', () => {
	// A storm, whose waves stand meters high.
	const BANDS: readonly OceanBand[] = [
		{ tile: 512, height: 9, wind: 28, direction: 0.6, seed: 1 },
		{ tile: 128, height: 4, wind: 20, direction: 0.75, seed: 2 },
		{ tile: 32, height: 1.2, wind: 14, direction: 0.9, seed: 3 },
	];
	const spectra = BANDS.map((band) => spectrum(band));
	const read = (sea: SeaHeights, x: number, z: number, t: number, only = -1): number => {
		sea.read([x, z, t], only);
		return sea.height[0] as number;
	};

	test('they follow the transform between its steps', () => {
		const sea = new SeaHeights(BANDS, spectra);
		let worst = 0;
		for (const t of [0.031, 5.118, 5.21, 900.4]) {
			const fields = BANDS.map((band, b) => plainField(spectra[b] as Float32Array, t, band, GRID));
			for (let point = 0; point < 200; point++) {
				// A place on a point of each band's own grid needs no blend across the grid.
				const k = (point * 7919) % (GRID * GRID);
				for (let b = 0; b < BANDS.length; b++) {
					const { tile, height } = BANDS[b] as OceanBand;
					const [x, z] = [((k % GRID) / GRID) * tile, (Math.floor(k / GRID) / GRID) * tile];
					const want = ((fields[b] as Float64Array)[k] as number) * (height / 4);
					worst = Math.max(worst, Math.abs(read(sea, x, z, t, b) - want));
				}
			}
		}
		expect(worst).toBeLessThan(0.001);
	});

	test('they move with no jump where one step takes over from another', () => {
		const sea = new SeaHeights(BANDS, spectra);
		for (let step = 1; step < 12; step++) {
			const [x, z, at] = [step * 13.7, step * -4.1, step * MOTION_STEP];
			const heights = [-2e-6, -1e-6, 1e-6, 2e-6].map((d) => read(sea, x, z, at + d));
			const [a, b, c, d] = heights as [number, number, number, number];
			expect(Math.abs(c - b)).toBeLessThan(5e-5);
			// The speed on both sides, in meters a second.
			expect(Math.abs((d - c - (b - a)) / 1e-6)).toBeLessThan(0.01);
		}
	});

	test('they depend on the time alone, not on the frames before', () => {
		const running = new SeaHeights(BANDS, spectra);
		for (let frame = 0; frame < 90; frame++) {
			running.prepare([frame / 60]);
			read(running, 3, 4, frame / 60);
		}
		const jumped = new SeaHeights(BANDS, spectra);
		expect(read(running, 3, 4, 1.51)).toBe(read(jumped, 3, 4, 1.51));
		// The time may also go back.
		expect(read(running, 3, 4, 0.2)).toBe(read(new SeaHeights(BANDS, spectra), 3, 4, 0.2));
	});

	test('a tile repeats, on both sides of zero', () => {
		const sea = new SeaHeights(BANDS, spectra);
		const { tile } = BANDS[1] as OceanBand;
		const here = read(sea, 3.3, 1.7, 2, 1);
		expect(read(sea, 3.3 + tile, 1.7 - tile, 2, 1)).toBeCloseTo(here, 9);
		expect(read(sea, 3.3 - 2 * tile, 1.7, 2, 1)).toBeCloseTo(here, 9);
	});

	test('a time that is not finite spoils no later read', () => {
		const sea = new SeaHeights(BANDS, spectra);
		const heights = () => [0, 0.05, 0.31].map((t) => read(sea, 3.3, 1.7, t));
		const before = heights();
		for (const time of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			expect(read(sea, 3.3, 1.7, time)).toBeNaN();
			sea.prepare([time]);
			expect(heights()).toEqual(before);
		}
		// The first read of a sea may be the bad one.
		const fresh = new SeaHeights(BANDS, spectra);
		read(fresh, 3.3, 1.7, Number.NaN);
		expect(read(fresh, 3.3, 1.7, 0.05)).toBe(before[1] as number);
	});

	test('no frame pays for more than one transform once a page reads', () => {
		const sea = new SeaHeights(BANDS, spectra);
		let transforms = 0;
		// Each transform takes its time from the sea's own list, so a list that counts shows them.
		const at = (sea as unknown as { at: Float64Array }).at;
		const counting = new Proxy(at, {
			set(list, key, value) {
				if (key === '0') transforms++;
				list[Number(key)] = value;
				return true;
			},
			get: (list, key) => list[Number(key)],
		});
		(sea as unknown as { at: Float64Array }).at = counting;
		const frames: number[] = [];
		for (let frame = 0; frame < 300; frame++) {
			const before = transforms;
			sea.prepare([frame / 60]);
			read(sea, 1, 2, frame / 60);
			frames.push(transforms - before);
		}
		// The first read has nothing to go on. Three bands then take a transform each step.
		expect(frames[0]).toBe(6);
		expect(Math.max(...frames.slice(1))).toBe(1);
		expect(transforms).toBe(6 + (3 * 5) / MOTION_STEP);
		// A page that stops to read stops to pay.
		for (let frame = 400; frame < 700; frame++) sea.prepare([frame / 60]);
		expect(transforms).toBe(6 + (3 * 5) / MOTION_STEP);
	});
});

describe('the shaders', () => {
	test('the compute form and the WebGL2 fragment form hold one transform', () => {
		// The shader build resolves only the engine's library, so the two forms carry copies, and this
		// keeps them equal.
		expect(marked(new URL('./fft.fallback.wgsl', import.meta.url), 'wave-transform')).toBe(
			marked(new URL('./fft.wgsl', import.meta.url), 'wave-transform'),
		);
		expect(marked(new URL('./bands.fallback.wgsl', import.meta.url), 'band-field')).toBe(
			marked(new URL('./bands.wgsl', import.meta.url), 'band-field'),
		);
	});

	test('the shaders’ stage count is the module’s', () => {
		const text = marked(new URL('./fft.wgsl', import.meta.url), 'wave-transform');
		const stages = /const WAVE_STAGES: i32 = (\d+);/.exec(text);
		expect(Number(stages?.[1])).toBe(STAGES);
		expect(PASSES).toBe(STAGES * 2);
		expect(GRID).toBe(2 ** STAGES);
	});
});
