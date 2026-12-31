// The wind feature's preset settings, as the sketch's quality gives them: the preset picks each
// row, and the frame-budget governor's steps lengthen the step interval while they scale the
// pressure iterations. Low keeps no grid, and its step and pressure rows step a grid that a page
// names there, at the cheapest field of any row. The field keeps moving at the lowest step,
// because the owner ruled that a still valley does not meet the bar. The wind's own budget is
// smaller than the room that D-241 leaves beside the vegetation's own budget. D-241's ceilings are
// whole frames that already hold the vegetation and the scene, so the check does not say a frame
// holds both; the governor is what holds the frame when both are spent.
import { describe, expect, test } from 'bun:test';
import type { Camera, FeatureStats, QualityPreset, SketchContext } from '@null3d/engine';
import { createWind, type Wind } from './wind';

/** A camera that stands at the world's origin. */
const camera = {
	getParent: () => null,
	getPosition(out: number[]): void {
		out[0] = 0;
		out[1] = 0;
		out[2] = 0;
	},
} as unknown as Camera;

/** The field's own budget at each preset, in ms a frame, from the wind cost study. */
const BUDGET_MS = [0.5, 1.2, 4.9, 6.25] as const;
/** The vegetation's own GPU time at each preset, in ms, from D-241. */
const VEGETATION_MS = [5, 12, 49, 62.5] as const;
/**
 * D-241's whole-frame ceiling at each preset, in ms, at its lowest measured figure. The frame it
 * measures already contains the vegetation's time and the scene.
 */
const CEILING_MS = [15.5, 43.9, 62.5, 71.1] as const;
/** The presets from Low to Ultra. */
const PRESETS = ['low', 'medium', 'high', 'ultra'] as const;

/** A scale that the governor gives a budget. */
type OnScale = (scale: number) => void;

/** A pass that the add-on made, as the frame loop reads it. */
interface MadePass {
	name: string;
	writes: string;
	place: number;
	options: {
		size?: readonly number[];
		steps?: number;
		name?: string;
		description?: { outputs?: object };
	};
}

/** A sketch context whose quality the test moves, and which keeps the figures the page was told. */
function fakeContext(start: QualityPreset = 'medium', tier = 'webgpu') {
	const handlers = new Set<() => void>();
	/** The governor's steps that the budgets follow now. */
	let level = 0;
	const budgets = new Map<string, { min: number; onScale: OnScale | undefined; scale: number }>();
	const posted: { features?: readonly FeatureStats[] }[] = [];
	const passes: MadePass[] = [];
	const removed: MadePass[] = [];
	/** The runs that each frame set for the pass. */
	const steps: number[] = [];
	/** The passes that are switched off. */
	const off = new Set<MadePass>();
	/** The most passes that live at once, as the engine sets it. */
	const most = { passes: 31, views: 32 };
	/** The views that the page takes beside its passes: the camera's, and any that a test adds. */
	const views = { taken: 1 };
	/** The textures that `fromPass` gave, one for each pass. */
	const textures: { destroy(): void }[] = [];
	let place = 0;
	const quality = {
		preset: start,
		settings: {},
		onChange(handler: () => void) {
			handlers.add(handler);
			return () => handlers.delete(handler);
		},
		setBudget(options: { name: string; ms: number; min?: number; onScale?: OnScale }) {
			const min = options.min ?? 0;
			const budget = {
				min,
				onScale: options.onScale,
				scale: Math.max(min, 1 - level * 0.25),
			};
			budgets.set(options.name, budget);
			options.onScale?.(budget.scale);
			return {
				name: options.name,
				get scale() {
					return budget.scale;
				},
				get ms() {
					return options.ms * budget.scale;
				},
				remove() {
					if (budgets.get(options.name) === budget) budgets.delete(options.name);
				},
			};
		},
	};
	const ctx = {
		time: { now: 1, held: false, drawn: true },
		engine: { capabilities: { tier, hdr: tier !== 'webgl2' } },
		quality,
		page: {
			post(_type: string, data?: unknown) {
				posted.push(data as { features?: readonly FeatureStats[] });
			},
		},
		render: {
			addPass: (options: MadePass['options']) => {
				// The engine takes a name, and a texture that a pass writes, once.
				const name = String(options.name);
				const writes = Object.keys(options.description?.outputs ?? {}).join();
				for (const other of passes)
					if (!removed.includes(other) && (other.name === name || other.writes === writes))
						throw new Error(`E1220: the pass ${name}, which writes ${writes}, lives already`);
				if (passes.length - removed.length >= most.passes)
					throw Object.assign(new Error('E1220: no pass is free'), { code: 'E1220' });
				if (passes.length - removed.length + views.taken >= most.views)
					throw Object.assign(new Error('E1501: no view is free'), { code: 'E1501' });
				const pass = { name, writes, place: ++place, options };
				passes.push(pass);
				return pass;
			},
			setPassUniforms() {},
			setPassSteps(_pass: unknown, count: number) {
				steps.push(count);
			},
			setPassEnabled(pass: MadePass, enabled: boolean) {
				if (enabled) off.delete(pass);
				else off.add(pass);
			},
			removePass(pass: MadePass) {
				removed.push(pass);
			},
		},
		textures: {
			fromPass: () => {
				const texture = { destroy() {} };
				textures.push(texture);
				return texture;
			},
			fromData: () => ({ destroy() {} }),
		},
	} as unknown as SketchContext;
	return {
		ctx,
		passes,
		most,
		views,
		removed,
		off,
		steps,
		textures,
		/** The features that the page was told of last, which is none after the wind goes. */
		latest(): readonly FeatureStats[] | undefined {
			return posted.at(-1)?.features;
		},
		/** The wind's newest figures, as the page was told. */
		stats(): FeatureStats | undefined {
			return this.latest()?.find((feature) => feature.name === 'wind');
		},
		/** Moves the governor's steps, as the frame loop does. */
		step(next: number) {
			level = next;
			for (const budget of budgets.values()) {
				const scale = Math.max(budget.min, 1 - level * 0.25);
				if (scale === budget.scale) continue;
				budget.scale = scale;
				budget.onScale?.(scale);
			}
		},
		/** Switches the preset, as a menu does, and tells the change handlers. */
		presetTo(preset: QualityPreset) {
			quality.preset = preset;
			for (const handler of handlers) handler();
		},
	};
}

/** The resolved settings of a wind, as the page's figures give them. */
function settingsOf(context: ReturnType<typeof fakeContext>): Readonly<Record<string, unknown>> {
	return context.stats()?.settings ?? {};
}

/** Wind on a sketch context, which the caller must destroy. */
function windOn(context: ReturnType<typeof fakeContext>, options = {}): Wind {
	return createWind(context.ctx, { camera, ...options });
}

describe('the presets', () => {
	test('give each setting its row', () => {
		const rows = [
			{ windStepMs: 66, windPressureSteps: 8, windGrid: 0 },
			{ windStepMs: 33, windPressureSteps: 16, windGrid: 64 },
			{ windStepMs: 33, windPressureSteps: 24, windGrid: 128 },
			{ windStepMs: 16, windPressureSteps: 40, windGrid: 256 },
		];
		for (const [index, preset] of PRESETS.entries()) {
			const context = fakeContext(preset);
			const wind = windOn(context);
			expect(settingsOf(context)).toEqual(rows[index] as Record<string, unknown>);
			wind.destroy();
		}
	});

	test('declare only the settings that change the field', () => {
		// The governor resolves every declared setting and the overlay prints each one, so a
		// setting that no code reads costs a governor step and shows a row that names no effect.
		const context = fakeContext('medium');
		const wind = windOn(context);
		const names = Object.keys(settingsOf(context));
		wind.destroy();
		expect(names).toEqual(['windStepMs', 'windPressureSteps', 'windGrid']);
	});

	test('move every setting somewhere along the row', () => {
		const context = fakeContext('low');
		const wind = windOn(context);
		/** The values that one setting takes as the preset moves from Low to Ultra. */
		const values: Record<string, unknown[]> = {};
		for (const preset of PRESETS) {
			context.presetTo(preset);
			for (const [name, value] of Object.entries(settingsOf(context))) {
				values[name] ??= [];
				values[name].push(value);
			}
		}
		for (const name of ['windStepMs', 'windPressureSteps', 'windGrid'])
			expect(new Set(values[name]).size, `${name} moves with the preset`).toBeGreaterThan(1);
		wind.destroy();
	});

	test('give WebGL2 its own step row', () => {
		const context = fakeContext('medium', 'webgl2');
		const wind = windOn(context);
		// A run of the fragment form costs far more than a compute dispatch, so the field steps
		// less often there. The other settings keep their rows.
		expect(settingsOf(context)).toEqual({
			windStepMs: 66,
			windPressureSteps: 16,
			windGrid: 64,
		});
		wind.destroy();
	});

	test('give Low the cheapest field of any row on each GPU path', () => {
		// A page that names a grid keeps it at Low, so Low's step and pressure rows set what that
		// field costs. Low is the preset of the slowest devices, so its field runs fewer solver
		// runs a second than any other row on the same path.
		for (const tier of ['webgpu', 'webgl2']) {
			/** The solver's runs a second at each preset: a cycle's runs at the row's step rate. */
			const rates = PRESETS.map((preset) => {
				const context = fakeContext(preset, tier);
				const wind = windOn(context);
				const settings = settingsOf(context);
				wind.destroy();
				return (
					((settings.windPressureSteps as number) + 2) * (1000 / (settings.windStepMs as number))
				);
			});
			const [low, ...others] = rates as [number, ...number[]];
			expect(low, `Low on ${tier}`).toBeLessThan(Math.min(...others));
		}
	});
});

describe('the frame-budget governor', () => {
	test('moves the step interval and the pressure steps at each step', () => {
		/** Each preset's settings at the governor's steps, from none to its lowest share. */
		const steps: Record<string, readonly [number, number][]> = {
			low: [
				[66, 8],
				[132, 6],
				[133, 4],
				[133, 2],
			],
			medium: [
				[33, 16],
				[66, 12],
				[132, 8],
				[133, 4],
			],
			high: [
				[33, 24],
				[66, 18],
				[132, 12],
				[133, 6],
			],
			ultra: [
				[16, 40],
				[32, 30],
				[64, 20],
				[128, 10],
			],
		};
		for (const preset of PRESETS) {
			const context = fakeContext(preset);
			const wind = windOn(context);
			for (const [level, row] of (steps[preset] as readonly (readonly number[])[]).entries()) {
				context.step(level);
				const settings = settingsOf(context);
				expect(
					[settings.windStepMs, settings.windPressureSteps],
					`${preset} at the governor's step ${level}`,
				).toEqual([...row]);
			}
			wind.destroy();
		}
	});

	test('reaches 30 field steps a second at Ultra on its first step', () => {
		// A display that owes the field two cycles a frame, such as a 30 Hz phone, steps the field
		// once its frame passes the budget. One step then halves the field's rate to 30 steps a
		// second, which is the cost the Ultra row carries on that device.
		const context = fakeContext('ultra');
		const wind = windOn(context);
		context.step(1);
		expect(1000 / (settingsOf(context).windStepMs as number)).toBeGreaterThanOrEqual(30);
		wind.destroy();
	});

	test('keeps the grid that the preset put, because a new size needs a new pass', () => {
		const context = fakeContext('ultra');
		const wind = windOn(context);
		const made = context.passes.length;
		for (const level of [1, 2, 3, 0]) {
			context.step(level);
			expect(settingsOf(context).windGrid).toBe(256);
		}
		// No step of the governor makes the pass again.
		expect(context.passes.length).toBe(made);
		wind.destroy();
	});

	test('holds the field’s budget down to its lowest share', () => {
		for (const [index, preset] of PRESETS.entries()) {
			const context = fakeContext(preset);
			const wind = windOn(context);
			const full = BUDGET_MS[index] as number;
			expect(wind.budget.ms).toBe(full);
			expect(wind.budget.scale).toBe(1);
			expect(wind.budget.allowedMs).toBe(full);
			context.step(3);
			expect(wind.budget.scale).toBe(0.25);
			expect(wind.budget.allowedMs).toBeCloseTo(full * 0.25, 6);
			wind.destroy();
		}
	});

	test('keeps the field moving at its lowest step', () => {
		for (const preset of PRESETS) {
			const context = fakeContext(preset);
			const wind = windOn(context);
			context.step(3);
			const settings = settingsOf(context);
			// The interval stays finite and short enough to read as wind, and the cycle keeps a
			// pressure solve.
			expect(settings.windStepMs as number).toBeGreaterThan(0);
			expect(settings.windStepMs as number).toBeLessThanOrEqual(133);
			expect(settings.windPressureSteps as number).toBeGreaterThanOrEqual(1);
			wind.destroy();
		}
	});

	test('keeps the wind’s budget inside the room that D-241 leaves beside the vegetation', () => {
		for (const [index, preset] of PRESETS.entries()) {
			const context = fakeContext(preset);
			const wind = windOn(context);
			const budget = context.stats()?.budgetMs as number;
			// D-241's ceiling is a whole frame, and it already holds the vegetation's time and the
			// scene. The wind's budget must be smaller than the room beside the vegetation's own
			// budget. A frame that spends both grows by the field's share, and the governor is what
			// holds such a frame.
			const room = (CEILING_MS[index] as number) - (VEGETATION_MS[index] as number);
			expect(budget).toBeLessThan(room);
			wind.destroy();
		}
	});
});

describe('a preset change', () => {
	test('makes the pass again when the grid changes, from an empty state', () => {
		const context = fakeContext('medium');
		const wind = windOn(context);
		expect(context.passes.map((pass) => pass.options.size)).toEqual([[64, 64]]);
		const texture = wind.field.texture;
		context.presetTo('high');
		wind.update();
		// The new pass takes the row's size, and the readers see a new texture. The old pass stops,
		// but it lives for this frame, since a reader may have run before the wind.
		expect([...context.off]).toEqual([context.passes[0] as MadePass]);
		expect(context.removed).toEqual([]);
		// The new grid takes its first cycle in the same frame, so no frame shows still air.
		expect(context.steps.at(-1)).toBe(26);
		wind.update();
		expect(context.removed).toEqual([context.passes[0] as MadePass]);
		expect(context.passes.at(-1)?.options.size).toEqual([128, 128]);
		expect(wind.field.texture).not.toBe(texture);
		// The new grid takes the new preset's pressure count.
		expect(context.passes.at(-1)?.options.steps).toBe(26);
		wind.destroy();
	});

	test('keeps no pass on the preset that reads the steady field', () => {
		const context = fakeContext('ultra');
		const wind = windOn(context);
		context.presetTo('low');
		wind.update();
		expect(context.off.size).toBe(1);
		wind.update();
		expect(context.removed.length).toBe(1);
		// Low keeps no grid, so the field has no width and every reader works out the steady field.
		expect(context.passes.length).toBe(1);
		expect(wind.field.size).toBe(0);
		expect(settingsOf(context)).toMatchObject({ windGrid: 0 });
		wind.destroy();
	});

	test('keeps the old texture until every reader has had a frame, whatever their order', async () => {
		// A change inside an update is over in that frame. A change between two updates, as the
		// engine's own calibration makes it, may have frames after it that run no update.
		for (const between of [false, true]) {
			const context = fakeContext('high');
			const wind = windOn(context);
			const gone = () => context.removed.map((pass) => context.passes.indexOf(pass));
			/** The textures that a reader before the wind and one after it read. */
			const read = [wind.field.texture, wind.field.texture];
			const frame = () => {
				read[0] = wind.field.texture;
				wind.update();
				read[1] = wind.field.texture;
				for (const texture of read)
					expect(gone(), String(between)).not.toContain(context.textures.indexOf(texture));
			};
			frame();
			context.presetTo('medium');
			if (between) await Promise.resolve();
			// A frame that runs no update draws with the texture that the readers have.
			for (const texture of read) expect(gone()).not.toContain(context.textures.indexOf(texture));
			for (let k = 0; k < 4; k++) frame();
			expect(gone()).toEqual([0]);
			wind.destroy();
			expect(gone()).toEqual([0, 1]);
		}
	});

	// A page has at most 31 passes (E1220), and 32 views (E1501), which its camera, its reflection
	// probe with 6 captures and its passes share.
	const full = {
		'31 passes': (context: ReturnType<typeof fakeContext>) => {
			context.most.passes = 1;
		},
		'the camera, a probe and 25 passes': (context: ReturnType<typeof fakeContext>) => {
			context.views.taken = 1 + 6 + 24;
		},
	};
	for (const [name, fill] of Object.entries(full))
		for (const between of [false, true])
			test(`beside ${name}, a change ${between ? 'by the calibration' : 'in an update'} makes the new grid once the old one is gone`, async () => {
				const context = fakeContext('high');
				const wind = windOn(context);
				fill(context);
				const gone = () => context.removed.map((pass) => context.passes.indexOf(pass));
				const now = () => ({ texture: wind.field.texture, size: wind.field.size });
				/** What a reader before the wind and one after it have. */
				const read = [now(), now()];
				const whole = () => {
					for (const { texture, size } of read) {
						const at = context.textures.indexOf(texture);
						expect(gone()).not.toContain(at);
						// A box without a grid would read the neutral texture as air.
						expect(size).toBe(at < 0 ? 0 : 128);
					}
				};
				const frame = () => {
					read[0] = now();
					wind.update();
					read[1] = now();
					whole();
				};
				for (const [preset, size] of [
					['medium', 64],
					['high', 128],
				] as const) {
					frame();
					const old = wind.field.texture;
					context.presetTo(preset);
					// The calibration's own frames run no update.
					if (between) await Promise.resolve();
					whole();
					frame();
					if (!between) {
						expect(wind.field.size).toBe(0);
						frame();
					}
					expect(wind.field.texture).not.toBe(old);
					expect(wind.field.size).toBe(128);
					expect(context.passes.at(-1)?.options.size).toEqual([size, size]);
					expect(context.removed).toEqual(context.passes.slice(0, -1));
					expect(context.stats()?.bytes).toBe(size * size * 2 * 8);
					// The new grid takes its first cycle in the same frame.
					expect(context.steps.at(-1)).toBe(size === 64 ? 18 : 26);
				}
				wind.destroy();
				expect(context.removed).toHaveLength(context.passes.length);
			});

	const noOld = {
		'31 page passes': (context: ReturnType<typeof fakeContext>) => {
			context.most.passes = 0;
		},
		'the camera, a probe and 25 page passes': (context: ReturnType<typeof fakeContext>) => {
			context.views.taken = 32;
		},
	};
	for (const [name, fill] of Object.entries(noOld))
		test(`from Low beside ${name}, a change to a grid keeps the steady air without an error`, async () => {
			const context = fakeContext('low');
			const wind = windOn(context);
			expect(context.passes).toHaveLength(0);
			fill(context);
			// The calibration runs the rebuild between frames, with no pass of the wind's to give up.
			context.presetTo('medium');
			await Promise.resolve();
			expect(wind.field.size).toBe(0);
			expect(context.textures).not.toContain(wind.field.texture);
			for (let k = 0; k < 3; k++) wind.update();
			expect(context.passes).toHaveLength(0);
			expect(wind.field.size).toBe(0);
			expect(context.stats()?.bytes ?? 0).toBe(0);
			// Once the page frees a place, a later preset change makes the grid.
			context.most.passes = 31;
			context.views.taken = 1;
			context.presetTo('high');
			await Promise.resolve();
			wind.update();
			expect(wind.field.size).toBe(128);
			expect(context.passes).toHaveLength(1);
			wind.destroy();
			expect(context.removed).toHaveLength(1);
		});

	test('with no place at all, the wind keeps the steady air and tries again on a later change', async () => {
		const context = fakeContext('high');
		const wind = windOn(context);
		context.most.passes = 0;
		context.presetTo('medium');
		wind.update();
		expect(wind.field.size).toBe(0);
		wind.update();
		expect(wind.field.size).toBe(0);
		// Once the page frees a place, a later preset change makes the grid.
		context.most.passes = 31;
		context.presetTo('high');
		await Promise.resolve();
		wind.update();
		expect(wind.field.size).toBe(128);
		wind.destroy();
		expect(context.removed).toHaveLength(context.passes.length);
	});

	test('takes the old pass again when the preset goes back at once', async () => {
		const context = fakeContext('high');
		const wind = windOn(context);
		const texture = wind.field.texture;
		context.presetTo('medium');
		await Promise.resolve();
		expect(context.stats()?.bytes).toBe((128 * 128 + 64 * 64) * 2 * 8);
		context.presetTo('high');
		await Promise.resolve();
		expect(wind.field.texture).toBe(texture);
		expect([...context.off]).toEqual([context.passes[1] as MadePass]);
		for (let k = 0; k < 3; k++) wind.update();
		expect(context.removed).toEqual([context.passes[1] as MadePass]);
		expect(context.stats()?.bytes).toBe(128 * 128 * 2 * 8);
		wind.destroy();
	});

	test('keeps the texture while the preset keeps the grid', () => {
		const context = fakeContext('low');
		const wind = windOn(context, { grid: 64 });
		const texture = wind.field.texture;
		for (const preset of PRESETS) {
			context.presetTo(preset);
			wind.update();
			expect(wind.field.texture).toBe(texture);
		}
		wind.destroy();
	});

	test('steps a grid that a page keeps at Low at Low’s own rows, which the governor lightens', () => {
		for (const tier of ['webgpu', 'webgl2']) {
			const context = fakeContext('low', tier);
			// A WebGL2 device whose float targets pass the engine's probe holds the grid.
			(context.ctx.engine.capabilities as { hdr: boolean }).hdr = true;
			const wind = windOn(context, { grid: 8 });
			const time = context.ctx.time as { now: number };
			// Low names no grid, but the page asked for one. Its cycle is Low's 8 pressure steps,
			// the advection and the projection, once every 66 ms on both paths.
			expect(context.passes.map((pass) => pass.options.size)).toEqual([[8, 8]]);
			expect(context.passes[0]?.options.steps).toBe(10);
			time.now = 1 + 0.066;
			wind.update();
			expect(context.steps.at(-1), tier).toBe(10);
			// At the governor's lowest share the field steps every 133 ms with 2 pressure steps, so a
			// frame 133 ms on runs one cycle of 4 runs. The air still moves.
			context.step(3);
			expect(settingsOf(context)).toMatchObject({ windStepMs: 133, windPressureSteps: 2 });
			time.now += 0.133;
			wind.update();
			expect(context.steps.at(-1), tier).toBe(4);
			wind.destroy();
		}
	});

	test('leaves a page’s own grid alone', () => {
		const context = fakeContext('medium');
		const wind = windOn(context, { grid: 32 });
		expect(context.passes.map((pass) => pass.options.size)).toEqual([[32, 32]]);
		for (const preset of PRESETS) context.presetTo(preset);
		wind.update();
		// The page named the grid, so the preset moves the other settings and no pass is made again.
		expect(context.passes.map((pass) => pass.options.size)).toEqual([[32, 32]]);
		expect(context.removed).toEqual([]);
		wind.destroy();
	});
});

describe('the wind’s figures in the stats overlay', () => {
	test('report the settings, the pass, the budget and the memory under the add-on’s name', () => {
		const context = fakeContext('medium');
		const wind = windOn(context);
		const figure = context.stats();
		expect(figure?.name).toBe('wind');
		expect(figure?.settings).toEqual({
			windStepMs: 33,
			windPressureSteps: 16,
			windGrid: 64,
		});
		expect(figure?.budgetMs).toBe(1.2);
		expect(figure?.allowedMs).toBe(1.2);
		// The figure counts the pass's frame time, which the engine times over the runs of a frame.
		expect(figure?.scope).toEqual([{ name: 'wind-field-64', place: 1 }]);
		expect(figure?.gpuMs).toBeNull();
		// The grid holds two states of eight bytes a texel.
		expect(figure?.bytes).toBe(64 * 64 * 2 * 8);
		expect([wind.budget.ms, wind.budget.scale, wind.budget.allowedMs]).toEqual([1.2, 1, 1.2]);
		context.step(1);
		expect(wind.budget.scale).toBe(0.75);
		expect(wind.budget.allowedMs).toBeCloseTo(0.9, 6);
		wind.destroy();
		expect(context.latest()).toEqual([]);
	});
});
