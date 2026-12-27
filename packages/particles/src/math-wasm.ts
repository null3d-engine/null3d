// The particles add-on's per-frame system and matrix math in its WebAssembly module. The frame's
// numbers and the matrix inverse run in Rust once the module has loaded, with the TypeScript form
// as the loading and test fallback. The module keeps fixed buffers, so a call in every frame
// allocates nothing.

/** What the particles module's exports hold. */
interface ParticleExports {
	readonly memory: WebAssembly.Memory;
	particle_frames(): number;
	particle_input(): number;
	particle_frame(emitting: number, prewarm: number): void;
	mat_input(): number;
	mat_output(): number;
	mat_invert(): number;
}

/** The loaded particles math: its buffers and the calls over them. */
export interface ParticleMath {
	/**
	 * What the next `frame` takes: the system's time, the step, the rate, the count emitted so far and
	 * the longest lifetime. A list carries them because the browser makes an object for each fraction
	 * that crosses into the module.
	 */
	readonly input: Float64Array;
	/** The five numbers that one frame gives the core's emitter. The second is the new time. */
	readonly frames: Float64Array;
	/** Computes the frame's numbers from `input`. `emitting` and `prewarm` are 1 or 0. */
	frame(emitting: number, prewarm: number): void;
	/** Inverts a 4x4 matrix into `out`, as the engine's matrix inverse. */
	invert(source: Float64Array, out: Float64Array): void;
}

let instance: ParticleMath | undefined;
let pending: Promise<void> | undefined;
let started = false;

/** Makes the calls over an instance of the particles module, for the loader and parity tests. */
export function createParticleMath(module: WebAssembly.Instance): ParticleMath {
	const exports = module.exports as unknown as ParticleExports;
	const buffer = exports.memory.buffer;
	const frames = new Float64Array(buffer, exports.particle_frames(), 5);
	const input = new Float64Array(buffer, exports.particle_input(), 5);
	const matrix = new Float64Array(buffer, exports.mat_input(), 16);
	const output = new Float64Array(buffer, exports.mat_output(), 16);
	return {
		input,
		frames,
		frame: (emitting, prewarm) => exports.particle_frame(emitting, prewarm),
		invert(source, out) {
			matrix.set(source);
			exports.mat_invert();
			out.set(output);
		},
	};
}

/** The particles math once its module has loaded, or undefined while the TypeScript form runs. */
export function particleMath(): ParticleMath | undefined {
	return instance;
}

/** @internal Replaces the loaded module for a test. */
export function useParticleMath(math: ParticleMath | undefined): void {
	instance = math;
}

/** Starts downloading the particles module once, after the sketch starts. */
export function startParticleMath(): void {
	if (started) return;
	started = true;
	const address = new URL('../dist/particles.wasm', import.meta.url);
	if (address.protocol === 'file:') return;
	pending = fetch(address)
		.then((response) => {
			if (!response.ok) throw new Error(`particles math: ${response.status} for ${address.href}`);
			return response.arrayBuffer();
		})
		.then((bytes) => WebAssembly.compile(bytes))
		.then((module) => {
			instance = createParticleMath(new WebAssembly.Instance(module, {}));
		})
		.catch(() => {
			// A module that cannot load leaves the TypeScript form in place.
		});
}

/** Resolves when the background start has finished, for tests that wait on the loader. */
export function particleMathReady(): Promise<void> {
	startParticleMath();
	return pending ?? Promise.resolve();
}
