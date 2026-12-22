// The water add-on's per-frame math in its WebAssembly module. The surface height, a river body's
// segment searches and the underwater view's axes run in Rust once the module has loaded, with the
// TypeScript form as the loading and test fallback. The module keeps fixed buffers, so a call in
// every frame allocates nothing.

/** The nine floats of one uploaded middle-line segment. */
export const RIVER_SEGMENT_FLOATS = 9;

/** The most segments all bodies may upload together, as the module holds. */
export const MAX_RIVER_SEGMENTS = 2048;

/** What the water module's exports hold. */
interface WaterExports {
	readonly memory: WebAssembly.Memory;
	wave_height(
		x: number,
		z: number,
		t: number,
		level: number,
		ripple: number,
		waveAmplitude: number,
		currentX: number,
		currentZ: number,
	): number;
	river_buffer(): number;
	river_reserve(count: number): number;
	river_contains(offset: number, count: number, x: number, z: number): number;
	river_current(offset: number, count: number, x: number, z: number, speed: number): number;
	river_depth(offset: number, count: number, x: number, z: number): number;
	underwater_frame(
		qx: number,
		qy: number,
		qz: number,
		qw: number,
		airR: number,
		airG: number,
		airB: number,
		lightR: number,
		lightG: number,
		lightB: number,
		colorR: number,
		colorG: number,
		colorB: number,
	): number;
}

/** The loaded water math: its buffers and the calls over them. */
export interface WaterMath {
	/** The uploaded middle-line segments, written once for each river body. */
	readonly riverData: Float64Array;
	/** The surface height at a place and a time. */
	waveHeight(
		x: number,
		z: number,
		t: number,
		level: number,
		ripple: number,
		waveAmplitude: number,
		currentX: number,
		currentZ: number,
	): number;
	/** Reserves room for a river's segments and answers the first index, or -1 when full. */
	reserveRiver(count: number): number;
	/** True when a point lies over the uploaded segments. */
	riverContains(offset: number, count: number, x: number, z: number): boolean;
	/** Writes a river's current at a point into `out`. */
	riverCurrent(
		offset: number,
		count: number,
		x: number,
		z: number,
		speed: number,
		out: [number, number],
	): void;
	/** The bed depth at a point in the uploaded segments. */
	riverDepth(offset: number, count: number, x: number, z: number): number;
	/** Writes the underwater view's axes, tint and caustics into `out`. */
	underwaterFrame(
		qx: number,
		qy: number,
		qz: number,
		qw: number,
		air: readonly number[],
		light: readonly number[],
		color: readonly number[],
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
	/** The address and view of the last current answer for this instance. */
	let currentOutAt = -1;
	let currentOutView: Float64Array | undefined;
	const riverData = new Float64Array(
		buffer,
		exports.river_buffer(),
		MAX_RIVER_SEGMENTS * RIVER_SEGMENT_FLOATS,
	);
	const underwaterView = new Float64Array(
		buffer,
		exports.underwater_frame(0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0),
		15,
	);
	return {
		riverData,
		waveHeight: (x, z, t, level, ripple, waveAmplitude, currentX, currentZ) =>
			exports.wave_height(x, z, t, level, ripple, waveAmplitude, currentX, currentZ),
		reserveRiver(count) {
			const offset = exports.river_reserve(count);
			return offset < 0 ? -1 : offset;
		},
		riverContains: (offset, count, x, z) => exports.river_contains(offset, count, x, z) !== 0,
		riverCurrent(offset, count, x, z, speed, out) {
			const at = exports.river_current(offset, count, x, z, speed);
			if (at !== currentOutAt || currentOutView === undefined) {
				currentOutAt = at;
				currentOutView = new Float64Array(exports.memory.buffer, at, 2);
			}
			out[0] = currentOutView[0] as number;
			out[1] = currentOutView[1] as number;
		},
		riverDepth: (offset, count, x, z) => exports.river_depth(offset, count, x, z),
		underwaterFrame(qx, qy, qz, qw, air, light, color, out) {
			exports.underwater_frame(
				qx,
				qy,
				qz,
				qw,
				air[0] as number,
				air[1] as number,
				air[2] as number,
				light[0] as number,
				light[1] as number,
				light[2] as number,
				color[0] as number,
				color[1] as number,
				color[2] as number,
			);
			for (let k = 0; k < 15; k++) out[k] = underwaterView[k] as number;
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
