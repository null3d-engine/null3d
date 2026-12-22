// The wind add-on's per-frame math in its WebAssembly module. The analytic field runs in Rust once
// the module has loaded, and the TypeScript form stays as the loading and test fallback, with the
// same numbers. The module holds the settings, the ring and the solver's values in fixed buffers,
// so a call in every frame allocates nothing.

/** What the wind module's exports hold. */
interface WindExports {
	readonly memory: WebAssembly.Memory;
	wind_state(): number;
	wind_values(): number;
	wind_solved(): number;
	wind_sample(x: number, y: number, z: number, time: number): number;
	wind_update(
		step: number,
		pressure: number,
		cameraX: number,
		cameraZ: number,
		box: number,
		pushRadius: number,
		now: number,
		solved: number,
		drawn: number,
		held: number,
	): number;
}

/** The loaded wind math: its buffers and the calls over them. */
export interface WindMath {
	/** The 33 fields that the add-on writes when its settings or ring change. */
	readonly state: Float64Array;
	/** The solver's 32 values, written by `update`. */
	readonly values: Float64Array;
	/** Writes the air's velocity at a place into `out`. */
	sample(x: number, y: number, z: number, time: number, out: [number, number, number]): void;
	/** Builds the frame's solver values, writes the new solved time and answers the owed runs. */
	update(
		step: number,
		pressure: number,
		cameraX: number,
		cameraZ: number,
		box: number,
		pushRadius: number,
		now: number,
		solved: number,
		drawn: number,
		held: number,
	): number;
	/** The time the air has run to after the last update. */
	solved(): number;
}

let instance: WindMath | undefined;
let pending: Promise<void> | undefined;
let started = false;

/** Makes the calls over an instance of the wind module, for the loader and the parity tests. */
export function createWindMath(module: WebAssembly.Instance): WindMath {
	const exports = module.exports as unknown as WindExports;
	const buffer = exports.memory.buffer;
	const state = new Float64Array(buffer, exports.wind_state(), 33);
	const values = new Float64Array(buffer, exports.wind_values(), 32);
	const solvedView = new Float64Array(buffer, exports.wind_solved(), 1);
	let outView: Float64Array | undefined;
	let outAt = 0;
	return {
		state,
		values,
		sample(x, y, z, time, out) {
			const at = exports.wind_sample(x, y, z, time);
			if (at !== outAt || outView === undefined) {
				outAt = at;
				outView = new Float64Array(exports.memory.buffer, at, 3);
			}
			out[0] = outView[0] as number;
			out[1] = outView[1] as number;
			out[2] = outView[2] as number;
		},
		update(step, pressure, cameraX, cameraZ, box, pushRadius, now, solved, drawn, held) {
			return exports.wind_update(
				step,
				pressure,
				cameraX,
				cameraZ,
				box,
				pushRadius,
				now,
				solved,
				drawn,
				held,
			);
		},
		solved() {
			return solvedView[0] as number;
		},
	};
}

/** The wind math once its module has loaded, or undefined while the TypeScript form runs. */
export function windMath(): WindMath | undefined {
	return instance;
}

/** @internal Replaces the loaded module for a test. */
export function useWindMath(math: WindMath | undefined): void {
	instance = math;
}

/** Starts downloading the wind module once, after the sketch starts. */
export function startWindMath(): void {
	if (started) return;
	started = true;
	const address = new URL('../dist/wind.wasm', import.meta.url);
	// A test or a tool that reads the source from disk runs the TypeScript form.
	if (address.protocol === 'file:') return;
	pending = fetch(address)
		.then((response) => {
			if (!response.ok) throw new Error(`wind math: ${response.status} for ${address.href}`);
			return response.arrayBuffer();
		})
		.then((bytes) => WebAssembly.compile(bytes))
		.then((module) => {
			instance = createWindMath(new WebAssembly.Instance(module, {}));
		})
		.catch(() => {
			// A module that cannot load leaves the TypeScript form in place.
		});
}

/** Resolves when the background start has finished, for tests that wait on the loader. */
export function windMathReady(): Promise<void> {
	startWindMath();
	return pending ?? Promise.resolve();
}
