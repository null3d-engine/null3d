// The lowest quality tier draws the city's plain form: no stains, no soft-shadowed lamp spots,
// no lamp-post shadows and no steel mask rules, and a skyline of the city's own towers alone.
// These checks drive the real builders on a stand-in scene that records what they draw and switch.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createCity, groundWgsl } from './city';
import { createFacades } from './facades';
import { fittings, planSkyline } from './skyline';
import {
	LOWEST_SHADOW_CASCADES,
	LOWEST_SHADOW_DISTANCE,
	SSR_LOOK,
	skywayLensMarks,
	skywayPostLook,
	skywaySunShadow,
	skywayTierPost,
	TierCuts,
	updateLocalExposure,
} from './tier';
import { TIER_CARS, trafficCount } from './traffic';
import { partsWithout } from './without';

interface RecordedBatch {
	count: number;
	active: number;
	casts: boolean | undefined;
	receives: boolean;
	positions: { set(values: readonly number[], at: number): void };
	positionData: Float32Array;
	rotations: { set(values: readonly number[], at: number): void };
	scales: { set(values: readonly number[], at: number): void };
	values: Float32Array;
	markDirty(): void;
	setActiveCount(count: number): void;
	setCastShadows(cast: boolean): void;
	setReceiveShadows(receive: boolean): void;
}

interface RecordedLight {
	kind: 'point' | 'spot';
	options: Record<string, unknown>;
	intensity: number;
	range: number;
	casts: boolean;
	visible: boolean;
	setIntensity(value: number): void;
	setRange(value: number): void;
	setCastShadows(cast: boolean): void;
	setVisible(on: boolean): void;
	setDirection(): void;
}

interface RecordedMaterial {
	options: Record<string, unknown>;
	masked: boolean;
	mapped: Record<string, unknown>[];
	uniformWrites: [string, unknown][];
	set(values: Record<string, unknown>): void;
	setUniform(name: string, value: number | readonly number[]): void;
	setMaps(values: Record<string, unknown>): void;
	setSurfaceMasks(amounts: false | Record<string, number>): void;
}

function world() {
	const batches: RecordedBatch[] = [];
	const lights: RecordedLight[] = [];
	const materials: RecordedMaterial[] = [];
	const counters = { decals: 0 };
	const makeMaterial = (options: Record<string, unknown> = {}): RecordedMaterial => {
		const masks = options.surfaceMasks as Record<string, unknown> | undefined;
		const active =
			masks !== undefined &&
			['moss', 'dirt', 'rust', 'wear'].some(
				(key) => typeof masks[key] === 'number' && (masks[key] as number) > 0,
			);
		const material: RecordedMaterial = {
			options,
			masked: active,
			mapped: [],
			uniformWrites: [],
			set() {},
			setUniform(name, value) {
				material.uniformWrites.push([name, Array.isArray(value) ? [...value] : value]);
			},
			setMaps(values) {
				material.mapped.push(values);
			},
			setSurfaceMasks(amounts) {
				material.masked = amounts !== false;
			},
		};
		materials.push(material);
		return material;
	};
	const batchOf = (count: number, options: Record<string, unknown> = {}): RecordedBatch => {
		const positionData = new Float32Array(count * 3);
		const batch: RecordedBatch = {
			count,
			active: count,
			casts: options.castShadows as boolean | undefined,
			receives: options.receiveShadows === true,
			positionData,
			positions: {
				set(values, at) {
					positionData.set(values, at);
				},
			},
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
			setReceiveShadows(receive) {
				batch.receives = receive;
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
			visible: true,
			setIntensity(value) {
				light.intensity = value;
			},
			setRange(value) {
				light.range = value;
			},
			setCastShadows(cast) {
				light.casts = cast;
			},
			setVisible(on) {
				light.visible = on;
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
			decal: (options: Record<string, unknown>) => {
				counters.decals++;
				return makeMaterial(options);
			},
		},
		textures: {
			fromData: () => ({}),
			fromCanvas: () => ({}),
		},
		quality: { preset: 'low' },
	};
	return { context, batches, lights, materials, counters };
}

describe('the lowest quality tier of the city', () => {
	const wet = {
		surface: {
			uniforms: { wet0: [0, 0, 0, 0], wet1: [0, 0, 0, 0], wet2: [0, 0, 0, 0] },
			textures: { wetMirror: {} },
			update() {},
		},
		apply() {},
		setRain() {},
	};

	it('leaves out the stains, the soft lamp shadows, the mask rules and the lamp-post shadows', () => {
		const { context, batches, lights, materials, counters } = world();
		const city = createCity(
			context as never,
			{} as never,
			partsWithout('signs'),
			wet as never,
			true,
		);
		// No stain material or batch is made at a tier start, so no decal shaders are asked for.
		expect(counters.decals).toBe(0);
		expect(batches.filter((batch) => batch.count === 10 || batch.count === 11)).toEqual([]);
		const posts = batches.filter((batch) => batch.count === 162 && batch.casts !== undefined);
		expect(posts.length).toBe(2);
		expect(posts.every((batch) => batch.casts === false)).toBe(true);
		// Each soft lamp keeps its point light at full strength and draws no shadowed spot.
		const soft = lights.filter((light) => light.options.angle === 1.5);
		expect(soft.length).toBe(12);
		expect(soft.every((light) => !light.casts && !light.visible && light.intensity === 0)).toBe(
			true,
		);
		const points = lights.filter((light) => light.kind === 'point');
		expect(points.length).toBe(162);
		expect(points.every((light) => light.intensity > 0)).toBe(true);
		// The steel takes its mask texture with every rule amount at zero.
		const steel = materials.find((material) => material.options.surfaceMasks !== undefined);
		expect(steel?.masked).toBe(false);
		expect({ ...(steel?.options.surfaceMasks as Record<string, unknown>) }.moss).toBe(0);
		expect({ ...(steel?.options.surfaceMasks as Record<string, unknown>) }.wear).toBe(0);

		// Leaving the tier makes the stain materials, binds a new car mirror and gives the city its
		// full form back.
		const mirror = { name: 'car mirror' };
		city.setCarMirror(mirror as never);
		expect(materials[0]?.mapped).toEqual([{ carMirror: mirror }]);
		city.fit('low', false);
		const stains = batches.filter((batch) => batch.count === 10 || batch.count === 11);
		expect(counters.decals).toBe(2);
		expect(stains.map((batch) => batch.count)).toEqual([10, 11]);
		expect(stains.every((batch) => batch.active === batch.count)).toBe(true);
		expect(posts.every((batch) => batch.casts === true)).toBe(true);
		expect(soft.every((light) => light.casts && light.visible && light.intensity > 0)).toBe(true);
		expect(steel?.masked).toBe(true);
		const half = points.filter((light) => Math.abs(light.intensity - 2200 * 0.74) < 1e-6);
		expect(half.length).toBe(12);

		// Entering the tier again cuts them again, and leaving does not make the stains twice.
		city.fit('low', true);
		expect(stains.every((batch) => batch.active === 0)).toBe(true);
		expect(soft.every((light) => !light.casts && !light.visible && light.intensity === 0)).toBe(
			true,
		);
		expect(steel?.masked).toBe(false);
		city.fit('low', false);
		expect(counters.decals).toBe(2);
		expect(stains.every((batch) => batch.active === batch.count)).toBe(true);
	});

	it('writes the dry wet values once when the tier turns on and skips later updates', () => {
		const { context, materials } = world();
		const uniforms = { wet0: [0, 0, 0, 0], wet1: [0, 0, 0, 0], wet2: [0, 0.85, 0, 0] };
		const wet = {
			surface: {
				uniforms,
				textures: { wetMirror: {} },
				update(material: RecordedMaterial, time: number) {
					uniforms.wet2[0] = time;
					material.setUniform('wet2', [...uniforms.wet2]);
				},
			},
			apply() {},
			setRain(value: number) {
				uniforms.wet2[1] = value;
			},
		};
		const city = createCity(
			context as never,
			{} as never,
			partsWithout('signs'),
			wet as never,
			false,
		);
		const ground = materials[0] as RecordedMaterial;
		const wetWrites = () =>
			ground.uniformWrites
				.filter(([name]) => name === 'wet2')
				.map(([, value]) => value as number[]);
		city.fit('low', false);
		city.update(4);
		expect(wetWrites().at(-1)).toEqual([4, 0.85, 0, 0]);
		const written = wetWrites().length;

		// A live tier entry after the rain has stopped writes dry values at time 0 once.
		wet.setRain(0);
		city.fit('low', true);
		expect(wetWrites().slice(written)).toEqual([[0, 0, 0, 0]]);
		const afterEntry = wetWrites().length;

		// Later tier frames skip the wet-surface uniform writes.
		city.update(5);
		expect(wetWrites().length).toBe(afterEntry);

		city.fit('low', false);
		city.update(6);
		expect(wetWrites().at(-1)).toEqual([6, 0, 0, 0]);
	});

	it('returns dry ground before it reads its water, rings or car mirror', () => {
		const dry = groundWgsl.indexOf('if (material.wet2.y <= 0.0)');
		expect(dry).toBeGreaterThan(0);
		expect(groundWgsl.slice(dry, dry + 100)).toContain('return s;');
		expect(dry).toBeLessThan(groundWgsl.indexOf('wet_noise_depth(p, 16.0)'));
		expect(dry).toBeLessThan(groundWgsl.indexOf('textureSampleLevel(carMirror'));
		expect(dry).toBeLessThan(groundWgsl.indexOf('return wet_surface(s, input'));
	});
});

describe('the lowest quality tier of the skyline', () => {
	it('draws the city towers alone, with no far towers and no roof steel', () => {
		const { context, batches } = world();
		const skyline = planSkyline();
		const facades = createFacades(context as never, partsWithout('neon,bridges'), skyline);
		const towers = batches[0] as RecordedBatch;
		const mastsBatch = batches[1] as RecordedBatch;
		const beaconsBatch = batches[2] as RecordedBatch;
		const steel = batches[3] as RecordedBatch;
		const near = skyline.buildings.length;
		expect(towers.count).toBe(
			skyline.buildings.length + skyline.upper.length + skyline.outer.length,
		);
		expect(steel.count).toBeGreaterThan(0);
		const tops = fittings(skyline.buildings, skyline.upper).tops;
		const masts = skyline.buildings
			.map((building, k) => ({
				...building,
				crown: tops[k] ?? building.height,
			}))
			.filter((building) => building.crown > 96)
			.slice(0, 220);
		expect(masts.some((building) => building.crown > building.height)).toBe(true);
		const mastOf = (seed: number): number => 6 + ((seed * 17) % 14);

		facades.fit('low', true);
		expect(towers.active).toBe(near);
		expect(towers.receives).toBe(false);
		expect(steel.active).toBe(0);
		// Every mast and beacon stands on the drawn tower's roof, not above the cut setbacks.
		for (let k = 0; k < masts.length; k++) {
			const building = masts[k] as (typeof masts)[number];
			const mast = mastOf(building.seed);
			expect(mastsBatch.positionData[k * 3 + 1]).toBeCloseTo(building.height + mast / 2, 4);
			expect(beaconsBatch.positionData[k * 3 + 1]).toBeCloseTo(building.height + mast, 4);
		}

		facades.fit('low', false);
		expect(towers.active).toBe(towers.count);
		expect(towers.receives).toBe(true);
		expect(steel.active).toBe(steel.count);
		for (let k = 0; k < masts.length; k++) {
			const building = masts[k] as (typeof masts)[number];
			const mast = mastOf(building.seed);
			expect(mastsBatch.positionData[k * 3 + 1]).toBeCloseTo(building.crown + mast / 2, 4);
			expect(beaconsBatch.positionData[k * 3 + 1]).toBeCloseTo(building.crown + mast, 4);
		}
	});

	it('cuts every roof and bridge detail batch in the tier', () => {
		const { context, batches } = world();
		const saved = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
		(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
			getContext() {
				return {
					fillStyle: '#000',
					textAlign: 'center',
					textBaseline: 'middle',
					font: '',
					fillRect() {},
					fillText() {},
				};
			}
		};
		try {
			const facades = createFacades(context as never, partsWithout(null), planSkyline());
			// The towers, the masts, the beacons, then the detail: roof steel, neon, blade signs,
			// bridge plates, lift towers and halls.
			expect(batches.length).toBe(9);
			const detail = batches.slice(3);
			expect(detail.every((batch) => batch.count > 0)).toBe(true);

			facades.fit('low', true);
			expect(detail.every((batch) => batch.active === 0)).toBe(true);

			facades.fit('low', false);
			expect(detail.every((batch) => batch.active === batch.count)).toBe(true);
		} finally {
			if (saved === undefined) delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
			else (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = saved;
		}
	});

	it('leaves the roof detail unmade at a tier start and makes it when the tier leaves', () => {
		const { context, batches } = world();
		const skyline = planSkyline();
		const facades = createFacades(
			context as never,
			partsWithout('neon,bridges'),
			skyline,
			undefined,
			true,
		);
		// Only the towers, the masts and the beacons are made; the roof steel waits for the tier exit.
		expect(batches.length).toBe(3);
		facades.fit('low', false);
		expect(batches.length).toBe(4);
		const steel = batches[3] as RecordedBatch;
		expect(steel.count).toBeGreaterThan(0);
		expect(steel.active).toBe(steel.count);
	});
});

function tierRig(
	options: { fog?: boolean; shafts?: boolean; rain?: boolean; passMade?: boolean } = {},
) {
	const calls: string[] = [];
	const state = {
		passMade: options.passMade ?? false,
		mirror: { name: 'pass mirror' },
	};
	const stage = {
		show(part: string, on: boolean) {
			calls.push(`show:${part}:${on}`);
		},
		setShafts(on: boolean) {
			calls.push(`shafts:${on}`);
		},
		setAerialPerspective(value: number) {
			calls.push(`aerial:${value}`);
		},
		setVolumes(volumes: readonly unknown[]) {
			calls.push(`volumes:${volumes.length}`);
		},
	};
	const sun = {
		setShadow({
			angularSize,
			distance,
			cascades,
		}: {
			angularSize?: number;
			distance?: number;
			cascades?: number;
		}) {
			calls.push(`shadow:${angularSize}:${distance}:${cascades}`);
		},
	};
	const wet = {
		setRain(value: number) {
			calls.push(`rain:${value}`);
		},
	};
	const reflection = {
		setEnabled(on: boolean) {
			calls.push(`mirror:${on}`);
			if (on && !state.passMade) {
				state.passMade = true;
				return state.mirror as never;
			}
			return undefined;
		},
	};
	const city = {
		setCarMirror(texture: unknown) {
			calls.push(`bind:${texture === state.mirror}`);
		},
	};
	const hud = {
		on: {
			fog: options.fog ?? true,
			shafts: options.shafts ?? true,
			rain: options.rain ?? true,
		} as Record<string, boolean>,
		set(id: string, on: boolean) {
			calls.push(`hud:${id}:${on}`);
			hud.on[id] = on;
			if (cuts) {
				if (id === 'fog') cuts.fog(on);
				else if (id === 'shafts') cuts.shafts(on);
				else if (id === 'rain') cuts.rain(on);
			}
		},
	};
	let cuts: TierCuts;
	cuts = new TierCuts(
		{
			stage,
			sun,
			wet,
			reflection,
			city,
			hud,
			aerialPerspective: 2,
			sunAngularSize: 0.0093,
			shadowDistance: 700,
			lowestShadowDistance: 260,
			shadowCascades: 3,
			lowestShadowCascades: 1,
			rain: (on: boolean) => calls.push(`visible:${on}`),
			mist: () => [{ center: [0, 0, 0], size: [1, 1, 1] }] as never,
			post: (lowest) => calls.push(`post:${lowest}`),
			refresh: () => calls.push('refresh'),
		},
		false,
	);
	return { cuts, calls, hud, state };
}

describe('the lowest quality tier controller', () => {
	it('switches the cuts with the tier, saves the visitor wishes and refreshes the HUD', () => {
		const { cuts, calls, hud } = tierRig();
		cuts.apply(true, 0.85);
		expect(hud.on).toEqual({ fog: false, shafts: false, rain: false });
		expect(calls).toContain('show:fog:false');
		expect(calls).toContain('shafts:false');
		expect(calls).toContain('aerial:0');
		expect(calls).toContain('volumes:0');
		expect(calls).toContain('shadow:0:260:1');
		expect(calls).toContain('post:true');
		expect(calls).toContain('rain:0');
		expect(calls).toContain('mirror:false');
		expect(calls).toContain('visible:false');
		expect(calls.at(-1)).toBe('refresh');
		expect(calls).not.toContain('show:fog:true');

		calls.length = 0;
		cuts.apply(false, 0.85);
		expect(hud.on).toEqual({ fog: true, shafts: true, rain: true });
		expect(calls).toContain('aerial:2');
		expect(calls).toContain('volumes:1');
		expect(calls).toContain('shadow:0.0093:700:3');
		expect(calls).toContain('post:false');
		expect(calls).toContain('mirror:true');
		expect(calls).toContain('bind:true');
		expect(calls).toContain('rain:0.85');
		expect(calls).toContain('show:fog:true');
		expect(calls).toContain('shafts:true');
		expect(calls).toContain('visible:true');
		expect(calls.at(-1)).toBe('refresh');
	});

	it('keeps the visitor fog off and shafts on after a tier exit when the address asked for them', () => {
		const { cuts, calls, hud } = tierRig({ fog: false, shafts: true });
		cuts.apply(true, 0.85);
		cuts.apply(false, 0.85);
		expect(hud.on).toEqual({ fog: false, shafts: true, rain: true });
		expect(calls).not.toContain('hud:fog:true');
		expect(calls).not.toContain('show:fog:true');
		expect(calls).toContain('shafts:true');
	});

	it('keeps the fog, shaft and rain switches off while the tier lasts', () => {
		const { cuts, calls, hud } = tierRig();
		cuts.apply(true, 0.85);
		calls.length = 0;
		// A press starts from the HUD button's lit state; the tier turns it back off.
		hud.on.fog = true;
		cuts.fog(true);
		expect(hud.on.fog).toBe(false);
		expect(calls).not.toContain('show:fog:true');
		hud.on.shafts = true;
		cuts.shafts(true);
		expect(hud.on.shafts).toBe(false);
		expect(calls).not.toContain('shafts:true');
		hud.on.rain = true;
		cuts.rain(true);
		expect(hud.on.rain).toBe(false);
		expect(calls).toContain('hud:rain:false');
		expect(calls).toContain('visible:false');
		expect(calls).not.toContain('visible:true');
	});

	it('brings the fog back with the shafts outside the tier', () => {
		const { calls, hud } = tierRig({ fog: false, shafts: false });
		hud.set('shafts', true);
		expect(hud.on).toEqual({ fog: true, shafts: true, rain: true });
		expect(calls).toContain('show:fog:true');
		expect(calls).toContain('shafts:true');
	});
});

describe('the scene look that the tier switches', () => {
	it('starts the sun with the tier shadow and restores the presets shadow', () => {
		expect(LOWEST_SHADOW_DISTANCE).toBe(260);
		expect(LOWEST_SHADOW_CASCADES).toBe(1);
		expect(skywaySunShadow(true)).toEqual({
			distance: 260,
			cascades: 1,
			normalBias: 1.5,
			bias: 1,
			angularSize: 0,
		});
		expect(skywaySunShadow(false)).toEqual({
			distance: 700,
			cascades: 3,
			normalBias: 1.5,
			bias: 1,
			angularSize: 0.0093,
		});
	});

	it('leaves motion blur and reflections out of the tier post look', () => {
		const tier = skywayPostLook(true, true);
		expect('motionBlur' in tier).toBe(false);
		expect(tier.ssr).toBe(false);
		const full = skywayPostLook(false, true);
		expect(full.motionBlur).toEqual({ shutter: 0.5 });
		expect(full.ssr).toBe(SSR_LOOK);
		expect(skywayPostLook(false, false).ssr).toBe(false);
	});

	it('sets the lens marks to zero in the tier and with the lens off', () => {
		expect(skywayLensMarks(true, false)).toEqual({ aberration: 0, streak: 0, grain: 0 });
		expect(skywayLensMarks(false, true)).toEqual({ aberration: 0, streak: 0, grain: 0 });
		expect(skywayLensMarks(false, false)).toEqual({
			aberration: 0.8,
			streak: 0.45,
			grain: 0.035,
		});
	});

	it('writes the tier post callback and its marks, then gives the presets look back', () => {
		const cut = skywayTierPost(true, true, false);
		expect(cut.post).toEqual({ motionBlur: false, localExposure: false, ssr: false });
		expect(cut.marks).toEqual({ aberration: 0, streak: 0, grain: 0, speedBlur: 0 });
		const full = skywayTierPost(false, true, false);
		expect(full.post).toEqual({ motionBlur: { shutter: 0.5 }, ssr: SSR_LOOK });
		expect(full.marks).toEqual({ aberration: 0.8, streak: 0.45, grain: 0.035 });
		expect(skywayTierPost(false, false, false).post).toEqual({
			motionBlur: { shutter: 0.5 },
			ssr: false,
		});
	});

	it('wires the tier look and the lazy particle makers into the sketch', () => {
		const sketch = readFileSync(new URL('./sketch.ts', import.meta.url), 'utf8');
		for (const wire of [
			'shadow: skywaySunShadow(tier),',
			'post.set(skywayPostLook(tier, reflections));',
			'...skywayLensMarks(tier, lensOff),',
			'const look = skywayTierPost(lowest, reflections, lensOff);',
			'if (!tier) await Promise.all([makeWeather(), makeAir()]);',
			'if (!low) void makeAir();',
			'if (on && !cuts?.lowest) void makeWeather();',
		])
			expect(sketch).toContain(wire);
	});

	it('keeps the local exposure gate shut in the tier and writes it outside', () => {
		const local = { shadows: 1, highlights: 1 };
		expect(updateLocalExposure(true, 1, local)).toBe(false);
		expect(local).toEqual({ shadows: 1, highlights: 1 });
		expect(updateLocalExposure(false, 1, local)).toBe(true);
		expect(local.shadows).toBeCloseTo(0.7, 10);
		expect(local.highlights).toBeCloseTo(0.85, 10);
		expect(updateLocalExposure(false, 0, local)).toBe(true);
		expect(local.shadows).toBeCloseTo(0.85, 10);
		expect(local.highlights).toBeCloseTo(1, 10);
	});
});

describe('the lowest quality tier of the traffic', () => {
	it('caps the lanes cars in the tier while the stronger presets keep their counts', () => {
		expect(TIER_CARS).toBe(600);
		expect(trafficCount(6000, true)).toBe(TIER_CARS);
		expect(trafficCount(6000, false)).toBe(6000);
		expect(trafficCount(9000, false)).toBe(9000);
		expect(trafficCount(400, true)).toBe(400);
	});
});
