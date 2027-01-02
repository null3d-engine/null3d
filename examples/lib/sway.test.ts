// The settings that the swaying plants read from the wind: the time of a gust that a page sent
// stays exact in the half-float texture, however long the page has run.
import { expect, test } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import { createSway, tipSpeed } from './sway';

/** A number as a half float holds it, for numbers that are not tiny. */
function half(value: number): number {
	const step = 2 ** (Math.floor(Math.log2(Math.abs(value))) - 10);
	return Math.round(value / step) * step;
}

test('the plants get the time of a sent gust to within milliseconds after an hour', () => {
	const updates: Float32Array[] = [];
	const shaders: string[] = [];
	const ctx = {
		textures: { fromData: () => ({ update: (data: Float32Array) => updates.push(data) }) },
		quality: { governor: { lowest: false } },
		materials: {
			shader(options: { wgsl: string }) {
				shaders.push(options.wgsl);
				return { setUniform() {}, setSwaySpeed() {} };
			},
		},
	} as unknown as SketchContext;
	const air = {
		base: [4, 0, 0.65, 0],
		gust: [3.5, 14, 2, 6],
		swirl: [1.6, 0.06, 0.5, 0],
		sent: [0, 0, 0, -1e9],
		surge: [0, 13, 4.5, 1.2],
	};
	const wind = { field: { texture: { layer: 0 }, size: 128, air, pace() {} } } as unknown as Wind;
	const sway = createSway(ctx, { wind });
	sway.material({ sway: 0.1 });
	sway.update();
	expect(updates).toHaveLength(0);
	air.sent = [10.5, -3.25, 6, 3601.37];
	sway.update();
	const held = updates[0] as Float32Array;
	expect(half(held[15] as number) + half(held[11] as number)).toBeCloseTo(3601.37, 2);
	expect([...held.slice(12, 15)]).toEqual([10.5, -3.25, 6]);
	// The plants' shader adds the two parts again.
	expect(shaders[0]).toContain(
		'textureLoad(airSettings, vec2i(3, 0), 0) + vec4f(0.0, 0.0, 0.0, swirl.w)',
	);
});

test('a page that starts in the lowest tier draws the plants plain', () => {
	const made: { diffuseTransmission?: unknown; uniforms: Record<string, unknown> }[] = [];
	const ctx = {
		textures: { fromData: () => ({ update() {} }) },
		quality: { governor: { lowest: true } },
		materials: {
			shader(options: { diffuseTransmission?: unknown; uniforms: Record<string, unknown> }) {
				made.push(options);
				return { setUniform() {}, setSwaySpeed() {} };
			},
		},
	} as unknown as SketchContext;
	const air = { base: [], gust: [], swirl: [], sent: [], surge: [] };
	const field = { texture: { layer: 0 }, origin: [0, 0], size: 128, air, pace() {} };
	const sway = createSway(ctx, { wind: { field } as unknown as Wind });
	sway.material({
		sway: 0.1,
		normalMap: {},
		ormMap: {},
		bark: {},
		thicken: 0.5,
		translucency: { share: 0.5, color: [1, 1, 1] },
	} as never);
	expect(made).toHaveLength(1);
	expect(made[0]?.diffuseTransmission).toBeUndefined();
	expect(made[0]?.uniforms).toMatchObject({ normalMapOn: 0, ormMapOn: 0, grain: 0, thicken: 0 });
});

test("the plants read the air in the field's own box, wherever the drawing camera stands", () => {
	const set: Record<string, unknown> = {};
	const made: { wgsl: string; uniforms: Record<string, unknown> }[] = [];
	const ctx = {
		textures: { fromData: () => ({ update() {} }) },
		quality: { governor: { lowest: false } },
		materials: {
			shader(options: (typeof made)[number]) {
				made.push(options);
				return {
					setUniform(name: string, value: unknown) {
						set[name] = Array.isArray(value) ? [...value] : value;
					},
					setSwaySpeed() {},
				};
			},
		},
	} as unknown as SketchContext;
	const air = { base: [], gust: [], swirl: [], sent: [], surge: [] };
	const origin: [number, number] = [436, -364];
	const field = { texture: { layer: 1 }, origin, size: 128, air, pace() {} };
	const sway = createSway(ctx, { wind: { field } as unknown as Wind });
	sway.material({ sway: 0.1 });
	expect(made[0]?.wgsl).toContain('material.windOrigin,');
	expect(made[0]?.uniforms.windOrigin).toEqual([436, -364]);
	// The box moves with the field's camera, and each frame gives its place with its layer.
	origin[0] = 440;
	sway.update();
	expect(set).toMatchObject({ windLayer: 1, windOrigin: [440, -364] });
});

test("the plants take the field's new texture and box when a preset change makes the grid again", () => {
	/** What each material was given: the textures of its calls, and its last uniforms. */
	const plants: { maps: unknown[]; set: Record<string, unknown> }[] = [];
	const ctx = {
		textures: { fromData: () => ({ update() {} }) },
		quality: { governor: { lowest: false } },
		materials: {
			shader() {
				const plant: (typeof plants)[number] = { maps: [], set: {} };
				plants.push(plant);
				return {
					setMaps: (maps: unknown) => plant.maps.push(maps),
					setUniform: (name: string, value: unknown) => {
						plant.set[name] = value;
					},
					setSwaySpeed() {},
				};
			},
		},
	} as unknown as SketchContext;
	const air = { base: [], gust: [], swirl: [], sent: [], surge: [] };
	const field = { texture: { layer: 1 }, origin: [0, 0], size: 128, air, pace() {} };
	const sway = createSway(ctx, { wind: { field } as unknown as Wind });
	sway.material({ sway: 0.1 });
	sway.material({ sway: 0.2 });
	sway.update();
	// The same grid gives no texture again.
	expect(plants.map(({ maps }) => maps)).toEqual([[], []]);
	const medium = { layer: 2 };
	field.texture = medium;
	sway.update();
	sway.update();
	for (const { maps, set } of plants) {
		expect(maps).toEqual([{ wind: medium }]);
		expect(set).toMatchObject({ windLayer: 2, windBox: 128 });
	}
	// The Low preset keeps no grid, so the plants read the steady field alone.
	const none = { layer: 0 };
	field.texture = none;
	field.size = 0;
	sway.update();
	for (const { maps, set } of plants) {
		expect(maps).toEqual([{ wind: medium }, { wind: none }]);
		expect(set).toMatchObject({ windLayer: 0, windBox: 0 });
	}
	// The way back gives the box again.
	field.texture = medium;
	field.size = 128;
	sway.update();
	for (const { maps, set } of plants) {
		expect(maps).toHaveLength(3);
		expect(set).toMatchObject({ windLayer: 2, windBox: 128 });
	}
});

test('a plant made while the grid is briefly another size takes the field’s texture again', () => {
	const plants: unknown[][] = [];
	const ctx = {
		textures: { fromData: () => ({ update() {} }) },
		quality: { governor: { lowest: false } },
		materials: {
			shader({ textures }: { textures: { wind: unknown } }) {
				const maps = [textures.wind];
				plants.push(maps);
				return {
					setMaps: ({ wind }: { wind: unknown }) => maps.push(wind),
					setUniform() {},
					setSwaySpeed() {},
				};
			},
		},
	} as unknown as SketchContext;
	const air = { base: [], gust: [], swirl: [], sent: [], surge: [] };
	const [high, medium] = [{ layer: 1 }, { layer: 2 }];
	const field = { texture: high, origin: [0, 0], size: 128, air, pace() {} };
	const sway = createSway(ctx, { wind: { field } as unknown as Wind });
	sway.material({ sway: 0.1 });
	// The engine tries another preset between two frames, and goes back.
	field.texture = medium;
	sway.material({ sway: 0.2 });
	field.texture = high;
	sway.update();
	sway.update();
	expect(plants).toEqual([[high], [medium, high]]);
});

test('the plants tell the engine how fast their tips may move, by the wind of the moment', () => {
	const speeds: number[][] = [];
	const ctx = {
		textures: { fromData: () => ({ update() {} }) },
		quality: { governor: { lowest: false } },
		materials: {
			shader: () => ({ setUniform() {}, setSwaySpeed: (...speed: number[]) => speeds.push(speed) }),
		},
	} as unknown as SketchContext;
	const air = { base: [], gust: [], swirl: [], sent: [], surge: [] };
	let now: [number, number] = [2, 1];
	const swings: number[] = [];
	const pace = (spring: number, _damping: number, out: number[]) => {
		swings.push(spring);
		out.splice(0, 2, ...now);
	};
	const wind = { field: { texture: { layer: 0 }, size: 128, air, pace } } as unknown as Wind;
	const sway = createSway(ctx, { wind });
	const tree = { sway: 0.05, rustle: 0.004, spring: 0.4, perSize: true, sizeBase: 2 };
	sway.material(tree);
	sway.material({ sway: 0.05 });
	sway.update();
	// A plant whose bend grows with its size gives the speed for each unit of its copies' scale.
	expect(speeds[0]).toEqual([0, tipSpeed(tree, [2, 1]) / 2]);
	expect(speeds[1]).toEqual([tipSpeed({ sway: 0.05 }, [2, 1])]);
	expect(swings[0]).toBe(0.4);
	// A gust raises both numbers, and the next frame gives them.
	now = [10, 12];
	sway.update();
	expect(speeds[2]?.[1]).toBeGreaterThan(4 * (speeds[0]?.[1] as number));
});

test("a tip never moves faster than the plant says, by the shader's own sums", () => {
	const plant = { sway: 0.05, rustle: 0.004 };
	// The air turns and swells as fast as the pace allows.
	const [mean, swell, rate] = [6, 2, 3];
	const airAt = (t: number) => mean + swell * Math.sin(rate * t);
	const bound = tipSpeed(plant, [mean + swell, swell * rate]);
	const tip = (t: number, phase: number) => {
		const push = airAt(t);
		const lean = plant.sway * push * (0.8 + 0.2 * Math.sin(1.7 * t + phase));
		const at = 8 * t + phase;
		const reach = plant.rustle * push;
		return [
			lean + reach * Math.sin(at),
			0.18 * reach * Math.sin(1.3 * at + 0.6),
			0.22 * reach * Math.sin(0.7 * at + 1.9),
		] as const;
	};
	let fastest = 0;
	const step = 1e-3;
	for (let k = 0; k < 20_000; k++) {
		const [a, b] = [tip(k * 0.01, k % 6), tip(k * 0.01 + step, k % 6)];
		fastest = Math.max(fastest, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / step);
	}
	expect(fastest).toBeLessThanOrEqual(bound);
	expect(fastest).toBeGreaterThan(bound / 2);
});
