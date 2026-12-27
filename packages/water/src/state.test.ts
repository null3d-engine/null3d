import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { SketchContext } from '@null3d/engine';
import {
	createWaterState,
	MAX_PUSHES,
	STATE_DAMPING,
	STATE_DT,
	STATE_FOAM_LIFE,
	STATE_SPEED,
	type StatePushStep,
	StateReference,
	type StateSettings,
} from './state';

/** The text between two markers of a file, trimmed. */
function marked(file: URL, name: string): string {
	const text = readFileSync(file, 'utf8');
	const start = text.indexOf(`// <${name}>`);
	const end = text.indexOf(`// </${name}>`);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	return text.slice(start + `// <${name}>`.length, end).trim();
}

const compute = new URL('./state.wgsl', import.meta.url);
const fallback = new URL('./state.fallback.wgsl', import.meta.url);

/** A square grid of one-meter cells, with no flow unless a test gives one. */
function settings(over: Partial<StateSettings> = {}): StateSettings {
	return {
		origin: [0, 0],
		size: [32, 32],
		width: 32,
		height: 32,
		dt: STATE_DT,
		speed: STATE_SPEED,
		damping: STATE_DAMPING,
		foamDecay: Math.LN2 / STATE_FOAM_LIFE,
		...over,
	};
}

/** The height at a texel. */
function heightAt(grid: StateReference, x: number, y: number): number {
	return grid.state[(y * 32 + x) * 4] as number;
}

/** The foam at a texel. */
function foamAt(grid: StateReference, x: number, y: number): number {
	return grid.state[(y * 32 + x) * 4 + 2] as number;
}

/** The largest absolute value of one channel over the grid. */
function peak(grid: StateReference, channel: number): number {
	let most = 0;
	for (let at = channel; at < grid.state.length; at += 4)
		most = Math.max(most, Math.abs(grid.state[at] as number));
	return most;
}

/** One steady push at the middle of the grid. */
const MIDDLE: StatePushStep = { x: 16.5, z: 16.5, radius: 3, accel: 2, foam: 0 };

/** A sketch context whose pass and textures are stubbed out to record what the add-on gives them. */
function context(record: {
	passes?: unknown[];
	textures?: unknown[];
	steps?: number[];
	uniforms?: unknown[][];
	removed?: unknown[];
}): SketchContext {
	const pass = { enabled: true, live: true, name: 'water-state', place: 1 };
	const texture = { destroy: () => {}, update: () => {} };
	return {
		render: {
			addPass: (given: unknown) => {
				record.passes?.push(given);
				return pass;
			},
			removePass: (given: unknown) => record.removed?.push(given),
			setPassUniforms: (_pass: unknown, values: number[]) => record.uniforms?.push([...values]),
			setPassSteps: (_pass: unknown, steps: number) => record.steps?.push(steps),
		},
		textures: {
			fromPass: () => texture,
			fromData: (given: unknown) => {
				record.textures?.push(given);
				return texture;
			},
		},
	} as unknown as SketchContext;
}

describe('the shaders', () => {
	test('the compute form and the WebGL2 fragment form hold one solver', () => {
		expect(marked(fallback, 'water-state-solver')).toBe(marked(compute, 'water-state-solver'));
	});

	test('the shader constants are the TypeScript form’s', () => {
		const solver = marked(compute, 'water-state-solver');
		const constant = (name: string): number => {
			const match = new RegExp(`const ${name}: (?:f32|i32) = ([0-9.]+);`).exec(solver);
			expect(match).not.toBeNull();
			return Number(match?.[1]);
		};
		expect(constant('STATE_FOAM_HALF_LIFE')).toBe(STATE_FOAM_LIFE);
		// The pass's values keep their slots: three vectors hold the box and settings.
		for (const file of ['state.wgsl', 'state.fallback.wgsl'])
			expect(readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')).toContain(
				'let box = grid_box(',
			);
		expect(marked(compute, 'water-state-solver')).toContain('i32(u2.w + 0.5)');
	});

	test('both forms write the four state channels in the same order', () => {
		for (const file of [compute, fallback]) {
			const text = readFileSync(file, 'utf8');
			expect(text).toContain('vec4f(next.height, next.velocity, next.foam, next.age)');
		}
	});
});

describe('the solver on this thread', () => {
	test('a push lifts the surface about its middle and the wave fades after it stops', () => {
		const grid = new StateReference(settings());
		for (let step = 0; step < 60; step++) grid.step([MIDDLE]);
		expect(heightAt(grid, 16, 16)).toBeGreaterThan(0.001);
		expect(heightAt(grid, 16, 16)).toBeGreaterThan(heightAt(grid, 3, 3) as number);
		// A push stopped leaves the wave ringing and then settling toward zero.
		const ring = peak(grid, 0);
		for (let step = 0; step < 300; step++) grid.step([]);
		expect(peak(grid, 0)).toBeLessThan(ring);
		for (let step = 0; step < 1800; step++) grid.step([]);
		expect(peak(grid, 0)).toBeLessThan(0.01);
		expect(peak(grid, 1)).toBeLessThan(0.02);
	});

	test('the border fades the state to nothing, so the box does not reflect', () => {
		const grid = new StateReference(settings());
		for (let step = 0; step < 60; step++) grid.step([MIDDLE]);
		for (let at = 0; at < 32; at++) {
			expect(heightAt(grid, 0, at)).toBe(0);
			expect(heightAt(grid, 31, at)).toBe(0);
			expect(heightAt(grid, at, 0)).toBe(0);
			expect(heightAt(grid, at, 31)).toBe(0);
		}
	});

	test('foam drifts along the current and halves in its life', () => {
		const flow = new Float32Array(64 * 64 * 4);
		for (let at = 0; at < flow.length; at += 4) flow[at] = 2;
		const grid = new StateReference(settings(), flow);
		grid.step([{ ...MIDDLE, x: 10.5, z: 16.5, accel: 0, foam: 1 }]);
		const start = 10.5;
		for (let step = 0; step < 60; step++) grid.step([]);
		// Two meters a second over a second carries it about two cells downstream.
		let best = 0;
		let where = 0;
		for (let x = 0; x < 32; x++) {
			const value = foamAt(grid, x, 16);
			if (value > best) {
				best = value;
				where = x;
			}
		}
		expect(where).toBeGreaterThan(11);
		expect(where).toBeLessThanOrEqual(13);
		expect(best).toBeGreaterThan(0.15);
		expect(best).toBeLessThanOrEqual(1);
		expect(start).toBeLessThan(where);
		// With nothing feeding it, a half life of six seconds halves the foam in six seconds.
		const still = new StateReference(settings());
		still.step([{ ...MIDDLE, accel: 0, foam: 1 }]);
		still.step([]);
		const before = foamAt(still, 16, 16);
		for (let step = 0; step < 6 * 60; step++) still.step([]);
		expect(foamAt(still, 16, 16)).toBeLessThan(before * 0.55);
		expect(foamAt(still, 16, 16)).toBeGreaterThan(before * 0.45);
	});

	test('a push that only feeds foam leaves the surface still', () => {
		const grid = new StateReference(settings());
		for (let step = 0; step < 6; step++) grid.step([{ ...MIDDLE, accel: 0, foam: 0.8 }]);
		expect(peak(grid, 0)).toBe(0);
		expect(foamAt(grid, 16, 16)).toBeCloseTo(0.8, 5);
	});
});

describe('createWaterState', () => {
	test('it makes one history compute pass with a WebGL2 fallback and two textures', () => {
		const record = {
			passes: [] as unknown[],
			textures: [] as unknown[],
			uniforms: [] as unknown[][],
			steps: [] as number[],
			removed: [] as unknown[],
		};
		const ctx = context(record);
		const state = createWaterState(ctx, {
			origin: [-10, -5],
			size: [20, 10],
			width: 64,
			height: 32,
			steps: 2,
		});
		const pass = record.passes[0] as Record<string, unknown>;
		expect(pass.kind).toBe('compute');
		expect(pass.history).toBe(true);
		expect(pass.format).toBe('rgba16float');
		expect(pass.steps).toBe(2);
		expect(pass.size).toEqual([64, 32]);
		expect(pass.fallback).toBeDefined();
		expect(record.textures.length).toBe(2);
		expect(state.cell).toEqual([20 / 64, 10 / 32]);
		state.update();
		expect(record.uniforms.length).toBe(1);
		expect((record.uniforms[0] as number[])[0]).toBe(-10);
		expect((record.uniforms[0] as number[])[11]).toBe(0);
		state.setSteps(4);
		expect(record.steps).toEqual([4]);
		state.destroy();
		expect(record.removed).toEqual([state.pass]);
	});

	test('pushes reach the uniform count and clear after the frame', () => {
		const record = { uniforms: [] as unknown[][], textures: [] as unknown[] };
		const state = createWaterState(context(record), {
			origin: [0, 0],
			size: [16, 16],
			width: 32,
			height: 32,
		});
		state.push({ x: 4, z: 5, radius: 1, strength: 2, foam: 0.5 });
		state.update();
		expect((record.uniforms[0] as number[])[11]).toBe(1);
		state.update();
		expect((record.uniforms[1] as number[])[11]).toBe(0);
		for (let i = 0; i < MAX_PUSHES; i++) state.push({ x: 0, z: 0, radius: 1, strength: 1 });
		expect(() => state.push({ x: 0, z: 0, radius: 1, strength: 1 })).toThrow(/256 pushes/);
		state.clearPushes();
	});

	test('it refuses options outside the solver’s range', () => {
		const ctx = context({});
		expect(() => createWaterState(ctx, { origin: [0, 0], size: [0, 10] })).toThrow(/size above 0/);
		expect(() => createWaterState(ctx, { origin: [0, 0], size: [10, 10], width: 7 })).toThrow(
			/8 to 512/,
		);
		expect(() => createWaterState(ctx, { origin: [0, 0], size: [10, 10], steps: 9 })).toThrow(
			/1 to 8 runs/,
		);
		expect(() =>
			createWaterState(ctx, {
				origin: [0, 0],
				size: [10, 10],
				width: 512,
				height: 512,
				speed: 5,
				dt: STATE_DT,
			}),
		).toThrow(/too fine/);
		expect(() => createWaterState(ctx, { origin: [0, 0], size: [10, 10], foamLife: 0 })).toThrow(
			/foam life/,
		);
	});

	test('the flow map is sampled once from the current the options give', () => {
		const record = { textures: [] as unknown[] };
		let calls = 0;
		const state = createWaterState(context(record), {
			origin: [0, 0],
			size: [16, 16],
			width: 32,
			height: 32,
			flow: {
				currentAt: (_x, _z, out) => {
					calls++;
					out[0] = 0.5;
					out[1] = -0.25;
				},
			},
		});
		expect(calls).toBe(64 * 64);
		const flowTexture = record.textures[0] as {
			width: number;
			height: number;
			data: Float32Array;
		};
		expect(flowTexture.width).toBe(64);
		expect(flowTexture.data[0]).toBeCloseTo(0.5, 3);
		expect(flowTexture.data[1]).toBeCloseTo(-0.25, 3);
		state.destroy();
	});
});
