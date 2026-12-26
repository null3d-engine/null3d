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
	wind_input(): number;
	wind_sample(): number;
	wind_update(drawn: number, held: number): number;
}

/** The loaded wind math: its buffers and the calls over them. */
export interface WindMath {
	/** The 33 fields that the add-on writes when its settings or ring change. */
	readonly state: Float64Array;
	/** The solver's 32 values, written by `update`. */
	readonly values: Float64Array;
	/** The time that the air has run to after the last update, in the first element. */
	readonly solved: Float64Array;
	/**
	 * What the next call takes. A list carries it because the browser makes an object for each
	 * fraction that crosses into the module. `sample` takes the place's x, y and z, and the time.
	 * `update` takes the step, the pressure's steps, the camera's x and z, the box's size, the push
	 * radius, the time, and the time that the air has run to.
	 */
	readonly input: Float64Array;
	/** Writes the air's velocity at the place and time in `input` into `out`. */
	sample(out: [number, number, number]): void;
	/**
	 * Builds the frame's solver values from `input`, writes the new solved time and answers the owed
	 * runs. `drawn` and `held` are 1 or 0.
	 */
	update(drawn: number, held: number): number;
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
	const solved = new Float64Array(buffer, exports.wind_solved(), 1);
	const input = new Float64Array(buffer, exports.wind_input(), 8);
	const velocity = new Float64Array(buffer, exports.wind_sample(), 3);
	return {
		state,
		values,
		solved,
		input,
		sample(out) {
			exports.wind_sample();
			out[0] = velocity[0] as number;
			out[1] = velocity[1] as number;
			out[2] = velocity[2] as number;
		},
		update: (drawn, held) => exports.wind_update(drawn, held),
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
