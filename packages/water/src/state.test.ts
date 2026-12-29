import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { SketchContext } from '@null3d/engine';
import {
	createWaterState,
	holdsState,
	MAX_PUSHES,
	MAX_STATE_SECONDS,
	STATE_BUDGET_MIN,
	STATE_BUDGET_MS,
	STATE_DAMPING,
	STATE_DT,
	STATE_FOAM_LIFE,
	STATE_GRID_SIDE,
	STATE_GRID_SIDE_WEBGL2,
	STATE_SPEED,
	STATE_STEPS,
	STATE_STEPS_WEBGL2,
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

type Preset = 'low' | 'medium' | 'high' | 'ultra';

interface Recorded {
	passes?: unknown[];
	textures?: unknown[];
	steps?: number[];
	uniforms?: unknown[][];
	removed?: unknown[];
	removedPasses?: unknown[];
	budgets?: { name: string; ms: number; min: number; scale: number }[];
	enabled?: boolean[];
	pushes?: Float32Array[];
}

/** A sketch context whose pass, textures, clock, quality and engine are stubbed out. */
function context(
	record: Recorded,
	options: {
		preset?: Preset;
		tier?: string;
		hdr?: boolean;
		held?: boolean;
	} = {},
) {
	const pass = { enabled: true, live: true, name: 'water-state', place: 1, steps: 0 };
	const passTextures: { layer: number; destroy(): void }[] = [];
	const engine = {
		capabilities: { tier: options.tier ?? 'webgpu', hdr: options.hdr ?? true },
		held: options.held ?? false,
	};
	const time = { now: 0, dt: 1 / 60, frame: 0, held: false, drawn: true };
	const handlers = new Set<() => void>();
	const budgetScales = new Set<(scale: number) => void>();
	let currentScale = 1;
	const quality = {
		preset: options.preset ?? 'high',
		settings: {},
		governor: { lowest: false },
		setBudget: (given: {
			name: string;
			ms: number;
			min?: number;
			onScale?: (scale: number) => void;
		}) => {
			const handler = given.onScale;
			const entry = {
				name: given.name,
				ms: given.ms,
				min: given.min ?? 0,
				get scale() {
					return currentScale;
				},
				remove() {
					if (handler) budgetScales.delete(handler);
				},
			};
			record.budgets?.push(entry);
			if (handler) budgetScales.add(handler);
			return entry;
		},
		onChange: (handler: () => void) => {
			handlers.add(handler);
			return () => handlers.delete(handler);
		},
		/** Moves to another preset and runs the quality handlers. */
		setPreset(next: Preset) {
			quality.preset = next;
			for (const handler of [...handlers]) handler();
		},
		/** Turns the governor's budget step to a share and runs its handlers. */
		scale(scale: number) {
			currentScale = scale;
			for (const handler of [...budgetScales]) handler(scale);
		},
	};
	const textures = {
		fromPass: (given: unknown) => {
			const made = { layer: 0, destroy() {}, pass: given };
			passTextures.push(made);
			return made;
		},
		fromData: (given: { data: Float32Array; width: number; height: number }) => {
			record.textures?.push(given);
			const made = {
				layer: 0,
				width: given.width,
				height: given.height,
				last: given.data,
				destroy() {},
				update(data: Float32Array) {
					made.last = new Float32Array(data);
					record.pushes?.push(new Float32Array(data));
				},
			};
			return made;
		},
	};
	const ctx = {
		render: {
			addPass: (given: Record<string, unknown>) => {
				record.passes?.push(given);
				const made = { ...pass, steps: given.steps as number, size: given.size };
				return made;
			},
			removePass: (given: unknown) => {
				record.removed?.push(given);
				record.removedPasses?.push(given);
			},
			setPassUniforms: (_pass: unknown, values: number[]) => record.uniforms?.push([...values]),
			setPassSteps: (_pass: unknown, steps: number) => record.steps?.push(steps),
			setPassEnabled: (_pass: unknown, on: boolean) => record.enabled?.push(on),
		},
		textures,
		engine,
		time,
		quality,
	} as unknown as SketchContext;
	return { ctx, quality, engine, time };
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
		const record: Recorded = {
			passes: [],
			textures: [],
			uniforms: [],
			steps: [],
			removed: [],
		};
		const { ctx, time } = context(record);
		const state = createWaterState(ctx, {
			origin: [-10, -5],
			size: [20, 10],
			width: 64,
			height: 32,
			steps: 2,
		});
		const pass = record.passes?.[0] as Record<string, unknown>;
		expect(pass.kind).toBe('compute');
		expect(pass.history).toBe(true);
		expect(pass.format).toBe('rgba16float');
		expect(pass.steps).toBe(0);
		expect(pass.size).toEqual([64, 32]);
		expect(pass.fallback).toBeDefined();
		expect(record.textures?.length).toBe(2);
		expect(state.cell).toEqual([20 / 64, 10 / 32]);
		state.update();
		expect(record.uniforms?.length).toBe(1);
		expect(((record.uniforms as number[][])[0] as number[])[0]).toBe(-10);
		expect(((record.uniforms as number[][])[0] as number[])[11]).toBe(0);
		state.setSteps(4);
		time.now += 4 * STATE_DT;
		state.update();
		expect(record.steps?.at(-1)).toBe(4);
		expect(state.runs).toBe(4);
		state.destroy();
		expect(record.removed).toEqual([state.pass]);
	});

	test('pushes reach the uniform count and clear after the frame', () => {
		const record: Recorded = { uniforms: [], textures: [] };
		const { ctx, time } = context(record);
		const state = createWaterState(ctx, {
			origin: [0, 0],
			size: [16, 16],
			width: 32,
			height: 32,
		});
		state.push({ x: 4, z: 5, radius: 1, strength: 2, foam: 0.5 });
		time.now += STATE_DT;
		state.update();
		expect(((record.uniforms as number[][])[0] as number[])[11]).toBe(1);
		time.now += STATE_DT;
		state.update();
		expect(((record.uniforms as number[][])[1] as number[])[11]).toBe(0);
		for (let i = 0; i < MAX_PUSHES; i++) state.push({ x: 0, z: 0, radius: 1, strength: 1 });
		expect(() => state.push({ x: 0, z: 0, radius: 1, strength: 1 })).toThrow(/256 pushes/);
		state.clearPushes();
	});

	/** The number of pushes that the last uniforms gave the solver. */
	const lastCount = (record: Recorded): number | undefined =>
		((record.uniforms as number[][]).at(-1) as number[])[11];

	test('an impulse waits for the next run, and a steady push does not', () => {
		const record: Recorded = { uniforms: [], textures: [], pushes: [] };
		const { ctx, time } = context(record);
		const state = createWaterState(ctx, { origin: [0, 0], size: [16, 16], width: 32, height: 32 });
		// A page at 120 Hz draws every other frame with no run.
		time.now += STATE_DT / 2;
		state.push({ x: 4, z: 4, radius: 1, strength: 1 });
		state.push({ x: 8, z: 8, radius: 1, strength: 3, impulse: true });
		state.update();
		expect(state.runs).toBe(0);
		expect(record.pushes).toHaveLength(0);
		// A frame that draws nothing keeps it too.
		time.drawn = false;
		state.update();
		time.drawn = true;
		time.now += STATE_DT / 2;
		state.update();
		expect(state.runs).toBe(1);
		const [sent] = record.pushes as Float32Array[];
		expect([...(sent as Float32Array).subarray(0, 4)]).toEqual([
			0.5,
			0.5,
			1,
			Math.fround(3 / STATE_DT),
		]);
		expect(lastCount(record)).toBe(1);
		// The run took it, so the next one has none.
		time.now += STATE_DT;
		state.update();
		expect(lastCount(record)).toBe(0);
	});

	test('a frame can push its full count while impulses wait', () => {
		const { ctx, time } = context({});
		const state = createWaterState(ctx, { origin: [0, 0], size: [16, 16], width: 32, height: 32 });
		time.now += STATE_DT / 2;
		state.push({ x: 8, z: 8, radius: 1, strength: 3, impulse: true });
		state.update();
		for (let i = 0; i < MAX_PUSHES; i++) state.push({ x: 0, z: 0, radius: 1, strength: 1 });
		expect(() => state.push({ x: 0, z: 0, radius: 1, strength: 1 })).toThrow(/256 pushes/);
	});

	test('it refuses options outside the solver’s range and gives the right CFL advice', () => {
		const { ctx } = context({});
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
		).toThrow(/lower dt, or use more texels/);
		expect(() => createWaterState(ctx, { origin: [0, 0], size: [10, 10], foamLife: 0 })).toThrow(
			/foam life/,
		);
	});

	test('the flow map is sampled once from the current the options give', () => {
		const record: Recorded = { textures: [] };
		let calls = 0;
		const state = createWaterState(context(record).ctx, {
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
		const flowTexture = record.textures?.[0] as {
			width: number;
			height: number;
			data: Float32Array;
		};
		expect(flowTexture.width).toBe(64);
		expect(flowTexture.data[0]).toBeCloseTo(0.5, 3);
		expect(flowTexture.data[1]).toBeCloseTo(-0.25, 3);
		state.destroy();
	});

	test('pushes upload relative to the grid box', () => {
		const record: Recorded = { textures: [], pushes: [] };
		const { ctx, time } = context(record);
		const state = createWaterState(ctx, {
			origin: [100, -50],
			size: [16, 16],
			width: 32,
			height: 32,
		});
		state.push({ x: 104, z: -46, radius: 2, strength: 1, foam: 0.5 });
		time.now += STATE_DT;
		state.update();
		const data = record.pushes?.[0] as Float32Array;
		expect(data[0]).toBeCloseTo(0.25, 3);
		expect(data[1]).toBeCloseTo(0.25, 3);
		expect(data[2]).toBeCloseTo(2, 3);
		state.destroy();
	});

	test('the presets choose the grid size and steps, and the governor scales them', async () => {
		const record: Recorded = { passes: [], budgets: [], removed: [], steps: [] };
		const { ctx, quality, time } = context(record, { preset: 'low' });
		const state = createWaterState(ctx, { origin: [0, 0], size: [32, 32] });
		const side = (row: readonly number[], preset: Preset) =>
			row[['low', 'medium', 'high', 'ultra'].indexOf(preset)] as number;
		const expectGrid = (preset: Preset) => {
			const long = side(STATE_GRID_SIDE, preset);
			expect(state.width).toBe(long);
			expect(state.height).toBe(long);
			expect(((record.passes as { size: number[] }[]).at(-1) as { size: number[] }).size).toEqual([
				long,
				long,
			]);
		};
		expectGrid('low');
		expect(record.budgets?.[0]?.ms).toBe(STATE_BUDGET_MS[0] as number);
		expect(record.budgets?.[0]?.min).toBe(STATE_BUDGET_MIN);
		quality.setPreset('high');
		await Promise.resolve();
		expectGrid('high');
		expect(record.removed?.length).toBeGreaterThan(0);
		const before = state.width;
		quality.scale(0.5);
		await Promise.resolve();
		expect(state.width).toBe(Math.round(before * 0.5));
		// The governor also halves the live run cap, so a long frame runs fewer steps.
		time.now = 0.1;
		state.update();
		expect(record.steps?.at(-1)).toBe(Math.round((STATE_STEPS[2] as number) * 0.5));
		state.destroy();
	});

	test('WebGL2 picks its own lighter grid and step rows', async () => {
		const record: Recorded = { passes: [] };
		const { ctx, quality } = context(record, { preset: 'high', tier: 'webgl2', hdr: true });
		const state = createWaterState(ctx, { origin: [0, 0], size: [32, 32] });
		expect(state.width).toBe(STATE_GRID_SIDE_WEBGL2[2] as number);
		quality.setPreset('ultra');
		await Promise.resolve();
		expect(state.width).toBe(STATE_GRID_SIDE_WEBGL2[3] as number);
		state.destroy();
	});

	test('the solver follows the clock at any frame rate and held frames catch up', () => {
		const rate = (steps: number, preset: Preset = 'high') => {
			const record: Recorded = {};
			const { ctx, time } = context(record, { preset });
			const state = createWaterState(ctx, { origin: [0, 0], size: [16, 16] });
			const frames = Math.round(1 / steps);
			for (let frame = 0; frame < frames; frame++) {
				time.now += steps;
				state.update();
			}
			return state;
		};
		// The same second of sketch time records the same runs at 120 Hz and at 30 Hz.
		expect(rate(1 / 120).runs).toBe(60);
		expect(rate(1 / 30).runs).toBe(60);
		// A live frame can record at most the preset's cap.
		expect(rate(1 / 10, 'low').runs).toBeLessThanOrEqual(2 * 10);
		expect(STATE_STEPS[0]).toBe(2);
		expect(STATE_STEPS_WEBGL2[0]).toBe(2);
		// A held frame runs the time that the hold owes, up to the cap.
		const record: Recorded = {};
		const { ctx, time, engine } = context(record, { preset: 'high', held: true });
		const held = createWaterState(ctx, { origin: [0, 0], size: [16, 16] });
		time.now = 1;
		time.drawn = false;
		held.update();
		expect(held.runs).toBe(0);
		time.drawn = true;
		held.update();
		expect(held.runs).toBe(60);
		time.now = 30;
		held.update();
		expect(held.runs - 60).toBe(Math.floor(MAX_STATE_SECONDS / STATE_DT + 1e-6));
		void engine;
		held.destroy();
	});

	test('a WebGL2 device whose float targets fail the probe keeps no grid', () => {
		const record: Recorded = { passes: [], textures: [], steps: [], uniforms: [] };
		expect(holdsState({ tier: 'webgl2', hdr: false })).toBe(false);
		expect(holdsState({ tier: 'webgl2', hdr: true })).toBe(true);
		const { ctx, time } = context(record, { tier: 'webgl2', hdr: false });
		const state = createWaterState(ctx, { origin: [0, 0], size: [16, 16] });
		expect(state.pass).toBeUndefined();
		expect(state.width).toBe(0);
		expect(state.height).toBe(0);
		expect(state.size).toEqual([0, 0]);
		expect(record.passes?.length ?? 0).toBe(0);
		expect(record.textures?.length).toBe(1);
		for (let i = 0; i < MAX_PUSHES + 2; i++) state.push({ x: 1, z: 1, radius: 1, strength: 1 });
		time.now = 1;
		state.update();
		expect(record.steps?.length ?? 0).toBe(0);
		expect(state.runs).toBe(0);
		state.destroy();
	});
});
