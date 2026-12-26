// The water add-on's per-frame math in its WebAssembly module. The surface height, a river body's
// segment searches and the underwater view's axes run in Rust once the module has loaded, with the
// TypeScript form as the loading and test fallback. The module keeps fixed buffers, so a call in
// every frame allocates nothing. The calls carry whole numbers only: the browser makes an object for
// each fraction that crosses into the module. So the fractions go through the module's own floats,
// and the calls here take lists.

/** The nine floats of one uploaded middle-line segment. */
export const RIVER_SEGMENT_FLOATS = 9;

/** The most segments all bodies may upload together, as the module holds. */
export const MAX_RIVER_SEGMENTS = 2048;

/** What the water module's exports hold. */
interface WaterExports {
	readonly memory: WebAssembly.Memory;
	input(): number;
	output(): number;
	wave_height(): void;
	river_buffer(): number;
	river_reserve(count: number): number;
	river_contains(offset: number, count: number): number;
	river_current(offset: number, count: number): void;
	river_depth(offset: number, count: number): void;
	underwater_frame(): void;
}

/** The loaded water math: its buffers and the calls over them. */
export interface WaterMath {
	/** The uploaded middle-line segments, written once for each river body. */
	readonly riverData: Float64Array;
	/**
	 * Writes the surface height at the x, z and time in `place` into `out[0]`. The settings are the
	 * level, the ripple and the amplitude.
	 */
	waveHeight(
		place: ArrayLike<number>,
		settings: ArrayLike<number>,
		current: ArrayLike<number>,
		out: Float64Array,
	): void;
	/** Reserves room for a river's segments and answers the first index, or -1 when full. */
	reserveRiver(count: number): number;
	/** True when a point lies over the uploaded segments. */
	riverContains(offset: number, count: number, place: ArrayLike<number>): boolean;
	/** Writes a river's current at a point into `out`. */
	riverCurrent(
		offset: number,
		count: number,
		place: ArrayLike<number>,
		speed: number,
		out: [number, number],
	): void;
	/** The bed depth at a point in the uploaded segments. */
	riverDepth(offset: number, count: number, place: ArrayLike<number>): number;
	/** Writes the underwater view's axes, tint and caustics into `out`. */
	underwaterFrame(
		turn: ArrayLike<number>,
		air: ArrayLike<number>,
		light: ArrayLike<number>,
		color: ArrayLike<number>,
		out: Float64Array,
	): void;
}

let instance: WaterMath | undefined;
let pending: Promise<void> | undefined;
let started = false;

/** Makes the calls over an instance of the water module, for the loader and the parity tests. */
export function createWaterMath(module: WebAssembly.Instance): WaterMath {
	const exports = module.exports as unknown as WaterExports;
	const buffer = exports.memory.buffer;
	const input = new Float64Array(buffer, exports.input(), 13);
	const output = new Float64Array(buffer, exports.output(), 15);
	const riverData = new Float64Array(
		buffer,
		exports.river_buffer(),
		MAX_RIVER_SEGMENTS * RIVER_SEGMENT_FLOATS,
	);
	const givePoint = (place: ArrayLike<number>) => {
		input[0] = place[0] as number;
		input[1] = place[1] as number;
	};
	return {
		riverData,
		waveHeight(place, settings, current, out) {
			givePoint(place);
			input[2] = place[2] as number;
			input[3] = settings[0] as number;
			input[4] = settings[1] as number;
			input[5] = settings[2] as number;
			input[6] = current[0] as number;
			input[7] = current[1] as number;
			exports.wave_height();
			out[0] = output[0] as number;
		},
		reserveRiver(count) {
			const offset = exports.river_reserve(count);
			return offset < 0 ? -1 : offset;
		},
		riverContains(offset, count, place) {
			givePoint(place);
			return exports.river_contains(offset, count) !== 0;
		},
		riverCurrent(offset, count, place, speed, out) {
			givePoint(place);
			input[2] = speed;
			exports.river_current(offset, count);
			out[0] = output[0] as number;
			out[1] = output[1] as number;
		},
		riverDepth(offset, count, place) {
			givePoint(place);
			exports.river_depth(offset, count);
			return output[0] as number;
		},
		underwaterFrame(turn, air, light, color, out) {
			for (let k = 0; k < 4; k++) input[k] = turn[k] as number;
			for (let k = 0; k < 3; k++) {
				input[4 + k] = air[k] as number;
				input[7 + k] = light[k] as number;
				input[10 + k] = color[k] as number;
			}
			exports.underwater_frame();
			for (let k = 0; k < 15; k++) out[k] = output[k] as number;
		},
	};
}

/** The water math once its module has loaded, or undefined while the TypeScript form runs. */
export function waterMath(): WaterMath | undefined {
	return instance;
}

/** @internal Replaces the loaded module for a test. */
export function useWaterMath(math: WaterMath | undefined): void {
	instance = math;
}

/** Starts downloading the water module once, after the sketch starts. */
export function startWaterMath(): void {
	if (started) return;
	started = true;
	const address = new URL('../dist/water.wasm', import.meta.url);
	if (address.protocol === 'file:') return;
	pending = fetch(address)
		.then((response) => {
			if (!response.ok) throw new Error(`water math: ${response.status} for ${address.href}`);
			return response.arrayBuffer();
		})
		.then((bytes) => WebAssembly.compile(bytes))
		.then((module) => {
			instance = createWaterMath(new WebAssembly.Instance(module, {}));
		})
		.catch(() => {
			// A module that cannot load leaves the TypeScript form in place.
		});
}

/** Resolves when the background start has finished, for tests that wait on the loader. */
export function waterMathReady(): Promise<void> {
	startWaterMath();
	return pending ?? Promise.resolve();
}
