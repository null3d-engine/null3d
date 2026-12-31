// The cloud's maps are built on the CPU from fixed seeds, so their shapes can be checked here: the
// billow and streak fields run from 0 to 1 and repeat with no seam, one seed gives one field, the
// walls' map stores the rim's radius within its byte's range and lets no heap rise before the front
// wall, and the marched cloud, its sheet, its floor and the dome keep the same copy of the cloud's
// light.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { QualityPreset } from '@null3d/engine';
import type { RenderPass } from '../../../packages/engine/src/scene/render';
import { textureSlots } from '../../../packages/engine/src/scene/resources';
import { Texture, type Textures } from '../../../packages/engine/src/scene/textures';
import { fallPlace, fallTime } from '../../../packages/water/src/fall';
import {
	billowField,
	type CloudLight,
	type CloudOptions,
	cloudLight,
	createClouds,
	FRONT,
	fallFoot,
	fallOut,
	GLOW_END,
	RIM_RANGE,
	RIM_TEXELS,
	STEEPEST,
	streakField,
	sunGlow,
	TINT,
	wallData,
} from './clouds';
import { CLOUD_TOP, FALL, LIPS, rimRadius, streamSlope, streamZ, WATER } from './land';

/** A texture of the engine with `depth` layers, of a pass where one is given. */
function texture(depth: number, pass?: Pick<RenderPass, 'history' | 'arrayLayers'>): Texture {
	const owner = { isOf: () => true, readsAsArray() {}, destroy() {} } as unknown as Textures;
	const of = pass as RenderPass | undefined;
	return new Texture(1, 0, 0, depth, 'rgba8unorm', 'linear', 0, owner, false, of);
}

/** A small map, quick to build, with the same domes as the real ones. */
const SIZE = 64;

/** The mean step between neighbouring texels inside a square field, and across its wrap. */
function steps(field: Float32Array, size: number): { inside: number; wrap: number } {
	let inside = 0;
	let wrap = 0;
	const at = (i: number, j: number) => field[j * size + i] as number;
	for (let j = 0; j < size; j++)
		for (let i = 0; i < size - 1; i++)
			inside += Math.abs(at(i + 1, j) - at(i, j)) + Math.abs(at(j, i + 1) - at(j, i));
	for (let k = 0; k < size; k++)
		wrap += Math.abs(at(0, k) - at(size - 1, k)) + Math.abs(at(k, 0) - at(k, size - 1));
	return { inside: inside / (2 * size * (size - 1)), wrap: wrap / (2 * size) };
}

/** A field that stops short of the tile's edge: its last eighth of rows and columns cut to 0. */
const clipped = (field: Float32Array, size: number) =>
	field.map((h, k) => (k % size >= (size * 7) / 8 || k / size >= (size * 7) / 8 ? 0 : h));

/** Whether a field repeats with no seam: its mean step across the wrap is near the one inside. */
const seamless = (field: Float32Array, size: number) => {
	const { inside, wrap } = steps(field, size);
	return wrap <= inside * 1.5;
};

describe.each([
	['billow', billowField],
	['streak', streakField],
] as const)('the %s field', (_name, build) => {
	const field = build(SIZE, 211);

	test('runs from 0 to 1', () => {
		let low = Infinity;
		let high = -Infinity;
		for (const h of field) {
			expect(Number.isFinite(h)).toBe(true);
			low = Math.min(low, h);
			high = Math.max(high, h);
		}
		expect(low).toBeGreaterThanOrEqual(0);
		expect(high).toBeLessThanOrEqual(1);
		expect(high - low).toBeGreaterThan(0.5);
	});

	test('repeats with no seam: the mean step across the wrap is near the one inside', () => {
		expect(seamless(field, SIZE)).toBe(true);
		// A field that stops at the tile's edge fails the same check.
		expect(seamless(clipped(field, SIZE), SIZE)).toBe(false);
	});

	test('gives one field for one seed, and another for another', () => {
		expect(build(SIZE, 211)).toEqual(field);
		expect(build(SIZE, 307)).not.toEqual(field);
	});
});

test('no side of a billow is a wall, across the tile and its wrap', () => {
	const size = 256;
	const field = billowField(size, 211);
	const at = (i: number, j: number) => field[(j % size) * size + (i % size)] as number;
	let steepest = 0;
	for (let j = 0; j < size; j++)
		for (let i = 0; i < size; i++)
			steepest = Math.max(
				steepest,
				Math.abs(at(i + 1, j) - at(i, j)),
				Math.abs(at(i, j + 1) - at(i, j)),
			);
	expect(steepest).toBeLessThanOrEqual((STEEPEST * 160) / size + 1e-6);
});

describe("the walls' map", () => {
	test("the shader reads the rim's radius over the range that the map stores", () => {
		const source = readFileSync(new URL('./clouds.ts', import.meta.url), 'utf8');
		expect(source).toContain(`vec4f(${RIM_RANGE.low}.0 + ${RIM_RANGE.span}.0 * w.r,`);
	});

	const data = wallData();
	const bearing = (k: number) => (k / RIM_TEXELS - 0.5) * Math.PI * 2;
	const turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

	test("the rim's radius stays within the range its byte stores, at every bearing", () => {
		for (let k = 0; k < 4096; k++) {
			const r = rimRadius((k / 4096) * Math.PI * 2);
			expect(r).toBeGreaterThan(RIM_RANGE.low);
			expect(r).toBeLessThan(RIM_RANGE.low + RIM_RANGE.span);
		}
	});

	test("each texel holds its bearing's rim radius", () => {
		for (let k = 0; k < RIM_TEXELS; k++) {
			const stored = RIM_RANGE.low + ((data[k * 4] as number) / 255) * RIM_RANGE.span;
			expect(Math.abs(stored - rimRadius(bearing(k)))).toBeLessThan(RIM_RANGE.span / 255);
		}
	});

	test('no heap rises before the front wall, which the map marks, and heaps rise elsewhere', () => {
		let heaped = 0;
		for (let k = 0; k < RIM_TEXELS; k++) {
			const heap = data[k * 4 + 1] as number;
			const marker = data[k * 4 + 3] as number;
			const off = turn(bearing(k), FRONT.middle);
			if (off <= FRONT.half) {
				expect(heap).toBe(0);
				expect(marker).toBe(255);
			} else if (heap > 0) {
				heaped++;
			}
			// Bearings well past the front wall's edge are no part of it.
			if (off >= FRONT.half + FRONT.edge) expect(marker).toBe(0);
		}
		expect(heaped).toBeGreaterThan(RIM_TEXELS / 2);
	});
});

test("the cloud, its floor, its sheet and the dome hold the same copy of the cloud's light", () => {
	const source = ['./clouds.ts', './cloud-sheet.ts']
		.map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
		.join('\n');
	const copies = [...source.matchAll(/\/\/ light \{\n([\s\S]*?)\/\/ \} light/g)].map((m) => m[1]);
	expect(copies).toHaveLength(4);
	for (const copy of copies) expect(copy).toBe(copies[0] as string);
});

test("the sheet and the dome hold the same copy of the far sea's color", () => {
	const copies = ['./clouds.ts', './cloud-sheet.ts'].map((file) => {
		const source = readFileSync(new URL(file, import.meta.url), 'utf8');
		return /\/\/ far sea \{\n([\s\S]*?)\/\/ \} far sea/.exec(source)?.[1];
	});
	expect(copies[0]).toContain('fn far_sea');
	expect(copies[1]).toBe(copies[0]);
});

test("a warm main light turns the cloud toward its hue, and the twilight's violet takes that away", () => {
	const air = [0.1, 0.1, 0.1] as const;
	const white = [1, 1, 1] as const;
	const toneOf = (sun: readonly [number, number, number], violet: number) => {
		const out: CloudLight = { tone: [0, 0, 0], warm: [0, 0, 0], lit: 0 };
		cloudLight(air, sun, white, violet, out);
		return out;
	};
	for (const sun of [
		[0, 0, 0],
		[2, 2, 2],
	] as const)
		for (const level of toneOf(sun, 0).tone) expect(level).toBeCloseTo(0.1, 6);
	const golden = toneOf([4, 1.6, 0.4], 0).tone;
	expect(golden[0] / golden[2]).toBeGreaterThan(1.5);
	for (const level of toneOf([4, 1.6, 0.4], 1).tone) expect(level).toBeCloseTo(0.1, 6);
	expect(toneOf([0, 0, 0], 0).lit).toBe(0);
	expect(toneOf([4, 1.6, 0.4], 0).lit).toBe(1);
});

test("the low sun's glow is whole at sunset, only falls after it, and is gone before the moon", () => {
	const at = (height: number) => sunGlow(height, { share: 0, sunk: 0 });
	expect(at(0.09).share).toBe(0);
	expect(at(0)).toEqual({ share: 1, sunk: 0 });
	let last = 1;
	for (let depth = 0.001; depth < GLOW_END; depth += 0.001) {
		const { share } = at(-depth);
		expect(share).toBeLessThan(last);
		last = share;
	}
	expect(last).toBeLessThan(0.001);
	// The moon's light starts with the sun five degrees down.
	expect(at(-Math.sin((5 * Math.PI) / 180)).share).toBeLessThan(1e-4);
	expect(at(-1)).toEqual({ share: 0, sunk: 1 });
});

describe('the evening that each frame writes to the materials', () => {
	/** A blue air at the horizon, brighter in blue than the twilight's violet at its luminance. */
	const AIR = [0.02, 0.03, 0.09] as const;
	const luminance = (c: readonly number[]) =>
		0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);

	/** The clouds on a stand-in scene, with the settings and the last values of each material. */
	async function drawn() {
		const made: { settings: Record<string, unknown>; values: Record<string, unknown> }[] = [];
		const mesh = {
			setRenderOrder: () => mesh,
			setRotation: () => mesh,
			setVisible: () => mesh,
		};
		const context = {
			scene: { createMesh: () => mesh },
			geometry: { sphere: () => ({}), circle: () => ({}) },
			textures: { fromData: () => ({}) },
			quality: { governor: { lowest: false } },
			engine: { capabilities: { tier: 'webgl2' } },
			materials: {
				shader(settings: Record<string, unknown>) {
					const values: Record<string, unknown> = {};
					made.push({ settings, values });
					return {
						setUniform(name: string, value: unknown) {
							values[name] = Array.isArray(value) ? [...value] : value;
						},
					};
				},
			},
		};
		const clouds = await createClouds(context as never, 'low');
		const holding = (name: string) => {
			const found = made.filter((m) => name in (m.settings.uniforms as object));
			expect(found, `the materials that take ${name}`).not.toHaveLength(0);
			return found;
		};
		/** One frame with the sun at a height, as the sine of its elevation, and at a bearing. */
		const frame = (height: number, x = 0.6, z = -0.8) => {
			const flat = Math.sqrt(1 - height * height);
			const light = { toward: [0, 1, 0], color: [0, 0, 0] } as const;
			clouds.update([...AIR], light, [x * flat, height, z * flat]);
			return (holding('glow')[0] as (typeof made)[number]).values;
		};
		return { clouds, frame, holding };
	}

	test('the sea and the sky take the violet and the light of the twilight, not the bare air', async () => {
		const { frame, holding } = await drawn();
		frame(-0.05);
		const lit = holding('tone');
		expect(lit).toHaveLength(4);
		for (const { values } of lit) {
			const [r, g, b] = values.tone as [number, number, number];
			expect(luminance([r, g, b]), 'the light of the whole sky').toBeGreaterThan(
				luminance(AIR) * 2,
			);
			expect(r, 'violet, with more red than green').toBeGreaterThan(g * 1.1);
			expect(b / r, 'less blue than the air').toBeLessThan((AIR[2] / AIR[0]) * 0.5);
		}
	});

	test("the air's own color comes back by day and at night, and holds in the studio", async () => {
		const { clouds, frame, holding } = await drawn();
		clouds.setClear(0);
		const plain: CloudLight = { tone: [0, 0, 0], warm: [0, 0, 0], lit: 0 };
		cloudLight(AIR, [0, 0, 0], TINT, 0, plain);
		const bare = () => {
			for (const { values } of holding('tone')) {
				for (let c = 0; c < 3; c++)
					expect((values.tone as number[])[c]).toBeCloseTo(plain.tone[c] as number, 6);
				expect((values.rest as number[])[2], 'no warm rest').toBe(0);
			}
		};
		for (const height of [0.4, -0.5]) {
			frame(height);
			bare();
		}
		clouds.setOutdoors(0);
		const dome = frame(-0.05);
		bare();
		expect([dome.twilight, dome.glow]).toEqual([0, 0]);
	});

	test("the glow lies over the sun's own bearing, and the bands fade as the sun sinks", async () => {
		const { frame } = await drawn();
		const set = { ...frame(0) };
		const [x, z] = set.rest as [number, number, number];
		expect(x).toBeCloseTo(0.6, 6);
		expect(z).toBeCloseTo(-0.8, 6);
		expect([set.glow, set.sunk, set.twilight, set.dim]).toEqual([1, 0, 1, 1]);
		const later = { ...frame(-0.05) };
		expect(later.glow as number).toBeLessThan(0.5);
		expect(later.glow as number).toBeGreaterThan(0);
		expect(later.sunk as number).toBeGreaterThan(0.5);
		expect(later.dim as number).toBeLessThan(0.8);
		expect(later.twilight).toBe(1);
	});

	test("the clouds hold a warm rest on the set sun's side, which only fades after sunset", async () => {
		const { frame, holding } = await drawn();
		let last = Infinity;
		for (let depth = 0; depth <= GLOW_END + 0.001; depth += GLOW_END / 8) {
			frame(-depth);
			const shares = holding('rest').map((m) => (m.values.rest as number[])[2] as number);
			expect(shares).toHaveLength(4);
			expect(
				new Set(shares).size,
				'the sea, its floor, its sheet and the dome hold the same rest',
			).toBe(1);
			const share = shares[0] as number;
			if (depth === 0) expect(share).toBeGreaterThan(0.5);
			expect(share).toBeLessThan(last);
			last = share;
		}
		expect(last).toBeLessThan(0.001);
	});

	test('the dome draws in one pass, since the camera stands inside it', async () => {
		const { holding } = await drawn();
		const [dome] = holding('glow');
		expect(dome?.settings.doubleSided).toBe(true);
		expect(dome?.settings.forceSinglePass).toBe(true);
	});
});

describe("the falls' feet in the cloud", () => {
	/** How far out the water add-on's own fall path is once the water has fallen `drop` meters. */
	const drawnOut = (speed: number, drop: number) => {
		const place: [number, number] = [0, 0];
		fallPlace(fallTime(drop), speed, place);
		return place;
	};

	test("the distance out follows the water add-on's fall path within a few centimeters", () => {
		for (const speed of [0.3, 0.8, 1.2, 2])
			for (const drop of [2, 10.5, 17, 40]) {
				const [out, fallen] = drawnOut(speed, drop);
				expect(Math.abs(fallen - drop)).toBeLessThan(0.01);
				expect(Math.abs(fallOut(speed, drop) - out)).toBeLessThan(0.03);
			}
	});

	test("each foot lies where the add-on's column meets the cloud's top, along the fall's way", () => {
		for (const lip of [LIPS.west, LIPS.east]) {
			const away = Math.sign(lip);
			const [dx, dz] = [away, away * streamSlope(lip)];
			const length = Math.hypot(dx, dz);
			const [out] = drawnOut(FALL.speed, WATER - CLOUD_TOP);
			const [x, z] = fallFoot(lip);
			expect(Math.abs(x - (lip + (dx / length) * out))).toBeLessThan(0.03);
			expect(Math.abs(z - (streamZ(lip) + (dz / length) * out))).toBeLessThan(0.03);
		}
	});
});

describe('the open sea that a pass keeps at High', () => {
	interface MadeMaterial {
		uniforms: Record<string, unknown>;
		keptSea: unknown;
		/** The maps of the billows and of the walls, as the material names them. */
		maps: unknown[];
		live: boolean;
	}

	/** The clouds on a stand-in engine with compute passes, and what they made there. */
	async function stage(
		preset: QualityPreset,
		options: CloudOptions = {},
		tier = 'webgpu',
		{ held = false, pixelRatio = 2 } = {},
	) {
		const seas: MadeMaterial[] = [];
		const passes: { live: boolean; values: readonly number[]; textures: unknown }[] = [];
		const log: string[] = [];
		const shown: { material: unknown }[] = [];
		const governor = { lowest: false };
		const context = {
			scene: {
				createMesh({ material }: { material: unknown }) {
					const mesh = {
						material,
						setRenderOrder: () => mesh,
						setRotation: () => mesh,
						setVisible: () => mesh,
						setMaterial(next: unknown) {
							mesh.material = next;
							log.push('setMaterial');
						},
					};
					shown.push(mesh);
					return mesh;
				},
			},
			geometry: { sphere: () => ({}), circle: () => ({}) },
			textures: {
				fromData: () => Object.assign(texture(1), { update() {} }),
				fromPass: (pass: { history?: boolean; layers?: number }) => {
					const { history = false, layers = 1 } = pass;
					const made = texture(layers * (history ? 2 : 1), { history, arrayLayers: layers });
					return Object.assign(made, { from: pass });
				},
			},
			render: {
				addPass({ textures, history }: { textures: unknown; history?: boolean }) {
					const pass = { live: true, values: [] as readonly number[], textures, history };
					passes.push(pass);
					return pass;
				},
				removePass(pass: { live: boolean }) {
					pass.live = false;
					log.push('removePass');
				},
				setPassEnabled() {},
				setPassUniforms(pass: { values: readonly number[] }, values: readonly number[]) {
					pass.values = [...values];
				},
			},
			quality: { governor },
			engine: { held, capabilities: { tier }, viewport: { height: 800, pixelRatio } },
			time: { now: 5 },
			materials: {
				shader(settings: {
					wgsl: string;
					uniforms: object;
					textures?: { billows?: unknown; walls?: unknown; keptSea?: { from?: unknown } };
				}) {
					// The engine's own check of the textures against what the WGSL declares.
					const declared = [...settings.wgsl.matchAll(/^var (\w+): (texture_2d\w*)<f32>;/gm)].map(
						([, name = '', type]) => ({ name, array: type === 'texture_2d_array' }),
					);
					textureSlots(declared, settings.textures ?? {}, {} as never, 'materials.shader');
					const made = {
						uniforms: structuredClone(settings.uniforms) as Record<string, unknown>,
						keptSea: settings.textures?.keptSea?.from,
						maps: [settings.textures?.billows, settings.textures?.walls],
						live: true,
						setUniform(name: string, value: unknown) {
							if (!made.live) throw new Error(`${name} went to a destroyed material`);
							made.uniforms[name] = Array.isArray(value) ? [...value] : value;
						},
						destroy() {
							made.live = false;
							log.push('destroy');
						},
					};
					if ('kept' in settings.uniforms) seas.push(made);
					return made;
				},
			},
		};
		const clouds = await createClouds(context as never, preset, options);
		const eye = { heading: 0 };
		const camera = {
			getPosition: (out: number[]) => out.splice(0, 3, 0, 10, 0),
			getRotation: (out: number[]) =>
				out.splice(0, 4, 0, Math.sin(eye.heading / 2), 0, Math.cos(eye.heading / 2)),
		};
		const step = () => {
			context.time.now += 1 / 60;
			clouds.step(camera as never);
		};
		return { clouds, step, eye, seas, passes, log, shown, governor };
	}

	/** Lets a change of the map's size through, which reaches the GPU as a picture. */
	const pictures = async () => {
		for (let k = 0; k < 4; k++) await Promise.resolve();
	};
	const browser = globalThis as Record<string, unknown>;
	const { ImageData: image, createImageBitmap: bitmap } = browser;
	beforeAll(() => {
		browser.ImageData = class {};
		browser.createImageBitmap = async () => ({ close() {} });
	});
	afterAll(() => {
		browser.ImageData = image;
		browser.createImageBitmap = bitmap;
	});

	test.each(['webgpu', 'webgpu-compat'])(
		'the material reads the pass from the first frame on, on %s',
		async (tier) => {
			const { step, seas, passes } = await stage('high', {}, tier);
			expect(passes).toHaveLength(1);
			expect(seas[0]?.keptSea).toBe(passes[0]);
			const read = passes[0]?.textures as unknown[] | undefined;
			expect(seas[0]?.maps[0]).toBe(read?.[0]);
			expect(seas[0]?.maps[1]).toBe(read?.[1]);
			expect(read?.[0]).not.toBe(read?.[1]);
			step();
			expect(seas[0]?.uniforms.kept).toBeGreaterThanOrEqual(1);
			expect(passes[0]?.values.slice(20, 23)).toEqual([48, 512, 1]);
		},
	);

	test('a preset that leaves High frees the pass, once no material reads it', async () => {
		const { clouds, step, seas, passes, log, shown } = await stage('high');
		clouds.fit('medium');
		expect(log).toEqual(['setMaterial', 'destroy', 'removePass']);
		expect(passes[0]?.live).toBe(false);
		const [old, now] = seas as [MadeMaterial, MadeMaterial];
		expect([old.live, now.live]).toEqual([false, true]);
		expect(shown.some((mesh) => mesh.material === now)).toBe(true);
		expect(now.keptSea).toBeUndefined();
		step();
		expect(now.uniforms.kept).toBe(0);
		// The material that came takes the light and the map as the old one did.
		clouds.update([0.4, 0.5, 0.6], { toward: [0, 1, 0], color: [1, 1, 1] }, [0, 1, 0]);
		await pictures();
		expect(now.uniforms).toMatchObject({ steps: 56, texels: 256, toward: [0, 1, 0] });
		expect(now.uniforms.tone).not.toEqual([0, 0, 0]);
	});

	test('a preset that comes to High makes the pass, with its own steps and map', async () => {
		const { clouds, step, seas, passes } = await stage('medium');
		expect(passes).toHaveLength(0);
		clouds.fit('high');
		expect(passes).toHaveLength(1);
		expect(seas[1]?.keptSea).toBe(passes[0]);
		step();
		// The larger map is still on its way, so the pass reads the one that is there.
		expect(passes[0]?.values.slice(20, 23)).toEqual([48, 256, 1]);
		await pictures();
		step();
		expect(passes[0]?.values.slice(20, 23)).toEqual([48, 512, 16]);
		expect(seas[1]?.uniforms).toMatchObject({ steps: 48, texels: 512 });
	});

	test.each([
		['low', {}, 'webgpu'],
		['medium', {}, 'webgpu'],
		['ultra', {}, 'webgpu'],
		['high', {}, 'webgl2'],
		['high', { turns: 1 }, 'webgpu'],
		['high', { reference: true }, 'webgpu'],
		['high', { hidden: true }, 'webgpu'],
	] as const)('nothing is kept at %s with %o on %s', async (preset, options, tier) => {
		const { step, seas, passes } = await stage(preset, options, tier);
		expect(passes).toHaveLength(0);
		step();
		expect(seas[0]?.uniforms.kept).toBe(0);
	});

	test('the pass rests while the sheet stands in for the march', async () => {
		const { step, seas, governor } = await stage('high');
		step();
		governor.lowest = true;
		step();
		expect(seas[0]?.uniforms.kept).toBe(0);
	});

	test("a new preset's material takes the light of now with it", async () => {
		const { clouds, seas } = await stage('high');
		clouds.update([0.4, 0.5, 0.6], { toward: [0, 0.6, 0.8], color: [1, 1, 1] }, [0, 1, 0]);
		clouds.fit('medium');
		const [old, now] = seas as [MadeMaterial, MadeMaterial];
		for (const name of ['tone', 'toward', 'warm', 'rest', 'lit'])
			expect(now.uniforms[name], name).toEqual(old.uniforms[name]);
		expect(now.uniforms.lit).toBeGreaterThan(0);
	});

	test('the pass sharpens by the pixels that the canvas draws', async () => {
		const strength = async (pixelRatio: number) => {
			const { step, eye, seas } = await stage('high', {}, 'webgpu', { pixelRatio });
			for (let k = 0; k < 100; k++) {
				eye.heading += 0.0001;
				step();
			}
			return (seas[0]?.uniforms.kept as number) - 1;
		};
		const [one, two] = [await strength(1), await strength(2)];
		expect(one).toBeGreaterThan(0.01);
		expect(two / one).toBeCloseTo(2, 2);
	});

	test("a clock that the address holds stops the pass's clouds too", async () => {
		const { step, seas, passes } = await stage('high', { clock: 42 });
		step();
		step();
		expect(passes[0]?.values[11]).toBe(42);
		expect(seas[0]?.uniforms.clock).toBe(42);
	});

	test('a held frame marches every pixel, so the frames before it change nothing', async () => {
		const { step, eye, seas, passes } = await stage('high', {}, 'webgpu', { held: true });
		for (let k = 0; k < 5; k++) {
			eye.heading += 0.01;
			step();
		}
		expect(passes[0]?.values[22]).toBe(1);
		expect(seas[0]?.uniforms.kept).toBe(1);
	});

	test('the address holds the turns of a round', async () => {
		const { step, passes } = await stage('high', { turns: 4 });
		step();
		step();
		expect(passes[0]?.values[22]).toBe(4);
	});
});
