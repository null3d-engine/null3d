// The reflection cadence, as the sketch's quality gives it: the preset picks the row, the
// frame-budget governor lengthens it while frames take too long, and the feature host reports the
// cadence and the pass's share of a frame to the stats overlay. A page that draws no water has no
// such row, and the figures go when the water goes. The add-on's `water-bounds` debug view draws
// each body's bounds at the surface, and stops when another view replaces it. The surface also takes
// the share of the view's path through the water that the page asks for, and reads its depth alone
// by default. Rain rings the surface only when a page asks for it. The combined sample gives the
// same height and current as the single-purpose calls, and a shape's list form supplies its current.
import { describe, expect, it } from 'bun:test';
import type {
	Camera,
	FeatureStats,
	MeshArrays,
	PassSurface,
	QualityPreset,
	SketchContext,
	Vec3,
} from '@null3d/engine';
import { activateAddonDebugView, hasAddonDebugView } from '@null3d/engine/internal';
import { cameraOnBoat } from '../../../tests/pages/lib/camera-on-boat';
import { createOcean, type OceanBody } from './ocean';
import { createWater, type Water, type WaterOptions, type WaterWind } from './water';
import waterShader from './water.wgsl';
import waterLowestShader from './water-lowest.wgsl';

/** A scale that the governor gives a budget. */
type OnScale = (scale: number) => void;

/** The surface's uniform values. */
type SurfaceUniforms = Record<string, unknown>;

/** The layer of the wind field's texture in the packed flags. */
const windLayerOf = (uniforms: SurfaceUniforms | undefined): number =>
	((uniforms?.flags as number) ?? 0) & 255;

/** 1 when the surface has a wind field, and 0 when it has none. */
const windFieldOf = (uniforms: SurfaceUniforms | undefined): number =>
	(((uniforms?.flags as number) ?? 0) >> 18) & 1;

/** 1 when the bed comes from the shapes' own depth, and 0 when it comes from the scene's depth. */
const bedFromShapeOf = (uniforms: SurfaceUniforms | undefined): number =>
	(((uniforms?.flags as number) ?? 0) >> 9) & 1;

/** The layer of the state grid's texture in the packed flags. */
const stateLayerOf = (uniforms: SurfaceUniforms | undefined): number =>
	(((uniforms?.flags as number) ?? 0) >> 10) & 255;

/** 1 when the foam map's other values mark white water, and 0 when it holds one value alone. */
const foamSolidOf = (uniforms: SurfaceUniforms | undefined): number =>
	(((uniforms?.flags as number) ?? 0) >> 8) & 1;

/** One half of a packed pair of half floats: the first in the low half, the second in the high one. */
function halfOf(value: unknown, second: boolean): number {
	const buffer = new ArrayBuffer(4);
	const view = new DataView(buffer);
	view.setFloat32(0, value as number, true);
	const bits = view.getUint16(second ? 2 : 0, true);
	const sign = bits & 0x8000 ? -1 : 1;
	const exponent = (bits >> 10) & 0x1f;
	const mantissa = bits & 0x3ff;
	if (exponent === 0) return sign * mantissa * 2 ** -24;
	return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

/** The rain amount in the packed wind ripple and rain. */
const rainOf = (uniforms: SurfaceUniforms | undefined): number =>
	Math.floor(((uniforms?.windRain as number) ?? 0) / 4096) / 2048;

/** A sketch context whose quality the test moves, and which keeps what the page was told. */
function fakeContext(start: QualityPreset = 'medium') {
	const handlers = new Set<() => void>();
	/** The governor's steps of the budgets' scale that the budgets follow now. */
	let level = 0;
	const budgets = new Map<string, { min: number; onScale: OnScale | undefined; scale: number }>();
	const posted: unknown[] = [];
	/** The boxes that the add-on's debug view draws. */
	const boxes: [readonly number[], readonly number[], string][] = [];
	/** The options that each material was made with, and the arrays of each mesh. */
	const shaderOptions: Record<string, unknown>[] = [];
	/** The materials that the add-on made, in order, and the calls that swapped an object's material. */
	const materialMade: object[] = [];
	const swapped: { mesh: unknown; material: object }[] = [];
	/** The values that each call of a material's `set` gave it. */
	const uniforms: Record<string, unknown> = {};
	const materialSets: Record<string, unknown>[] = [];
	/** The textures that each call of a material's `setMaps` gave it. */
	const maps: unknown[] = [];
	const meshes: MeshArrays[] = [];
	/** The places that the add-on moved an object to. */
	const moves: number[][] = [];
	/** The meshes that the add-on made and has not destroyed, and how many objects draw each. */
	const held = new Map<unknown, number>();
	/** The textures that the add-on made and has not destroyed. */
	const textures = new Set<object>();
	/** The cadence that the add-on gave each pass, and each switch it set: the calls that it made. */
	const passEvery: [unknown, number][] = [];
	const passEnabled: [unknown, boolean][] = [];
	/** The order each object took and the visibility calls it got. */
	const orders: { mesh: unknown; order: number }[] = [];
	const shown: { mesh: unknown; visible: boolean }[] = [];
	/** The uniform calls that the materials got. */
	const uniformSets: Record<string, unknown>[] = [];
	/** The boxes of the surfaces that show the reflection, as each call gave them. */
	const shownBy: (readonly PassSurface[] | undefined)[] = [];
	const quality = {
		preset: start,
		settings: {},
		/** What the frame-budget governor has lowered, and whether the lowest tier applies. */
		governor: { lowest: false },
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
		quality,
		time: { held: false },
		// The tier picks a setting's WebGL2 column, which the cadence has none of.
		engine: {
			capabilities: { tier: 'webgpu' },
			viewport: { width: 1600, height: 900, pixelRatio: 1 },
		},
		page: {
			post(_type: string, data?: unknown) {
				posted.push(data);
			},
		},
		scene: {
			activeCamera: undefined as unknown,
			createMesh: (options: { mesh: unknown; material?: unknown }) => {
				let mesh = options.mesh;
				meshes.push(mesh as MeshArrays);
				held.set(mesh, (held.get(mesh) as number) + 1);
				// The sea moves its mesh about the camera, changes its shape and hides it on request.
				let drawnMaterial = options.material as object;
				return {
					get material() {
						return drawnMaterial;
					},
					setMaterial(next: object) {
						drawnMaterial = next;
						swapped.push({ mesh, material: next });
					},
					destroy: () => held.set(mesh, (held.get(mesh) as number) - 1),
					setPosition: (...place: number[]) => void moves.push(place),
					setRenderOrder: (order: number) => orders.push({ mesh, order }),
					setVisible: (visible: boolean) => shown.push({ mesh, visible }),
					setMesh: (next: unknown) => {
						held.set(mesh, (held.get(mesh) as number) - 1);
						mesh = next;
						meshes.push(mesh as MeshArrays);
						held.set(mesh, ((held.get(mesh) as number) ?? 0) + 1);
					},
				};
			},
		},
		geometry: {
			// The engine refuses to destroy a mesh that an object still draws.
			fromArrays: (arrays: object) => {
				const mesh = {
					...arrays,
					destroy() {
						if (held.get(mesh) !== 0) throw new Error('an object still draws this mesh');
						held.delete(mesh);
					},
				};
				held.set(mesh, 0);
				return mesh;
			},
		},
		materials: {
			shader: (options: Record<string, unknown>) => {
				shaderOptions.push(options);
				const made = {
					destroyed: false,
					set(values: Record<string, unknown>) {
						materialSets.push(values);
					},
					setMaps: (given: unknown) => maps.push(given),
					setUniform(name: string, value: unknown) {
						uniforms[name] = Array.isArray(value) ? [...value] : value;
						uniformSets.push({ [name]: value });
					},
					destroy() {
						made.destroyed = true;
					},
				};
				materialMade.push(made);
				return made;
			},
		},
		textures: {
			fromPass: () => ({ bytes: 4096, destroy() {} }),
			fromData: () => {
				const texture = { bytes: 4, destroy: () => textures.delete(texture) };
				textures.add(texture);
				return texture;
			},
		},
		render: {
			addPass: (options: { kind: string; shownBy?: readonly PassSurface[] }) => {
				if (options.kind === 'reflection') shownBy.push(options.shownBy);
				return { name: 'water', writes: 'water', place: 1 };
			},
			setPassShownBy(_pass: unknown, boxes?: readonly PassSurface[]) {
				shownBy.push(boxes);
			},
			setPassEnabled(pass: unknown, on: boolean) {
				passEnabled.push([pass, on]);
			},
			setPassEvery(pass: unknown, every: number) {
				passEvery.push([pass, every]);
			},
			removePass() {},
		},
		debug: {
			box(min: readonly number[], max: readonly number[], color: string) {
				boxes.push([min, max, color]);
			},
		},
	} as unknown as SketchContext;
	return {
		ctx: ctx as unknown as SketchContext & { quality: typeof quality },
		/** The last figures that the page was told. */
		figures: () => (posted.at(-1) as { features?: readonly FeatureStats[] } | undefined)?.features,
		posted,
		/** The boxes that the add-on's debug view drew: each one's low and high corners, and its color. */
		boxes,
		/** The options of the material, and the arrays of the meshes, that the last water made. */
		shaderOptions,
		/** The materials that the add-on made, and the swaps of an object's material. */
		materialMade,
		swapped,
		materialSets,
		maps,
		/** The last value of each uniform that the add-on changed by its name. */
		uniforms,
		meshes,
		moves,
		held,
		textures,
		/** The cadence and switch calls that the add-on made. */
		passEvery,
		passEnabled,
		orders,
		shown,
		uniformSets,
		shownBy,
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
		/** Applies or leaves the lowest quality tier, as the governor does, and tells the handlers. */
		lowestTo(on: boolean) {
			quality.governor.lowest = on;
			for (const handler of handlers) handler();
		},
		/** Switches the preset, as a menu does, and tells the change handlers. */
		presetTo(preset: QualityPreset) {
			quality.preset = preset;
			for (const handler of handlers) handler();
		},
	};
}

/** A camera at a place and a turn, which a test moves and turns, and a boat may carry. */
function fakeCamera(): {
	readonly isOrthographic: boolean;
	setParent(next: unknown): void;
	getParent(): unknown;
	readonly lensShift: readonly [number, number];
	readonly fov: number;
	getPosition(out: { [index: number]: number }): void;
	getRotation(out: { [index: number]: number }): void;
	getWorldPosition(out: { [index: number]: number }): void;
	getWorldQuaternion(out: { [index: number]: number }): void;
	carry(x: number, y: number, z: number, yaw: number): void;
	to(x: number, y: number, z: number): void;
	turnTo(yaw: number): void;
} {
	const place = [0, 1, 0];
	const turn = [0, 0, 0, 1];
	const world = { place: [0, 1, 0], turn: [0, 0, 0, 1] };
	let parent: unknown = null;
	return {
		setParent(next: unknown) {
			parent = next;
		},
		isOrthographic: false,
		getParent: () => parent,
		lensShift: [0, 0],
		fov: 45,
		getPosition(out) {
			for (let k = 0; k < 3; k++) out[k] = place[k] as number;
		},
		getRotation(out) {
			for (let k = 0; k < 4; k++) out[k] = turn[k] as number;
		},
		getWorldPosition: (out) => void Object.assign(out, world.place),
		getWorldQuaternion: (out) => void Object.assign(out, world.turn),
		/** Moves and turns the boat, and so the camera's place in the world alone. */
		carry(x, y, z, yaw) {
			parent = {};
			world.place = [x, y, z];
			world.turn = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
		},
		to(x, y, z) {
			place[0] = x;
			place[1] = y;
			place[2] = z;
		},
		turnTo(yaw) {
			turn[0] = 0;
			turn[1] = Math.sin(yaw / 2);
			turn[2] = 0;
			turn[3] = Math.cos(yaw / 2);
		},
	};
}

/** A number as a half float holds it, for numbers that are not tiny. */
function half(value: number): number {
	if (value === 0) return 0;
	const step = 2 ** (Math.floor(Math.log2(Math.abs(value))) - 10);
	return Math.round(value / step) * step;
}

/** A short river, from (0, 0) to (10, 0). */
const RIVER = {
	kind: 'river',
	middle: [
		[0, 0],
		[10, 0],
	],
	halfWidth: 2,
} as const;

/** Water on a sketch context, which the caller must destroy. */
function waterOn(
	context: ReturnType<typeof fakeContext>,
	options: Partial<WaterOptions> = {},
): Water {
	return createWater(
		context.ctx as unknown as SketchContext,
		{
			shapes: RIVER,
			...options,
		} as WaterOptions,
	);
}

/** The water's own figures, from what the page was told. */
function waterFigure(context: ReturnType<typeof fakeContext>): FeatureStats | undefined {
	return context.figures()?.find((figure) => figure.name === 'water');
}

describe('the reflection cadence', () => {
	it('takes its row from the preset', () => {
		const context = fakeContext('medium');
		const water = waterOn(context);
		expect(water.reflectionEvery).toBe(2);
		context.presetTo('ultra');
		expect(water.reflectionEvery).toBe(1);
		context.presetTo('low');
		expect(water.reflectionEvery).toBe(2);
		water.destroy();
	});

	it('doubles for each step that the governor takes, up to its cap', () => {
		const context = fakeContext('low');
		const water = waterOn(context);
		expect(water.reflectionEvery).toBe(2);
		context.step(1);
		expect(water.reflectionEvery).toBe(4);
		context.step(2);
		expect(water.reflectionEvery).toBe(8);
		context.step(3);
		expect(water.reflectionEvery).toBe(16);
		water.destroy();
	});

	it('takes the caller’s cadence for the presets that it names, and the governor still steps it', () => {
		const context = fakeContext('low');
		const water = waterOn(context, { reflectionEvery: { low: 3 } });
		expect(water.reflectionEvery).toBe(3);
		context.step(1);
		expect(water.reflectionEvery).toBe(6);
		// The governor keeps its steps across a preset change, so the new row starts there.
		context.presetTo('high');
		expect(water.reflectionEvery).toBe(2);
		context.step(0);
		expect(water.reflectionEvery).toBe(1);
		water.destroy();
	});

	it('draws the reflection in every frame while the camera moves, and takes the cadence back', () => {
		const context = fakeContext('low');
		const camera = fakeCamera();
		const water = waterOn(context, { camera: camera as unknown as Camera });
		// A still camera keeps the row: Low draws in every second frame.
		water.update();
		water.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(2);
		// A move draws the reflection in this frame.
		camera.to(1, 1, 0);
		water.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(1);
		// So does a turn, and the frame after it, which stands still again, takes the cadence back.
		camera.turnTo(0.3);
		water.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(1);
		// The governor's cadence is the one restored, not the preset's row alone.
		context.step(1);
		water.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(4);
		water.destroy();
	});

	it('names the stretches of water that show the reflection, waves and all', () => {
		const context = fakeContext('high');
		const lake = {
			kind: 'lake',
			shore: [
				[100, 100],
				[130, 100],
				[130, 130],
				[100, 130],
			],
		} as const;
		const water = waterOn(context, { shapes: [RIVER, lake], level: 3, waveAmplitude: 2 });
		const boxes = context.shownBy.at(-1) as readonly PassSurface[];
		expect(boxes.length).toBeGreaterThan(8);
		expect(boxes.length).toBeLessThanOrEqual(64);
		const holds = (x: number, y: number, z: number) =>
			boxes.some(({ min, max }) =>
				[x, y, z].every((v, k) => (min[k] as number) <= v && v <= (max[k] as number)),
			);
		for (const { positions, indices } of context.meshes)
			for (const corner of indices as Uint32Array) {
				const [x, , z] = (positions as Float32Array).subarray(corner * 3) as unknown as Vec3;
				expect(holds(x, 0.01, z) && holds(x, 5.99, z)).toBe(true);
			}
		// Nothing between the river and the lake shows the water, nor does the river's far end stand in
		// the box of its near end.
		expect(holds(50, 3, 50)).toBe(false);
		for (const { min, max } of boxes) if (max[0] < 50) expect(max[0] - min[0]).toBeLessThan(5);
		water.destroy();
	});

	it('names the whole sea with its highest crests, and none of it while the sea does not draw', () => {
		const context = fakeContext('high');
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
			level: 2,
			bands: [
				{ tile: 64, height: 2, wind: 9, direction: 0, seed: 1 },
				{ tile: 16, height: 1, wind: 5, direction: 1, seed: 2 },
			],
		});
		const all = context.shownBy.at(-1) as readonly PassSurface[];
		expect(all.map(({ min, max }) => [min[1], max[1]])).toEqual([[-2.5, 6.5]]);
		expect(all[0]?.min[0]).toBeLessThan(-1e6);
		expect(all[0]?.max[2]).toBeGreaterThan(1e6);
		ocean.setSurfaceDrawn(false);
		expect(context.shownBy.at(-1)).toEqual([]);
		ocean.setSurfaceDrawn(true);
		expect(context.shownBy.at(-1)).toEqual(all);
		ocean.destroy();
	});

	it('draws the reflection in every 16th frame in the lowest tier at rest, and a frame while moving', () => {
		const context = fakeContext('low');
		const camera = fakeCamera();
		const water = waterOn(context, { camera: camera as unknown as Camera });
		const last = () => context.passEvery.at(-1)?.[1];
		water.update();
		context.lowestTo(true);
		water.update();
		expect(last()).toBe(16);
		// A camera that moves still draws in every frame, whatever the tier says.
		camera.to(1, 1, 0);
		water.update();
		expect(last()).toBe(1);
		water.update();
		// Settled inside the tier: back to its 16.
		expect(last()).toBe(16);
		// Leaving the tier gives back the row, with the governor's steps.
		context.lowestTo(false);
		water.update();
		expect(last()).toBe(2);
		context.step(1);
		expect(last()).toBe(4);
		water.destroy();
	});

	it('draws the sea’s reflection in every 16th frame in the lowest tier at rest, and a frame while moving', () => {
		const context = fakeContext('low');
		const camera = fakeCamera();
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: camera as unknown as Camera,
		});
		const last = () => context.passEvery.at(-1)?.[1];
		ocean.update();
		context.lowestTo(true);
		ocean.update();
		expect(last()).toBe(16);
		camera.to(1, 1, 0);
		ocean.update();
		expect(last()).toBe(1);
		ocean.update();
		expect(last()).toBe(16);
		context.lowestTo(false);
		ocean.update();
		expect(last()).toBe(2);
		ocean.destroy();
	});

	it('draws the sea’s reflection in every frame while the camera moves, and takes the cadence back', () => {
		const context = fakeContext('low');
		const camera = fakeCamera();
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: camera as unknown as Camera,
		});
		// A still camera keeps the row: Low draws in every second frame.
		ocean.update();
		ocean.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(2);
		camera.to(1, 1, 0);
		ocean.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(1);
		camera.turnTo(0.3);
		ocean.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(1);
		// The governor's cadence is the one restored, not the preset's row alone.
		context.step(1);
		ocean.update();
		expect(context.passEvery.at(-1)?.[1]).toBe(4);
		ocean.destroy();
	});

	it('draws the reflection in every frame while a boat carries or turns the camera', () => {
		const context = fakeContext('low');
		const camera = fakeCamera();
		camera.carry(5, 1, 20, 0);
		const options = { camera: camera as unknown as Camera };
		const last = () => context.passEvery.at(-1)?.[1];
		for (const water of [
			waterOn(context, options),
			createOcean(context.ctx as unknown as SketchContext, options),
		]) {
			water.update();
			water.update();
			expect(last()).toBe(2);
			// The camera stands still on its boat, and the boat moves, then turns, then rests.
			camera.carry(6, 1, 20, 0);
			water.update();
			expect(last()).toBe(1);
			camera.carry(6, 1, 20, 0.3);
			water.update();
			expect(last()).toBe(1);
			water.update();
			expect(last()).toBe(2);
			water.destroy();
		}
	});

	it('keeps the sea’s mesh about a camera that a boat carries', () => {
		const context = fakeContext();
		const camera = fakeCamera();
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: camera as unknown as Camera,
			level: 2,
		});
		camera.to(3, 5, 4);
		ocean.update();
		expect(context.moves.at(-1)).toEqual([3, 2, 4]);
		camera.carry(9000, 5, -7000, 0);
		ocean.update();
		expect(context.moves.at(-1)).toEqual([9000, 2, -7000]);
		ocean.destroy();
	});

	it('follows a boat’s camera in the same frame from the late update, and a frame behind from the update', () => {
		const { camera, sail, frame } = cameraOnBoat();
		const context = fakeContext('low');
		const ocean = createOcean(context.ctx as unknown as SketchContext, { camera });
		const update = () => ocean.update();
		const last = () => [context.moves.at(-1)?.[0], context.passEvery.at(-1)?.[1]];
		// Before the first frame the world getters give the origin.
		frame({
			onUpdate: () => {
				sail(10, 0, 0);
				update();
			},
		});
		expect(last()[0]).toBe(0);
		frame({ onLateUpdate: update });
		frame({ onLateUpdate: update });
		expect(last()).toEqual([11, 2]);
		// The frame that moves the boat moves the sea and draws its mirror.
		frame({ onUpdate: () => sail(20, 0, 0), onLateUpdate: update });
		expect(last()).toEqual([21, 1]);
		frame({ onLateUpdate: update });
		expect(last()).toEqual([21, 2]);
		// An update before the engine moves the camera still sees it at rest at the old place.
		frame({
			onUpdate: () => {
				sail(30, 0, 0);
				update();
			},
		});
		expect(last()).toEqual([21, 2]);
		ocean.destroy();
	});

	it('refuses a sea whose body has no distance or no color', () => {
		const sea = (body: { color: readonly number[]; distance?: number }) => () =>
			createOcean(fakeContext('low').ctx as unknown as SketchContext, {
				camera: fakeCamera() as unknown as Camera,
				body: body as OceanBody,
			});
		const color = [0.012, 0.06, 0.105];
		sea({ color })().destroy();
		for (const distance of [0, -5, Number.NaN, Number.POSITIVE_INFINITY])
			expect(sea({ color, distance })).toThrow(/distance above 0/);
		for (const wrong of [
			[-1, 0, 0],
			[9, 9, 9],
			[0.1, 0.2],
			[0.1, Number.NaN, 0.2],
		])
			expect(sea({ color: wrong })).toThrow(/three numbers from 0 to 1/);
	});

	it('refuses a sea whose attenuation is too short for its shader', () => {
		const sea = (attenuationDistance: number) => () =>
			createOcean(fakeContext('low').ctx as unknown as SketchContext, {
				camera: fakeCamera() as unknown as Camera,
				material: { attenuationDistance },
			});
		sea(0.01)().destroy();
		expect(sea(1e-40)).toThrow(/attenuationDistance needs/);
	});

	it('refuses a cadence outside the frames that the reflection can wait', () => {
		const context = fakeContext('low');
		expect(() => waterOn(context, { reflectionEvery: { low: 0 } })).toThrow(/1 to 16 frames/);
		expect(() => waterOn(context, { reflectionEvery: { low: 20 } })).toThrow(/1 to 16 frames/);
	});
});

describe('the memory of a surface that goes', () => {
	it('gives back every mesh and texture of the water and of the sea, each time that they go', () => {
		const context = fakeContext();
		const camera = fakeCamera() as unknown as Camera;
		const still = [0, 0, 0, 0];
		const wind = {
			texture: {},
			size: 64,
			air: { base: still, gust: still, swirl: still, sent: still, surge: still },
			steadyAt() {},
		} as unknown as WaterWind;
		for (let round = 0; round < 3; round++) {
			const water = waterOn(context, { shapes: [RIVER, RIVER], wind });
			const ocean = createOcean(context.ctx as unknown as SketchContext, { camera });
			expect(context.held.size).toBe(3);
			water.destroy();
			ocean.destroy();
			expect(context.held.size).toBe(0);
			// The two textures of still air serve every water of the page.
			expect(context.textures.size).toBe(2);
		}
	});
});

describe('the bed that the water reads', () => {
	/** A river with a bed of its own, whose depth rises along x. */
	const BEDDED = {
		...RIVER,
		bed: (x: number) => 0.4 + x * 0.01,
	} as const;

	it('takes the shapes’ own depth and carries it in the mesh’s vertex colors', () => {
		const context = fakeContext('medium');
		const water = waterOn(context, { shapes: BEDDED, bed: 'shape' } as Partial<WaterOptions>);
		const options = context.shaderOptions.at(-1) as {
			vertexColors?: boolean;
			uniforms: SurfaceUniforms;
		};
		expect(options.vertexColors).toBe(true);
		expect(bedFromShapeOf(options.uniforms)).toBe(1);
		const colors = context.meshes.at(-1)?.colors as Float32Array;
		expect(colors).toBeDefined();
		// The first vertex stands at the river's start, where the bed is 0.4 m deep.
		expect(colors[3]).toBeCloseTo(0.4, 6);
		water.destroy();
	});

	it('gives the surface the rate at which the tint takes each color out', () => {
		const context = fakeContext('medium');
		const water = waterOn(context, {
			shapes: BEDDED,
			bed: 'shape',
			material: { attenuationColor: [0.5, 0.25, 1], attenuationDistance: 2 },
		} as Partial<WaterOptions>);
		const { uniforms } = context.shaderOptions.at(-1) as { uniforms: { absorption: number[] } };
		// Half of the red is gone after two meters, a quarter of the green is left, and all of the blue.
		expect(uniforms.absorption[0]).toBeCloseTo(Math.LN2 / 2, 6);
		expect(uniforms.absorption[1]).toBeCloseTo(Math.LN2, 6);
		expect(uniforms.absorption[2]).toBeCloseTo(0, 6);
		water.destroy();
	});

	it('leaves the scene’s depth alone by default', () => {
		const context = fakeContext('medium');
		const water = waterOn(context, { shapes: BEDDED } as Partial<WaterOptions>);
		const options = context.shaderOptions.at(-1) as {
			vertexColors?: boolean;
			uniforms: SurfaceUniforms;
		};
		expect(options.vertexColors).toBeUndefined();
		expect(bedFromShapeOf(options.uniforms)).toBe(0);
		expect(context.meshes.at(-1)?.colors).toBeUndefined();
		water.destroy();
	});
});

describe('the water’s figures in the stats overlay', () => {
	it('reports the cadence and the pass’s share of a frame under the add-on’s own name', () => {
		const context = fakeContext('medium');
		const water = waterOn(context);
		const figure = waterFigure(context);
		expect(figure?.settings).toEqual({ reflectionEvery: 2 });
		expect(figure?.budgetMs).toBe(1.7);
		expect(figure?.allowedMs).toBe(1.7);
		// The overlay adds up the GPU time of the reflection pass that the add-on made, which is the
		// feature's scope. The memory counts the mesh arrays and the foam texture that the add-on
		// made; the reflection target is the render graph's.
		expect(figure?.scope).toEqual([{ name: 'water', place: 1 }]);
		expect(figure?.gpuMs).toBeNull();
		expect(figure?.bytes).toBeGreaterThan(0);
		context.step(1);
		expect(waterFigure(context)?.settings).toEqual({ reflectionEvery: 4 });
		expect(waterFigure(context)?.allowedMs).toBe(1.275);
		water.destroy();
	});

	it('gives no row to a page that draws no water, and none after the water goes', () => {
		const context = fakeContext('medium');
		expect(context.posted).toEqual([]);
		const water = waterOn(context);
		expect(waterFigure(context)?.name).toBe('water');
		water.destroy();
		expect(context.figures()).toEqual([]);
	});
});

describe('a held frame', () => {
	it('gives the reflection pass a cadence, and leaves it to the engine’s hold', () => {
		const context = fakeContext();
		const water = waterOn(context, {
			reflectionEvery: { high: 4, medium: 4, low: 4, ultra: 4 },
		});
		// The add-on paces the pass with the preset's cadence rather than switching it on and off,
		// and the pass that it paces is the one that its feature draws and the overlay shows.
		expect(context.passEvery).toHaveLength(1);
		const [pass, every] = context.passEvery[0] as [{ name: string; place: number }, number];
		expect(every).toBe(4);
		expect(waterFigure(context)?.scope).toEqual([{ name: pass.name, place: pass.place }]);
		// The engine draws every pass in the frame that a hold captures, whatever its cadence, so
		// the add-on neither switches the pass off nor changes its cadence while the frame is held.
		(context.ctx as unknown as { time: { held: boolean } }).time.held = true;
		for (let k = 0; k < 8; k++) water.update();
		expect(context.passEnabled).toEqual([]);
		expect(context.passEvery).toHaveLength(1);
		water.destroy();
	});
});

describe('the water’s color along a low view', () => {
	/** The share that the surface’s uniforms give the view’s path through the water. */
	function viewPath(options: Partial<WaterOptions> = {}): number {
		const context = fakeContext();
		const water = waterOn(context, options);
		const material = context.shaderOptions.at(-1) as { uniforms?: SurfaceUniforms };
		const share = halfOf(material.uniforms?.viewFoam, false);
		water.destroy();
		return share;
	}

	it('gives the surface the share that the page asks for', () => {
		expect(viewPath({ colorAlongView: 0.22 })).toBeCloseTo(0.22, 3);
	});

	it('reads the depth alone unless the page asks otherwise', () => {
		expect(viewPath()).toBe(0);
	});
});

/** A shared grid whose texture swaps, as a preset change makes it again. */
function fakeState(layer: number) {
	const state = {
		texture: { layer } as { layer: number },
		pass: {},
		origin: [0, 0] as const,
		size: [32, 32] as const,
		width: 32,
		height: 32,
		cell: [1, 1] as const,
		runs: 0,
		destroyed: 0,
		/** The pushes waiting for the next step, and whether the solver pass is enabled. */
		pushes: 0,
		enabled: true,
		enabledCalls: [] as boolean[],
		push() {
			// The real grid refuses more than 256 pushes in one frame.
			if (++state.pushes > 256) throw new Error('a frame takes 256 pushes at most');
		},
		clearPushes() {
			state.pushes = 0;
		},
		setSteps() {},
		setEnabled(on: boolean) {
			state.enabled = Boolean(on);
			state.enabledCalls.push(state.enabled);
		},
		update() {
			state.runs++;
			state.pushes = 0;
		},
		destroy() {
			state.destroyed++;
		},
	};
	return state;
}

describe('a water surface with a state grid', () => {
	it('rewrites the packed state layer when a new grid texture arrives without a wind field', () => {
		const context = fakeContext();
		const state = fakeState(1);
		const foam = {
			texture: { bytes: 4, destroy() {} },
			solid: true,
			origin: [0, 0],
			size: [1, 1],
		} as unknown as NonNullable<WaterOptions['foam']>;
		const water = waterOn(context, {
			state: state as unknown as NonNullable<WaterOptions['state']>,
			foam,
		});
		const made = (context.shaderOptions.at(-1) as { uniforms: SurfaceUniforms }).uniforms;
		expect(made.flags).toBe(256 + 1024);
		expect(stateLayerOf(made)).toBe(1);
		expect(foamSolidOf(made)).toBe(1);
		expect(windFieldOf(made)).toBe(0);
		water.update();
		// A rebuilt grid starts on its first layer, and the surface reads that layer that frame.
		const fresh = { layer: 0 };
		state.texture = fresh;
		water.update();
		expect(context.maps.at(-1)).toEqual({ surfaceState: fresh });
		expect(context.uniforms.flags).toBe(256);
		expect(stateLayerOf(context.uniforms)).toBe(0);
		expect(foamSolidOf(context.uniforms)).toBe(1);
		// The grid's run then writes its other layer, which the flags follow.
		fresh.layer = 1;
		water.update();
		expect(context.uniforms.flags).toBe(256 + 1024);
		expect(stateLayerOf(context.uniforms)).toBe(1);
		water.destroy();
	});
});

describe('the rain on the surface', () => {
	/** The rain that the surface's uniforms start with. */
	const startingRain = (context: ReturnType<typeof fakeContext>) =>
		rainOf((context.shaderOptions.at(-1) as { uniforms?: SurfaceUniforms }).uniforms);

	it('is off by default', () => {
		const context = fakeContext();
		const water = waterOn(context);
		expect(startingRain(context)).toBe(0);
		water.destroy();
	});

	it('starts at the amount that the page asks for, and follows setRain', () => {
		const context = fakeContext();
		const water = waterOn(context, { rain: 0.4 });
		expect(startingRain(context)).toBeCloseTo(0.4, 3);
		water.setRain(1);
		// An unchanged amount, as a storm sets it every frame, sends nothing.
		water.setRain(1);
		water.setRain(0);
		expect(context.materialSets).toEqual([{ windRain: 4096 * 2048 }, { windRain: 0 }]);
		water.destroy();
	});

	it('refuses an amount outside 0 to 1, and names it', () => {
		const context = fakeContext();
		expect(() => waterOn(context, { rain: 1.5 })).toThrow(
			/rain must be from 0 to 1, and it is 1.5/,
		);
		const water = waterOn(context);
		expect(() => water.setRain(-0.1)).toThrow(/rain must be from 0 to 1/);
		expect(() => water.setRain(Number.NaN)).toThrow(/rain must be from 0 to 1/);
		water.destroy();
	});
});

describe('the water-bounds debug view', () => {
	it('draws the bounds of each body at the surface, and stops when turned off', () => {
		const context = fakeContext('medium');
		const water = waterOn(context, { level: 1.5 } as Partial<WaterOptions>);
		expect(hasAddonDebugView('water-bounds')).toBe(true);
		activateAddonDebugView('water-bounds');
		water.update();
		expect(context.boxes.length).toBe(water.bodies.length);
		const [min, max, color] = context.boxes[0] as [readonly number[], readonly number[], string];
		expect(color).toBe('#4fc3f7');
		expect([min[1], max[1]]).toEqual([1.5, 1.5]);
		// The river runs from (0, 0) to (10, 0), two meters to each side.
		expect(min[0]).toBeLessThanOrEqual(0);
		expect(max[0]).toBeGreaterThanOrEqual(10);
		expect(min[2]).toBeLessThanOrEqual(0);
		expect(max[2]).toBeGreaterThanOrEqual(0);
		activateAddonDebugView(undefined);
		water.update();
		expect(context.boxes.length).toBe(water.bodies.length);
		water.destroy();
		expect(hasAddonDebugView('water-bounds')).toBe(false);
	});
});

describe('the water at a point', () => {
	it('gives the same height and current as the single-purpose calls, and no current outside every body', () => {
		const context = fakeContext('medium');
		const water = waterOn(context);
		// The list holds x at 0, z at 1 and the time at 2.
		const place = new Float64Array([3.25, 0.75, 1.5]);
		const sample = new Float64Array(3);
		water.sampleAt(place, sample);
		expect(sample[0] as number).toBeCloseTo(water.surfaceHeight(3.25, 0.75, 1.5), 9);
		const current: [number, number] = [0, 0];
		water.currentAt(3.25, 0.75, current);
		expect(sample[1] as number).toBeCloseTo(current[0], 9);
		expect(sample[2] as number).toBeCloseTo(current[1], 9);
		expect(current[0]).toBeGreaterThan(0);
		// Outside the river the current is zero, as the single-purpose call gives it, while the
		// height keeps the first body's fallback.
		place[0] = 50.25;
		place[1] = 8.75;
		water.sampleAt(place, sample);
		expect(sample[0] as number).toBeCloseTo(water.surfaceHeight(50.25, 8.75, 1.5), 9);
		expect(sample[1]).toBe(0);
		expect(sample[2]).toBe(0);
		water.currentAt(50.25, 8.75, current);
		expect(current).toEqual([0, 0]);
		water.destroy();
	});

	it('follows the wave that the wind lifts, and tells a view what it needs to draw it', () => {
		const settings = [0, 0, 0, 0];
		const wind = {
			texture: { layer: 0 },
			size: 0,
			air: { base: settings, gust: settings, swirl: settings, sent: settings, surge: settings },
			steadyAt(_place: ArrayLike<number>, out: { [index: number]: number }) {
				out[0] = 3;
				out[1] = 4;
			},
		} as unknown as NonNullable<WaterOptions['wind']>;
		const context = fakeContext('medium');
		const still = waterOn(context, { ripple: 0.2, waveAmplitude: 0.5 });
		const calm = still.surfaceHeight(3.25, 0.75, 1.5);
		still.destroy();
		const water = waterOn(context, { ripple: 0.2, waveAmplitude: 0.5, wind });
		const sample = new Float64Array(6);
		water.sampleAt([3.25, 0.75, 1.5], sample);
		// The air moves at 5 m/s, and its direction shifts the crest.
		const height = 0.5 * 0.035 * 5;
		const phase = 3 * 0.919 + 4 * 0.394;
		const wave = Math.sin((3.25 * 0.7 + 0.75 * 0.3) * 0.5 + 1.5 * 2 + phase);
		expect(sample[0] as number).toBeCloseTo(calm + height * wave, 9);
		expect(water.surfaceHeight(3.25, 0.75, 1.5)).toBeCloseTo(sample[0] as number, 9);
		expect(sample[3] as number).toBeCloseTo(0.2 * 0.5, 9);
		expect(sample[4] as number).toBeCloseTo(height, 9);
		expect(sample[5] as number).toBeCloseTo(phase, 9);
		water.destroy();
	});

	it('reads the wind’s box where the field stands, for each camera that draws', () => {
		const settings = [0, 0, 0, 0];
		const wind = {
			texture: { layer: 1 },
			origin: [436, -364] as [number, number],
			size: 128,
			air: { base: settings, gust: settings, swirl: settings, sent: settings, surge: settings },
			steadyAt() {},
		} as unknown as WaterWind;
		const context = fakeContext('medium');
		const water = waterOn(context, { wind });
		const made = context.shaderOptions.at(-1)?.uniforms as SurfaceUniforms;
		expect(made).toMatchObject({ windOrigin: [436, -364] });
		expect(halfOf(made.softBox, true)).toBe(128);
		(wind.origin as [number, number])[0] = 440;
		water.update();
		expect(context.uniforms).toMatchObject({ windOrigin: [440, -364] });
		expect(windLayerOf(context.uniforms)).toBe(1);
		water.destroy();
		// The flags without the field's mark tell the shader that no field moves the surface.
		waterOn(context, {}).destroy();
		const noField = context.shaderOptions.at(-1)?.uniforms as SurfaceUniforms;
		expect(windFieldOf(noField)).toBe(0);
		expect(windLayerOf(noField)).toBe(0);
	});

	it('takes the wind’s new texture and box when a preset change makes the grid again', () => {
		const settings = [0, 0, 0, 0];
		const wind = {
			texture: { layer: 1 },
			origin: [0, 0],
			size: 128,
			air: { base: settings, gust: settings, swirl: settings, sent: settings, surge: settings },
			steadyAt() {},
		};
		const context = fakeContext('medium');
		const water = waterOn(context, { wind: wind as unknown as WaterWind });
		water.update();
		// The same grid gives no texture again.
		expect(context.maps).toEqual([]);
		const medium = { layer: 2 };
		wind.texture = medium;
		water.update();
		water.update();
		expect(context.maps).toEqual([{ wind: medium }]);
		expect(windLayerOf(context.uniforms)).toBe(2);
		expect(halfOf(context.uniforms.softBox, true)).toBe(128);
		// The Low preset keeps no grid, so the surface reads the steady field alone.
		const none = { layer: 0 };
		wind.texture = none;
		wind.size = 0;
		water.update();
		expect(context.maps).toEqual([{ wind: medium }, { wind: none }]);
		expect(windLayerOf(context.uniforms)).toBe(0);
		expect(halfOf(context.uniforms.softBox, true)).toBe(0);
		// The way back gives the box again.
		wind.texture = medium;
		wind.size = 128;
		water.update();
		expect(context.maps).toHaveLength(3);
		expect(windLayerOf(context.uniforms)).toBe(2);
		expect(halfOf(context.uniforms.softBox, true)).toBe(128);
		water.destroy();
	});

	it('keeps the time of a sent gust exact in the half-float texture that the surface reads', () => {
		const settings = [1, 1, 1, 0];
		// A gust sent after an hour, when a half float alone would hold the time to 2 seconds.
		const sent = [10.5, -3.25, 6, 3601.359375];
		const wind = {
			texture: { layer: 0 },
			size: 0,
			air: { base: settings, gust: settings, swirl: settings, sent, surge: settings },
			steadyAt() {},
		} as unknown as NonNullable<WaterOptions['wind']>;
		const context = fakeContext('medium');
		const made: { data: Float32Array }[] = [];
		(context.ctx.textures as { fromData: unknown }).fromData = (options: {
			data: Float32Array;
		}) => {
			made.push(options);
			return { bytes: 4, destroy() {} };
		};
		const water = waterOn(context, { wind });
		const data = made.find(({ data }) => data.length === 20 && data[14] === 6)
			?.data as Float32Array;
		const texels = [...data].map(half);
		expect((texels[15] as number) + (texels[11] as number)).toBe(3601.359375);
		expect(texels.slice(12, 15)).toEqual([10.5, -3.25, 6]);
		water.destroy();
	});

	it('refuses a wind field that cannot give the page its steady air', () => {
		const settings = [0, 0, 0, 0];
		const wind = {
			texture: { layer: 0 },
			size: 0,
			air: { base: settings, gust: settings, swirl: settings, sent: settings, surge: settings },
		} as unknown as NonNullable<WaterOptions['wind']>;
		expect(() => waterOn(fakeContext('medium'), { wind })).toThrow('steadyAt');
	});

	it('tells a view that the waves lie flat where a river meets a lake', () => {
		const context = fakeContext('medium');
		const water = waterOn(context, {
			ripple: 1,
			waveAmplitude: 1,
			shapes: [
				{
					kind: 'river',
					middle: [
						[0, 0],
						[20, 0],
					],
					halfWidth: 2,
					depth: 0.6,
					speed: 0.5,
				},
				{
					kind: 'lake',
					shore: [
						[14, -10],
						[34, -10],
						[34, 10],
						[14, 10],
					],
					depth: 1,
				},
			],
		});
		const sample = new Float64Array(6);
		let flattest = 1;
		for (let x = 2; x < 30; x += 0.25) {
			water.sampleAt([x, 0, 1.5], sample);
			const factor = sample[3] as number;
			// Waves whose factor is small stand no higher than that share of the open water's waves.
			expect(Math.abs(sample[0] as number)).toBeLessThanOrEqual(factor * 0.05 + 1e-9);
			flattest = Math.min(flattest, factor);
		}
		expect(flattest).toBeLessThan(0.1);
		water.sampleAt([4, 0, 1.5], sample);
		expect(sample[3]).toBeGreaterThan(0.9);
		water.destroy();
	});

	it('says whether a body of water covers the point', () => {
		const water = waterOn(fakeContext('medium'), {
			shapes: {
				kind: 'river',
				middle: [
					[0, 0],
					[10, 0],
				],
				halfWidth: 2,
			},
		});
		const sample = new Float64Array(7);
		water.sampleAt([5, 0.5, 0], sample);
		expect(sample[6]).toBe(1);
		water.sampleAt([5, 30, 0], sample);
		expect(sample[6]).toBe(0);
		water.destroy();
	});

	it('reads a shape’s own current from its list form, with no tuple', () => {
		const context = fakeContext('medium');
		let calls = 0;
		const water = waterOn(context, {
			shapes: {
				kind: 'river',
				middle: [
					[0, 0],
					[10, 0],
				],
				halfWidth: 2,
				currentInto(place, out) {
					calls++;
					out[0] = 2 * (place[0] as number);
					out[1] = 3 * (place[1] as number);
				},
			},
		});
		const place = new Float64Array([3.25, 0.75, 1.5]);
		const sample = new Float64Array(3);
		water.sampleAt(place, sample);
		expect(calls).toBeGreaterThan(0);
		expect(sample[1] as number).toBeCloseTo(6.5, 9);
		expect(sample[2] as number).toBeCloseTo(2.25, 9);
		water.destroy();
	});
});

describe('the shore feature and the sea’s cross-fade', () => {
	/** A small shore map whose depth falls across z, cheap to bake in a test. */
	const SHORE = {
		origin: [0, 0],
		size: [120, 60],
		width: 192,
		height: 96,
		depthAt: (_x: number, z: number) => -0.1 * z,
	} as const;

	it('draws the sea and the surf without depth writes, the sea before the surf', () => {
		const context = fakeContext('high');
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
			shore: SHORE,
		});
		// Two sea materials (the sea at surf 0 and the surf at surf 1) and the wash material all
		// blend without writing depth, because the sea and the surf overlap over the cross-fade band.
		const sea = context.shaderOptions[0] as { depthWrite?: boolean; uniforms: { surf: number } };
		const surf = context.shaderOptions[1] as { depthWrite?: boolean; uniforms: { surf: number } };
		const wash = context.shaderOptions[2] as { depthWrite?: boolean };
		expect(sea.uniforms.surf).toBe(0);
		expect(surf.uniforms.surf).toBe(1);
		expect(sea.depthWrite).toBe(false);
		expect(surf.depthWrite).toBe(false);
		expect(wash.depthWrite).toBe(false);
		// The wash draws first, then the sea, then the finer surf over it.
		expect(context.orders.map(({ order }) => order)).toEqual([-0.5, -0.25, -1]);
		ocean.destroy();
		expect(context.held.size).toBe(0);
	});

	it('keeps a sea without a shore’s material as it was, with depth writing on', () => {
		const context = fakeContext('high');
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
		});
		const sea = context.shaderOptions[0] as { depthWrite?: boolean };
		expect(Object.hasOwn(sea, 'depthWrite')).toBe(false);
		expect(context.orders.map(({ order }) => order)).toEqual([-0.5]);
		ocean.destroy();
	});

	it('registers a shore feature with preset mesh density, a budget and governor steps', () => {
		const context = fakeContext('low');
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
			shore: SHORE,
		});
		const shoreFigure = () => (context.figures() ?? []).find((figure) => figure.name === 'shore');
		expect(shoreFigure()?.settings).toEqual({ shoreMesh: 3.2 });
		expect(shoreFigure()?.budgetMs).toBeGreaterThan(0);
		expect(shoreFigure()?.bytes).toBeGreaterThan(0);
		// The governor doubles the aim at each step, up to its cap.
		context.step(1);
		expect(shoreFigure()?.settings).toEqual({ shoreMesh: 6.4 });
		context.step(2);
		expect(shoreFigure()?.settings).toEqual({ shoreMesh: 9.6 });
		context.step(0);
		expect(shoreFigure()?.settings).toEqual({ shoreMesh: 3.2 });
		// The mesh follows the preset's aim, rebuilding both shore meshes and keeping no old one.
		expect(context.held.size).toBe(3);
		const before = context.meshes.length;
		context.presetTo('high');
		expect(shoreFigure()?.settings).toEqual({ shoreMesh: 1.6 });
		expect(context.meshes.length).toBe(before + 2);
		expect(context.held.size).toBe(3);
		context.presetTo('low');
		expect(shoreFigure()?.settings).toEqual({ shoreMesh: 3.2 });
		expect(context.meshes.length).toBe(before + 4);
		expect(context.held.size).toBe(3);
		ocean.destroy();
		expect(context.held.size).toBe(0);
	});

	it('leaves shore work out at runtime and in the lowest tier, and gives it back', () => {
		const context = fakeContext('high');
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
			shore: SHORE,
		});
		ocean.setShoreDrawn(false);
		expect(context.shown.filter(({ visible }) => !visible).length).toBe(2);
		expect(context.uniformSets).toContainEqual({ shoreSize: [0, 0] });
		ocean.setShoreDrawn(true);
		expect(context.uniformSets).toContainEqual({ shoreSize: [120, 60] });
		context.lowestTo(true);
		ocean.update();
		expect(context.shown.at(-2)?.visible).toBe(false);
		expect(context.shown.at(-1)?.visible).toBe(false);
		context.lowestTo(false);
		ocean.update();
		expect(context.shown.at(-2)?.visible).toBe(true);
		expect(context.shown.at(-1)?.visible).toBe(true);
		ocean.destroy();
	});

	it('gives a plain sea only the ocean feature', () => {
		const context = fakeContext('high');
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
		});
		expect((context.figures() ?? []).map((figure) => figure.name)).toEqual(['ocean']);
		ocean.destroy();
	});
});

describe('the ripple that the wind raises', () => {
	it('refuses a slope outside 0 to 3.99', () => {
		for (const windRipple of [-0.1, 4, Number.NaN])
			expect(() => waterOn(fakeContext(), { windRipple })).toThrow(/windRipple must be from 0/);
		const water = waterOn(fakeContext(), { windRipple: 3.99 });
		water.destroy();
	});
});

describe('the lowest quality tier’s surface', () => {
	it('draws the lighter surface in the tier, and swaps and restores around it', () => {
		const context = fakeContext('low');
		context.lowestTo(true);
		const water = waterOn(context);
		expect(context.shaderOptions).toHaveLength(1);
		expect(context.shaderOptions[0]?.wgsl).toBe(waterLowestShader);
		const lightMaterial = context.materialMade[0];
		expect(context.swapped).toHaveLength(0);

		// Leaving the tier builds the fuller surface, swaps it in and frees the light one.
		context.lowestTo(false);
		expect(context.shaderOptions).toHaveLength(2);
		expect(context.shaderOptions[1]?.wgsl).toBe(waterShader);
		const fullMaterial = context.materialMade[1];
		expect(context.swapped).toHaveLength(1);
		expect(context.swapped[0]?.material).toBe(fullMaterial);
		expect((lightMaterial as { destroyed?: boolean }).destroyed).toBe(true);
		// The fuller surface starts with the water's own uniforms and maps.
		expect(context.shaderOptions[1]?.uniforms).toMatchObject({ ripple: 1 });
		expect(context.shaderOptions[1]?.textures).toMatchObject({ mirror: expect.anything() });

		// A second entry builds the light surface again and frees the fuller one.
		context.lowestTo(true);
		expect(context.shaderOptions).toHaveLength(3);
		expect(context.shaderOptions[2]?.wgsl).toBe(waterLowestShader);
		expect(context.swapped).toHaveLength(2);
		expect(context.swapped[1]?.material).toBe(context.materialMade[2]);
		expect((fullMaterial as { destroyed?: boolean }).destroyed).toBe(true);

		// The tier's own switch sets neither a shader nor a material change twice for one state.
		context.lowestTo(true);
		expect(context.shaderOptions).toHaveLength(3);

		// A destroyed water stops listening, so a later tier change builds nothing.
		water.destroy();
		context.lowestTo(false);
		expect(context.shaderOptions).toHaveLength(3);
	});

	it('keeps the caustics and rain that the page set across a swap', () => {
		const context = fakeContext('low');
		context.lowestTo(true);
		const water = waterOn(context);
		water.setCaustics([0.3, 0.2, 0.1]);
		water.setRain(0.5);
		context.lowestTo(false);
		const swapped = context.shaderOptions.at(-1) as { uniforms: SurfaceUniforms };
		expect(swapped.uniforms.caustics).toEqual([0.3, 0.2, 0.1]);
		expect(rainOf(swapped.uniforms)).toBeCloseTo(0.5, 3);
		water.destroy();
	});

	it('takes a resized grid’s live texture when the tier flips before an update', () => {
		const context = fakeContext('medium');
		const state = fakeState(1);
		const water = waterOn(context, {
			state: state as unknown as NonNullable<WaterOptions['state']>,
		});
		// The grid resized, which destroys its old texture, and the tier flips before water.update.
		const fresh = { layer: 0 };
		state.texture = fresh;
		context.lowestTo(true);
		expect(context.shaderOptions).toHaveLength(2);
		expect(context.shaderOptions[1]?.wgsl).toBe(waterLowestShader);
		expect(
			(context.shaderOptions[1] as { textures: Record<string, unknown> }).textures.surfaceState,
		).toBe(fresh);
		// Back to the fuller surface the same frame the grid resizes again.
		const full = { layer: 1 };
		state.texture = full;
		context.lowestTo(false);
		expect(context.shaderOptions).toHaveLength(3);
		expect(context.shaderOptions[2]?.wgsl).toBe(waterShader);
		expect(
			(context.shaderOptions[2] as { textures: Record<string, unknown> }).textures.surfaceState,
		).toBe(full);
		water.destroy();
	});

	it('makes no state grid of its own at a tier start', () => {
		const context = fakeContext('low');
		context.lowestTo(true);
		const water = waterOn(context, {
			state: { origin: [0, 0], size: [32, 32] },
		} as Partial<WaterOptions>);
		expect(water.state).toBeUndefined();
		expect(context.shaderOptions).toHaveLength(1);
		expect(context.shaderOptions[0]?.wgsl).toBe(waterLowestShader);
		water.destroy();
	});

	it('destroys its own grid in the tier, never binds it again, and makes a new one after', () => {
		const context = fakeContext('low');
		const stateOptions = { origin: [0, 0], size: [32, 32] } as Partial<WaterOptions>;
		const water = waterOn(context, { state: stateOptions } as Partial<WaterOptions>);
		const first = water.state;
		expect(first).toBeDefined();
		const grid = (first as { texture: object }).texture;
		context.lowestTo(true);
		expect(water.state).toBeUndefined();
		const light = context.shaderOptions.at(-1) as {
			wgsl: unknown;
			textures: Record<string, unknown>;
		};
		expect(light.wgsl).toBe(waterLowestShader);
		expect(light.textures.surfaceState).not.toBe(grid);
		context.lowestTo(false);
		expect(water.state).toBeDefined();
		expect(water.state).not.toBe(first);
		const full = context.shaderOptions.at(-1) as {
			wgsl: unknown;
			textures: Record<string, unknown>;
			uniforms: Record<string, unknown>;
		};
		expect(full.wgsl).toBe(waterShader);
		expect(full.textures.surfaceState).toBe((water.state as { texture: object }).texture);
		expect(full.uniforms.stateBox).toEqual([0, 0, 32, 32]);
		water.destroy();
	});

	it('keeps a shared grid stepping while the tier draws, while the surface reads none of it', () => {
		const context = fakeContext('low');
		context.lowestTo(true);
		const state = fakeState(1);
		const water = waterOn(context, {
			state: state as unknown as NonNullable<WaterOptions['state']>,
		});
		const runs = state.runs;
		water.update();
		// A shared grid is the page's, so it keeps stepping and the water still names it.
		expect(state.runs).toBe(runs + 1);
		expect(water.state as unknown).toBe(state);
		expect(state.enabledCalls).toEqual([]);
		context.lowestTo(false);
		water.update();
		expect(state.runs).toBe(runs + 2);
		water.destroy();
	});

	it('keeps a shared grid’s pushes under its cap through a tier entry and exit', () => {
		const context = fakeContext('low');
		context.lowestTo(true);
		const state = fakeState(1);
		const water = waterOn(context, {
			state: state as unknown as NonNullable<WaterOptions['state']>,
		});
		// A page that pushes every frame would pass the grid's 256-push cap if the grid went unstepped.
		for (let frame = 0; frame < 300; frame++) {
			state.push();
			water.update();
			if (frame === 150) context.lowestTo(false);
			if (frame === 200) context.lowestTo(true);
		}
		expect(state.runs).toBe(300);
		water.destroy();
	});
});

describe('the sea’s state grid in the lowest tier', () => {
	it('stops an owned grid’s solver while the tier draws and starts it again after', () => {
		const context = fakeContext('low');
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
			state: { origin: [0, 0], size: [32, 32] },
		});
		expect(ocean.state).toBeDefined();
		const before = context.passEnabled.length;
		context.lowestTo(true);
		ocean.update();
		expect(ocean.state).toBeUndefined();
		expect(context.passEnabled.slice(before).at(-1)?.[1]).toBe(false);
		expect(context.uniforms.stateBox).toEqual([0, 0, 0, 0]);
		context.lowestTo(false);
		ocean.update();
		expect(ocean.state).toBeDefined();
		expect(context.passEnabled.at(-1)?.[1]).toBe(true);
		expect(context.uniforms.stateBox).toEqual([0, 0, 32, 32]);
		ocean.destroy();
	});

	it('makes no owned grid at a tier start, and makes it when the tier ends', () => {
		const context = fakeContext('low');
		context.lowestTo(true);
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
			state: { origin: [0, 0], size: [32, 32] },
		});
		const made = context.shaderOptions.at(-1) as { uniforms: Record<string, unknown> };
		expect(made.uniforms.stateBox).toEqual([0, 0, 0, 0]);
		expect(ocean.state).toBeUndefined();
		context.lowestTo(false);
		ocean.update();
		expect(ocean.state).toBeDefined();
		expect(context.uniforms.stateBox).toEqual([0, 0, 32, 32]);
		ocean.destroy();
	});

	it('keeps a shared grid stepping while the tier draws, stops the sea’s reads, and reads it after', () => {
		const context = fakeContext('low');
		context.lowestTo(true);
		const state = fakeState(1);
		const ocean = createOcean(context.ctx as unknown as SketchContext, {
			camera: fakeCamera() as unknown as Camera,
			state: state as unknown as NonNullable<WaterOptions['state']>,
		});
		const made = context.shaderOptions.at(-1) as { uniforms: Record<string, unknown> };
		expect(made.uniforms.stateBox).toEqual([0, 0, 0, 0]);
		// A shared grid is the page's: the sea still names it, the solver keeps stepping, and only
		// the sea's reads stop.
		expect(ocean.state as unknown).toBe(state);
		const runs = state.runs;
		ocean.update();
		expect(state.runs).toBe(runs + 1);
		expect(state.enabled).toBe(true);
		expect(state.enabledCalls).toEqual([]);
		context.lowestTo(false);
		ocean.update();
		expect(state.runs).toBe(runs + 2);
		expect(state.enabledCalls).toEqual([]);
		expect(ocean.state as unknown).toBe(state);
		expect(context.uniforms.stateBox).toEqual([0, 0, 32, 32]);
		ocean.destroy();
	});
});
