// The lowest quality tier draws the city's plain form: no stains, no soft-shadowed lamp spots,
// no lamp-post shadows and no steel mask rules, and a skyline of the city's own towers alone.
// These checks drive the real builders on a stand-in scene that records what they draw and switch.
import { describe, expect, it } from 'bun:test';
import { createCity } from './city';
import { createFacades } from './facades';
import { planSkyline } from './skyline';
import { partsWithout } from './without';

interface RecordedBatch {
	count: number;
	active: number;
	casts: boolean | undefined;
	positions: { set(values: readonly number[], at: number): void };
	rotations: { set(values: readonly number[], at: number): void };
	scales: { set(values: readonly number[], at: number): void };
	values: Float32Array;
	markDirty(): void;
	setActiveCount(count: number): void;
	setCastShadows(cast: boolean): void;
}

interface RecordedLight {
	kind: 'point' | 'spot';
	options: Record<string, unknown>;
	intensity: number;
	range: number;
	casts: boolean;
	setIntensity(value: number): void;
	setRange(value: number): void;
	setCastShadows(cast: boolean): void;
	setDirection(): void;
}

interface RecordedMaterial {
	options: Record<string, unknown>;
	masked: boolean;
	set(values: Record<string, unknown>): void;
	setUniform(name: string, value: number): void;
	setSurfaceMasks(amounts: false | Record<string, number>): void;
}

function world() {
	const batches: RecordedBatch[] = [];
	const lights: RecordedLight[] = [];
	const materials: RecordedMaterial[] = [];
	const makeMaterial = (options: Record<string, unknown> = {}): RecordedMaterial => {
		const material: RecordedMaterial = {
			options,
			masked: options.surfaceMasks !== undefined,
			set() {},
			setUniform() {},
			setSurfaceMasks(amounts) {
				material.masked = amounts !== false;
			},
		};
		materials.push(material);
		return material;
	};
	const batchOf = (count: number, options: Record<string, unknown> = {}): RecordedBatch => {
		const batch: RecordedBatch = {
			count,
			active: count,
			casts: options.castShadows as boolean | undefined,
			positions: { set() {} },
			rotations: { set() {} },
			scales: { set() {} },
			values: new Float32Array(count * 4),
			markDirty() {},
			setActiveCount(value) {
				batch.active = value;
			},
			setCastShadows(cast) {
				batch.casts = cast;
			},
		};
		batches.push(batch);
		return batch;
	};
	const lightOf = (kind: 'point' | 'spot', options: Record<string, unknown>): RecordedLight => {
		const light: RecordedLight = {
			kind,
			options,
			intensity: Number(options.intensity ?? 0),
			range: Number(options.range ?? 0),
			casts: options.castShadows === true,
			setIntensity(value) {
				light.intensity = value;
			},
			setRange(value) {
				light.range = value;
			},
			setCastShadows(cast) {
				light.casts = cast;
			},
			setDirection() {},
		};
		lights.push(light);
		return light;
	};
	const context = {
		scene: {
			createMesh() {},
			createInstances: (_mesh: unknown, count: number, options: Record<string, unknown>) =>
				batchOf(count, options),
			createPointLight: (options: Record<string, unknown>) => lightOf('point', options),
			createSpotLight: (options: Record<string, unknown>) => lightOf('spot', options),
		},
		geometry: {
			plane: () => ({}),
			box: () => ({}),
			sphere: () => ({}),
		},
		materials: {
			shader: (options: Record<string, unknown>) => makeMaterial(options),
			standard: (options: Record<string, unknown>) => makeMaterial(options),
			decal: (options: Record<string, unknown>) => makeMaterial(options),
		},
		textures: {
			fromData: () => ({}),
		},
		quality: { preset: 'low' },
	};
	return { context, batches, lights, materials };
}

describe('the lowest quality tier of the city', () => {
	const wet = {
		surface: {
			uniforms: { wet0: [0, 0, 0, 0], wet1: [0, 0, 0, 0], wet2: [0, 0, 0, 0] },
			textures: { wetMirror: {} },
		},
		apply() {},
		setRain() {},
	};

	it('leaves out the stains, the soft lamp shadows, the mask rules and the lamp-post shadows', () => {
		const { context, batches, lights, materials } = world();
		const city = createCity(
			context as never,
			{} as never,
			partsWithout('signs'),
			wet as never,
			true,
		);
		// The two stain batches start with no rows, and the lamp posts cast no shadow.
		const stains = batches.filter((batch) => batch.count === 10 || batch.count === 11);
		expect(stains.map((batch) => batch.count)).toEqual([10, 11]);
		expect(stains.every((batch) => batch.active === 0)).toBe(true);
		const posts = batches.filter((batch) => batch.count === 162 && batch.casts !== undefined);
		expect(posts.length).toBe(2);
		expect(posts.every((batch) => batch.casts === false)).toBe(true);
		// Each soft lamp keeps its point light at full strength and draws no shadowed spot.
		const soft = lights.filter((light) => light.options.angle === 1.5);
		expect(soft.length).toBe(12);
		expect(soft.every((light) => !light.casts && light.intensity === 0)).toBe(true);
		const points = lights.filter((light) => light.kind === 'point');
		expect(points.length).toBe(162);
		expect(points.every((light) => light.intensity > 0)).toBe(true);
		// The steel takes its mask texture without the rules.
		const steel = materials.find((material) => material.options.surfaceMasks !== undefined);
		expect(steel?.masked).toBe(false);

		// Leaving the tier gives the city its full form back.
		city.fit('low', false);
		expect(stains.every((batch) => batch.active === batch.count)).toBe(true);
		expect(posts.every((batch) => batch.casts === true)).toBe(true);
		expect(soft.every((light) => light.casts && light.intensity > 0)).toBe(true);
		expect(steel?.masked).toBe(true);
		const half = points.filter((light) => Math.abs(light.intensity - 2200 * 0.74) < 1e-6);
		expect(half.length).toBe(12);

		// Entering the tier again cuts them again.
		city.fit('low', true);
		expect(stains.every((batch) => batch.active === 0)).toBe(true);
		expect(soft.every((light) => !light.casts && light.intensity === 0)).toBe(true);
		expect(steel?.masked).toBe(false);
	});
});

describe('the lowest quality tier of the skyline', () => {
	it('draws the city towers alone, with no far towers and no roof steel', () => {
		const { context, batches } = world();
		const skyline = planSkyline();
		const facades = createFacades(context as never, partsWithout('neon,bridges'), skyline);
		const towers = batches[0] as RecordedBatch;
		const steel = batches[3] as RecordedBatch;
		const near = skyline.buildings.length + skyline.upper.length;
		expect(towers.count).toBe(near + skyline.outer.length);
		expect(steel.count).toBeGreaterThan(0);

		facades.fit('low', true);
		expect(towers.active).toBe(near);
		expect(steel.active).toBe(0);

		facades.fit('low', false);
		expect(towers.active).toBe(towers.count);
		expect(steel.active).toBe(steel.count);
	});
});
