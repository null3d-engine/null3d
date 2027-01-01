import { beforeEach, describe, expect, test } from 'bun:test';
import {
	Quaternion,
	DirectionalLight as ThreeDirectional,
	PointLight as ThreePoint,
	SpotLight as ThreeSpot,
	Vector3,
} from 'three';
import { type EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import * as C from '../generated/core';
import { fromHex } from '../math/color';
import { lightingState } from '../quality/bounce-verdict';
import type { CoreGlue } from '../shared/core';
import { withCallValues } from './fake-call-values';
import type { LightImagePixels, LightPattern } from './light-images';
import { CoreMemory } from './memory';
import { type Light, type PointLight, Scene } from './scene';
import { Texture, type Textures } from './textures';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** Scene slots of the fake core, and records of its command ring. */
const CAPACITY = 31;
const RING = 256;
/** The frame that the fake scene says it runs. */
const FRAME = 3;
/** The layer in the light tables that the fake core gives the first image, plus one. */
const IMAGE_LAYER = 5;

/**
 * A core that hands out slots and light rows, keeps the command ring, and records light calls.
 * `capacity` is the number of scene slots that it holds; the default is what the other tests use.
 */
function fakeCore(capacity = CAPACITY) {
	// Enough memory for a light's image, which holds every mip level of the largest picture.
	const memory = new WebAssembly.Memory({ initial: 64 });
	/**
	 * Where the fake core keeps its arrays in memory: each of the seven scene fields, then the
	 * ring, then the handles that a reserve of many objects gives, then images. A field holds the
	 * rotations of every slot.
	 */
	const stride = Math.max(512, (capacity + 1) * 16);
	const AT = {
		fields: 0,
		records: 7 * stride,
		write: 7 * stride + 8192,
		read: 7 * stride + 8196,
		handles: 7 * stride + 9216,
		images: 7 * stride + 16384,
	};
	let slot = 0;
	let row = 0;
	/** Each light row's kind, object, colors by code and numbers by code. */
	const rows = new Map<
		number,
		{
			kind: number;
			handle: number;
			colors: number[][];
			values: (number | undefined)[];
			hero: number;
			live: boolean;
		}
	>();
	/** The light rows whose images the scene asked the core to make room for. */
	const images: number[] = [];
	/** The texels across a side that the scene asked for each of those images. */
	const sizes: number[] = [];
	/** Each light row whose picture another light was asked to share, with that light's row. */
	const shares: number[][] = [];
	/** Each light row given a picture from a texture, with the texture's handle and the size. */
	const textureMaps: number[][] = [];
	/** The places that the light tables hold for pictures. */
	const PLACES = 32;
	/** The place that each light row with a picture holds, and the light rows of each place. */
	const placeOf = new Map<number, number>();
	const places = new Map<number, Set<number>>();
	/** The code and the two details of the core's last failure. */
	let failure: { code: number; a: number; b: number } | undefined;
	/**
	 * Puts light row `light` in a place: its own when it holds one alone, else the lowest free one.
	 * Returns false, and keeps the place it had, when all 32 are taken.
	 */
	const hold = (light: number): boolean => {
		const own = placeOf.get(light);
		if (own !== undefined && places.get(own)?.size === 1) return true;
		let free = 0;
		for (let place = 1; place <= PLACES; place++) {
			if (!places.has(place)) {
				free = place;
				break;
			}
		}
		if (free === 0) return false;
		if (own !== undefined) {
			const users = places.get(own) as Set<number>;
			users.delete(light);
			if (users.size === 0) places.delete(own);
		}
		places.set(free, new Set([light]));
		placeOf.set(light, free);
		return true;
	};
	/** Takes light row `light` out of its place, if it holds one. */
	const release = (light: number): void => {
		const own = placeOf.get(light);
		if (own === undefined) return;
		const users = places.get(own) as Set<number>;
		users.delete(light);
		if (users.size === 0) places.delete(own);
		placeOf.delete(light);
	};
	const glue = {
		lastErrorCode: () => failure?.code ?? 0,
		lastErrorDetail: (index: number) => (index === 0 ? failure?.a : failure?.b) ?? 0,
		sceneCapacity: () => capacity,
		sceneArrays: (field: number) => AT.fields + field * stride,
		commandRing: (field: number) => [AT.records, RING, AT.write, AT.read][field] as number,
		reserveObject: () => ++slot,
		reserveObjects: (count: number) => {
			const handles = new Uint32Array(memory.buffer, AT.handles, count);
			for (let k = 0; k < count; k++) handles[k] = ++slot;
			return AT.handles;
		},
		createLight: (handle: number, kind: number) => {
			rows.set(++row, { kind, handle, colors: [], values: [], hero: 0, live: true });
			return row;
		},
		// As in the core, a copy takes the source's numbers but names none of its images.
		copyLight: (light: number, handle: number) => {
			const source = rows.get(light) as NonNullable<ReturnType<typeof rows.get>>;
			const values = [...source.values];
			values[C.LIGHT_VALUE_IMAGE] = 0;
			rows.set(++row, { ...source, handle, colors: [...source.colors], values, live: true });
			return row;
		},
		shareLightImage: (from: number, to: number) => {
			const image = rows.get(from)?.values[C.LIGHT_VALUE_IMAGE];
			if (!image) return 0;
			const place = placeOf.get(from);
			if (place === undefined) return 0;
			shares.push([from, to]);
			(rows.get(to) as { values: (number | undefined)[] }).values[C.LIGHT_VALUE_IMAGE] = image;
			release(to);
			(places.get(place) as Set<number>).add(to);
			placeOf.set(to, place);
			return 1;
		},
		setLightMapTexture: (light: number, texture: number, size: number) => {
			textureMaps.push([light, texture, size]);
			(rows.get(light) as { values: (number | undefined)[] }).values[C.LIGHT_VALUE_IMAGE] =
				IMAGE_LAYER;
			hold(light);
			return 0;
		},
		destroyLight: (light: number) => {
			(rows.get(light) as { live: boolean }).live = false;
			return 0;
		},
		setLightColor: (light: number, which: number, r: number, g: number, b: number) => {
			(rows.get(light) as { colors: number[][] }).colors[which] = [r, g, b];
			return 0;
		},
		setLightValue: (light: number, which: number, value: number) => {
			(rows.get(light) as { values: (number | undefined)[] }).values[which] = value;
			return 0;
		},
		setLightHero: (light: number, object: number) => {
			const row = rows.get(light);
			if (!row) return 1;
			row.hero = object;
			return 0;
		},
		lightImage: (light: number, size: number) => {
			if (!rows.has(light)) return 0;
			if (!hold(light)) {
				failure = { code: 1501, a: 16, b: PLACES };
				return 0;
			}
			failure = undefined;
			images.push(light);
			sizes.push(size);
			return AT.images;
		},
		finishLightImage: (light: number) => {
			(rows.get(light) as { values: (number | undefined)[] }).values[C.LIGHT_VALUE_IMAGE] =
				IMAGE_LAYER;
			return 0;
		},
		removeLightImage: (light: number) => {
			(rows.get(light) as { values: (number | undefined)[] }).values[C.LIGHT_VALUE_IMAGE] = 0;
			release(light);
			return 0;
		},
	};
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	const scene = new Scene(core, { frame: FRAME }, false);
	/** The command records the scene queued, as [operation, handle, a, b]. */
	const commands = () => {
		const words = new Uint32Array(memory.buffer, AT.records, RING * C.COMMAND_WORDS);
		const written = new Uint32Array(memory.buffer, AT.write, 1)[0] as number;
		return Array.from({ length: written }, (_, k) => [...words.subarray(k * 4, k * 4 + 4)]);
	};
	/** A light's row in the fake light table. */
	const tableRow = (light: Light) => rows.get(light.id) as NonNullable<ReturnType<typeof rows.get>>;
	/** An object's rotation quaternion, as the scene wrote it. */
	const rotation = (light: Light) => [
		...new Float32Array(
			memory.buffer,
			AT.fields + C.SCENE_FIELD_ROTATIONS * stride + light.slot * 16,
			4,
		),
	];
	/** The direction of an object's -Z axis after its rotation. */
	const pointing = (light: Light) => {
		const [x, y, z, w] = rotation(light) as [number, number, number, number];
		return new Vector3(0, 0, -1).applyQuaternion(new Quaternion(x, y, z, w)).toArray();
	};
	return {
		scene,
		commands,
		tableRow,
		rotation,
		pointing,
		images,
		sizes,
		shares,
		textureMaps,
	};
}

/** The error that `call` throws. */
function thrown(call: () => void): EngineError {
	try {
		call();
	} catch (error) {
		return error as EngineError;
	}
	throw new Error('the call did not throw');
}

/** Expects two lists of numbers to match to about the precision of a 32-bit float. */
function expectClose(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
	expect(actual.length).toBe(expected.length);
	for (let k = 0; k < expected.length; k++)
		expect(actual[k] as number).toBeCloseTo(expected[k] as number, 6);
}

/** A hex color in linear RGB, as the engine lights with it. */
const linear = (hex: number) => fromHex([0, 0, 0], hex);

describe('creating lights', () => {
	test('each create call makes an object and a light row of its kind', () => {
		const { scene, commands, tableRow } = fakeCore();
		const lights = [
			scene.createDirectionalLight(),
			scene.createPointLight({ range: 5 }),
			scene.createSpotLight({ range: 5 }),
			scene.createHemisphereLight(),
			scene.createAmbientLight(),
		];
		const kinds = [
			C.LIGHT_KIND_DIRECTIONAL,
			C.LIGHT_KIND_POINT,
			C.LIGHT_KIND_SPOT,
			C.LIGHT_KIND_HEMISPHERE,
			C.LIGHT_KIND_AMBIENT,
		];
		expect(lights.map((light) => tableRow(light).kind)).toEqual(kinds);
		expect(lights.map((light) => tableRow(light).handle)).toEqual(lights.map((l) => l.handle));
		const creates = commands().filter(([op]) => ((op as number) & 0xff) === C.COMMAND_CREATE);
		expect(creates.map(([op, handle, parent, mesh]) => [op, handle, parent, mesh])).toEqual(
			lights.map((light) => [
				C.COMMAND_CREATE | (C.FLAG_VISIBLE << 8),
				light.handle,
				0,
				C.CORE_NO_MESH,
			]),
		);
	});

	test('lights keep the defaults of the light table, and write only the options given', () => {
		const { scene, tableRow } = fakeCore();
		const sun = scene.createDirectionalLight();
		expect(tableRow(sun).colors).toEqual([]);
		expect(tableRow(sun).values).toEqual([]);
		// A point light's range has no default, so it is always written.
		const lamp = scene.createPointLight({ range: 4 });
		expect(tableRow(lamp).values).toEqual([undefined, 4]);
	});

	test('the options land in their fields, colors in linear RGB', () => {
		const { scene, tableRow } = fakeCore();
		const spot = scene.createSpotLight({
			color: 0xff8800,
			intensity: 30,
			range: 12,
			decay: 1.5,
			angle: 0.4,
			penumbra: 0.25,
		});
		expectClose(tableRow(spot).colors[C.LIGHT_COLOR_MAIN] as number[], linear(0xff8800));
		const values = tableRow(spot).values;
		expect(values[C.LIGHT_VALUE_INTENSITY]).toBe(30);
		expect(values[C.LIGHT_VALUE_RANGE]).toBe(12);
		expect(values[C.LIGHT_VALUE_DECAY]).toBe(1.5);
		expect(values[C.LIGHT_VALUE_ANGLE]).toBe(0.4);
		expect(values[C.LIGHT_VALUE_PENUMBRA]).toBe(0.25);

		const sky = scene.createHemisphereLight({
			skyColor: '#dfe8ff',
			groundColor: '#404040',
			intensity: 0.6,
		});
		expectClose(tableRow(sky).colors[C.LIGHT_COLOR_MAIN] as number[], linear(0xdfe8ff));
		expectClose(tableRow(sky).colors[C.LIGHT_COLOR_GROUND] as number[], linear(0x404040));
		expect(tableRow(sky).values[C.LIGHT_VALUE_INTENSITY]).toBe(0.6);
	});

	test("lights in lumens take three.js's candela for the same power, at create and in setIntensity", () => {
		const { scene, tableRow } = fakeCore();
		const intensity = (light: Light) => tableRow(light).values[C.LIGHT_VALUE_INTENSITY];
		const bulb = scene.createPointLight({ range: 5, intensity: 800, intensityUnit: 'lumen' });
		const threeBulb = new ThreePoint();
		threeBulb.power = 800;
		expect(intensity(bulb)).toBeCloseTo(threeBulb.intensity, 12);
		bulb.setIntensity(1600);
		threeBulb.power = 1600;
		expect(intensity(bulb)).toBeCloseTo(threeBulb.intensity, 12);
		// A spot light's lumens do not depend on its cone, as in three.js and Filament's SPOT.
		for (const angle of [0.2, 1]) {
			const spot = scene.createSpotLight({
				range: 5,
				angle,
				intensity: 800,
				intensityUnit: 'lumen',
			});
			const threeSpot = new ThreeSpot(0xffffff, 1, 5, angle);
			threeSpot.power = 800;
			expect(intensity(spot)).toBeCloseTo(threeSpot.intensity, 12);
			expect(intensity(spot)).toBeCloseTo(800 / Math.PI, 12);
		}
		// Without an intensity, a light in lumens gives 1 lumen.
		const dim = scene.createPointLight({ range: 5, intensityUnit: 'lumen' });
		expect(intensity(dim)).toBeCloseTo(1 / (4 * Math.PI), 12);
		// Without a unit, the intensity is three.js's candela.
		const plain = scene.createPointLight({ range: 5, intensity: 800 });
		expect(intensity(plain)).toBe(800);
		plain.setIntensity(30);
		expect(intensity(plain)).toBe(30);
	});

	test("lights in lux keep the intensity, as three.js's units are lux already", () => {
		const { scene, tableRow } = fakeCore();
		const intensity = (light: Light) => tableRow(light).values[C.LIGHT_VALUE_INTENSITY];
		const sun = scene.createDirectionalLight({ intensity: 100_000, intensityUnit: 'lux' });
		expect(intensity(sun)).toBe(new ThreeDirectional(0xffffff, 100_000).intensity);
		sun.setIntensity(50_000);
		expect(intensity(sun)).toBe(50_000);
		const sky = scene.createHemisphereLight({ intensity: 2_000, intensityUnit: 'lux' });
		expect(intensity(sky)).toBe(2_000);
		const fill = scene.createAmbientLight({ intensity: 300, intensityUnit: 'lux' });
		expect(intensity(fill)).toBe(300);
		// Lux without an intensity leaves the core's default.
		expect(intensity(scene.createAmbientLight({ intensityUnit: 'lux' }))).toBeUndefined();
	});

	test('a unit that the kind of light does not take throws E1213', () => {
		const { scene } = fakeCore();
		const units = [
			() => scene.createPointLight({ range: 5, intensityUnit: 'lux' as 'lumen' }),
			() => scene.createSpotLight({ range: 5, intensityUnit: 'candela' as 'lumen' }),
			() => scene.createDirectionalLight({ intensityUnit: 'lumen' as 'lux' }),
			() => scene.createAmbientLight({ intensityUnit: 'lumen' as 'lux' }),
			() => scene.createHemisphereLight({ intensityUnit: 'lumen' as 'lux' }),
		];
		for (const create of units) {
			const error = thrown(create);
			expect(error.code).toBe('E1213');
			expect(error.message).toContain('intensity unit');
		}
	});

	test("a directional light's shadow options land in the light table, and setShadow changes only those it names", () => {
		const { scene, tableRow } = fakeCore();
		const sun = scene.createDirectionalLight({
			castShadows: true,
			shadow: { cascades: 2, mapSize: 1024, bias: 1.5, normalBias: 0.5, distance: 80 },
		});
		const values = tableRow(sun).values;
		expect(values[C.LIGHT_VALUE_SHADOW_CASCADES]).toBe(2);
		expect(values[C.LIGHT_VALUE_SHADOW_MAP_SIZE]).toBe(1024);
		expect(values[C.LIGHT_VALUE_SHADOW_BIAS]).toBe(1.5);
		expect(values[C.LIGHT_VALUE_SHADOW_NORMAL_BIAS]).toBe(0.5);
		expect(values[C.LIGHT_VALUE_SHADOW_DISTANCE]).toBe(80);
		sun.setShadow({ cascades: 4 });
		expect(tableRow(sun).values[C.LIGHT_VALUE_SHADOW_CASCADES]).toBe(4);
		expect(tableRow(sun).values[C.LIGHT_VALUE_SHADOW_MAP_SIZE]).toBe(1024);
		// 'auto' writes the core's auto value, 0, and a number writes itself.
		sun.setShadow({ distance: 'auto' });
		expect(tableRow(sun).values[C.LIGHT_VALUE_SHADOW_DISTANCE]).toBe(0);
		sun.setShadow({ distance: 120 });
		expect(tableRow(sun).values[C.LIGHT_VALUE_SHADOW_DISTANCE]).toBe(120);
		// Settings left out keep the core's defaults.
		const plain = scene.createDirectionalLight({ shadow: {} });
		expect(tableRow(plain).values).toEqual([]);
	});

	test('a light draws all of its shadow unless the option gives another, and the option is from 0 to 1', () => {
		const { scene, tableRow } = fakeCore();
		// Leaving it out writes nothing, so the core's default, all of it, stands.
		const plain = scene.createDirectionalLight({ castShadows: true, shadow: {} });
		expect(tableRow(plain).values[C.LIGHT_VALUE_SHADOW_INTENSITY]).toBeUndefined();
		expect(thrown(() => plain.setShadow({ intensity: 1.5 })).code).toBe('E1108');
	});

	test("a directional light's hero object reaches the core, through its options and its setter", () => {
		const { scene, tableRow } = fakeCore();
		const hero = scene.createGroup();
		const sun = scene.createDirectionalLight({
			castShadows: true,
			shadow: { hero },
		});
		expect(tableRow(sun).hero).toBe(hero.handle >>> 0);
		// Leaving the option out keeps the hero that the light names.
		sun.setShadow({ cascades: 2 });
		expect(tableRow(sun).hero).toBe(hero.handle >>> 0);
		// null takes it away; setHeroShadow gives it back.
		sun.setShadow({ hero: null });
		expect(tableRow(sun).hero).toBe(0);
		sun.setHeroShadow(hero);
		expect(tableRow(sun).hero).toBe(hero.handle >>> 0);
		sun.setHeroShadow(null);
		expect(tableRow(sun).hero).toBe(0);
	});

	test("a hero's tile size comes from the option, the setter or the preset's default", () => {
		const { scene, tableRow } = fakeCore();
		const hero = scene.createGroup();
		const sun = scene.createDirectionalLight({
			castShadows: true,
			shadow: { hero, heroTileSize: 4096 },
		});
		expect(tableRow(sun).values[C.LIGHT_VALUE_HERO_SIZE]).toBe(4096);
		// setShadow gives the size alone, or alongside a new hero.
		sun.setShadow({ heroTileSize: 2048 });
		expect(tableRow(sun).values[C.LIGHT_VALUE_HERO_SIZE]).toBe(2048);
		sun.setHeroShadow(hero, 1024);
		expect(tableRow(sun).values[C.LIGHT_VALUE_HERO_SIZE]).toBe(1024);
		// A light that names neither keeps the core's default, which the preset sets.
		const plain = scene.createDirectionalLight({ castShadows: true });
		expect(tableRow(plain).values[C.LIGHT_VALUE_HERO_SIZE]).toBeUndefined();
	});

	test('a hero that is not an object throws, and a destroyed one too', () => {
		const { scene } = fakeCore();
		const hero = scene.createGroup();
		const sun = scene.createDirectionalLight({ castShadows: true });
		const error = thrown(() => sun.setHeroShadow({} as never));
		expect(error.code).toBe('E1213');
		expect(error.message).toContain('not an object');
		sun.setHeroShadow(hero);
		hero.destroy();
		const destroyed = thrown(() => sun.setHeroShadow(hero));
		expect(destroyed.message).toContain('destroyed');
	});

	test("a spot light's shadow biases land in the light table, and setShadow changes only those it names", () => {
		const { scene, tableRow } = fakeCore();
		const spot = scene.createSpotLight({
			range: 8,
			castShadows: true,
			shadow: { bias: 2, normalBias: 0.25 },
		});
		expect(tableRow(spot).values[C.LIGHT_VALUE_SHADOW_BIAS]).toBe(2);
		expect(tableRow(spot).values[C.LIGHT_VALUE_SHADOW_NORMAL_BIAS]).toBe(0.25);
		spot.setShadow({ normalBias: 3 });
		expect(tableRow(spot).values[C.LIGHT_VALUE_SHADOW_BIAS]).toBe(2);
		expect(tableRow(spot).values[C.LIGHT_VALUE_SHADOW_NORMAL_BIAS]).toBe(3);
	});

	test("a point light's shadow biases land in the light table", () => {
		const { scene, tableRow } = fakeCore();
		const lamp = scene.createPointLight({ range: 5, castShadows: true, shadow: { bias: 1.25 } });
		expect(tableRow(lamp).values[C.LIGHT_VALUE_SHADOW_BIAS]).toBe(1.25);
		lamp.setShadow({ normalBias: 2 });
		expect(tableRow(lamp).values[C.LIGHT_VALUE_SHADOW_NORMAL_BIAS]).toBe(2);
		expect(thrown(() => lamp.setShadow({ normalBias: -1 })).code).toBe('E1108');
	});

	test('castShadows travels with the create command', () => {
		const { scene, commands } = fakeCore();
		const lights = [
			scene.createDirectionalLight({ castShadows: true }),
			scene.createPointLight({ range: 2, castShadows: true }),
			scene.createSpotLight({ range: 2, castShadows: true }),
		];
		const creates = commands().filter(([op]) => ((op as number) & 0xff) === C.COMMAND_CREATE);
		expect(creates.map(([op, handle]) => [(op as number) >>> 8, handle])).toEqual(
			lights.map((light) => [C.FLAG_VISIBLE | C.FLAG_CAST_SHADOWS, light.handle]),
		);
	});
});

describe('directions', () => {
	test('directional and spot lights point straight down by default', () => {
		const { scene, pointing } = fakeCore();
		expectClose(pointing(scene.createDirectionalLight()), [0, -1, 0]);
		expectClose(pointing(scene.createSpotLight({ range: 1 })), [0, -1, 0]);
	});

	test('a direction turns the light as three.js aims its light from position to target', () => {
		const { scene, pointing } = fakeCore();
		const theirs = new ThreeDirectional();
		theirs.position.set(1, 2, 1);
		theirs.target.position.set(0, 0, 0);
		const aim = theirs.target.position.clone().sub(theirs.position).normalize().toArray();
		const sun = scene.createDirectionalLight({ direction: [-1, -2, -1] });
		expectClose(pointing(sun), aim);
		sun.setDirection(0, 0, 5);
		expectClose(pointing(sun), [0, 0, 1]);
		const spot = scene.createSpotLight({ range: 3, direction: [3, 0, 4] });
		expectClose(pointing(spot), [0.6, 0, 0.8]);
		spot.setDirection(0, -1, 0);
		expectClose(pointing(spot), [0, -1, 0]);
	});

	test('a spot light turns to its target, and lookAt turns any light', () => {
		const { scene, pointing } = fakeCore();
		const spot = scene.createSpotLight({
			range: 10,
			position: [0, 4, 0],
			target: [3, 0, 0],
			direction: [0, 0, 1],
		});
		expectClose(pointing(spot), [0.6, -0.8, 0]);
		const sun = scene.createDirectionalLight({ position: [0, 5, 0] });
		sun.lookAt(0, 5, -2);
		expectClose(pointing(sun), [0, 0, -1]);
	});

	test('a rotation stays when no direction is given', () => {
		const { scene, rotation } = fakeCore();
		const turn = [0, Math.SQRT1_2, 0, Math.SQRT1_2] as const;
		expectClose(rotation(scene.createDirectionalLight({ rotation: turn })), turn);
		expectClose(rotation(scene.createSpotLight({ range: 1, rotation: turn })), turn);
	});
});

describe('the lighting state', () => {
	test('comes back to the same key when the lighting comes back, and only then', () => {
		const { scene } = fakeCore();
		const start = lightingState(scene);
		const lamp = scene.createPointLight({ range: 5 });
		const lit = lightingState(scene);
		expect(lit).not.toBe(start);
		// Hidden, dimmed to 0 or turned black, the lamp gives no light: the key of a scene without it.
		lamp.setVisible(false);
		expect(lightingState(scene)).toBe(start);
		lamp.setVisible(true);
		expect(lightingState(scene)).toBe(lit);
		lamp.setIntensity(0);
		expect(lightingState(scene)).toBe(start);
		lamp.setIntensity(1);
		expect(lightingState(scene)).toBe(lit);
		// A small change keeps the state, and a change of a step or more makes another.
		lamp.setIntensity(1.1);
		expect(lightingState(scene)).toBe(lit);
		lamp.setIntensity(3);
		const brighter = lightingState(scene);
		expect(brighter).not.toBe(lit);
		lamp.setIntensity(1);
		expect(lightingState(scene)).toBe(lit);
		lamp.setColor([1, 0, 0]);
		const red = lightingState(scene);
		expect(red).not.toBe(lit);
		lamp.setColor([0, 0, 0]);
		expect(lightingState(scene)).toBe(start);
		lamp.setColor([1, 1, 1]);
		expect(lightingState(scene)).toBe(lit);
		// A hidden lamp whose intensity goes to 0 and back still gives no light.
		lamp.setVisible(false);
		lamp.setIntensity(0);
		lamp.setIntensity(1);
		expect(lightingState(scene)).toBe(start);
		lamp.setVisible(true);
		// Another light, even of the same kind and values, is another state, and its going ends it.
		const second = scene.createPointLight({ range: 5 });
		expect(lightingState(scene)).not.toBe(lit);
		expect(lightingState(scene)).not.toBe(start);
		second.destroy();
		expect(lightingState(scene)).toBe(lit);
		lamp.destroy();
		expect(lightingState(scene)).toBe(start);
	});

	test('counts two lights that trade intensities, or move by the same amount, as a new state', () => {
		const { scene } = fakeCore();
		const left = scene.createPointLight({ range: 5 });
		const right = scene.createPointLight({ range: 5 });
		left.setIntensity(1);
		right.setIntensity(8);
		const first = lightingState(scene);
		left.setIntensity(8);
		right.setIntensity(1);
		const traded = lightingState(scene);
		expect(traded).not.toBe(first);
		// One brightens by a step as the other dims by one.
		left.setIntensity(1);
		right.setIntensity(8);
		expect(lightingState(scene)).toBe(first);
		left.setIntensity(2);
		right.setIntensity(4);
		expect(lightingState(scene)).not.toBe(first);
		expect(lightingState(scene)).not.toBe(traded);
		// The order in which the lights came does not count: the same lights and values, the same key.
		left.setIntensity(1);
		right.setIntensity(8);
		expect(lightingState(scene)).toBe(first);
	});
});

describe('light calls', () => {
	test('the setters write the light table, colors in linear RGB', () => {
		const { scene, tableRow } = fakeCore();
		const spot = scene.createSpotLight({ range: 1 });
		spot.setIntensity(8);
		spot.setRange(20);
		spot.setDecay(0);
		spot.setAngle(Math.PI / 2);
		spot.setPenumbra(1);
		spot.setColor('#ff8000');
		expect(tableRow(spot).values).toEqual([8, 20, 0, Math.PI / 2, 1]);
		expectClose(tableRow(spot).colors[C.LIGHT_COLOR_MAIN] as number[], [1, 0.2158605, 0]);
		// Three numbers are linear already.
		spot.setColor([1, 0.5, 0]);
		expectClose(tableRow(spot).colors[C.LIGHT_COLOR_MAIN] as number[], [1, 0.5, 0]);

		const lamp = scene.createPointLight({ range: 1 });
		lamp.setRange(6);
		lamp.setDecay(1);
		expect(tableRow(lamp).values).toEqual([undefined, 6, 1]);

		const sky = scene.createHemisphereLight();
		sky.setColor('#ffffff');
		sky.setGroundColor('#000000');
		expect(tableRow(sky).colors).toEqual([
			[1, 1, 1],
			[0, 0, 0],
		]);
	});

	test('setCastShadows queues the flag on the lights that cast shadows', () => {
		const { scene, commands } = fakeCore();
		const lights = [
			scene.createDirectionalLight(),
			scene.createPointLight({ range: 2 }),
			scene.createSpotLight({ range: 2 }),
		];
		const before = commands().length;
		for (const light of lights) light.setCastShadows(true);
		lights[0]?.setCastShadows(false);
		expect(commands().slice(before)).toEqual([
			...lights.map((l) => [
				C.COMMAND_SET_FLAGS,
				l.handle,
				C.FLAG_CAST_SHADOWS,
				C.FLAG_CAST_SHADOWS,
			]),
			[C.COMMAND_SET_FLAGS, lights[0]?.handle as number, C.FLAG_CAST_SHADOWS, 0],
		]);
	});

	test('lights are objects: they move, parent, hide, join layers and have names', () => {
		const { scene, commands } = fakeCore();
		const rig = scene.createGroup();
		const lamp = scene.createPointLight({ name: 'Lamp', range: 3, parent: rig, dynamic: true });
		expect(scene.find('Lamp')).toBe(lamp);
		const before = commands().length;
		lamp.setParent(null);
		lamp.setVisible(false);
		lamp.setLayers(1 << 4);
		expect(commands().slice(before)).toEqual([
			[C.COMMAND_SET_PARENT, lamp.handle, 0, 0],
			[C.COMMAND_SET_VISIBLE, lamp.handle, 0, 0],
			[C.COMMAND_SET_LAYERS, lamp.handle, 1 << 4, 0],
		]);
		const create = commands().find(([, handle]) => handle === lamp.handle) as number[];
		expect(create).toEqual([
			C.COMMAND_CREATE | ((C.FLAG_VISIBLE | C.FLAG_DYNAMIC) << 8),
			lamp.handle,
			rig.handle,
			C.CORE_NO_MESH,
		]);
		const at = [0, 0, 0];
		lamp.setPosition(1, 2, 3);
		lamp.getPosition(at);
		expect(at).toEqual([1, 2, 3]);
	});

	test('destroy removes the object and frees the light row', () => {
		const { scene, commands, tableRow } = fakeCore();
		const lamp = scene.createPointLight({ name: 'Lamp', range: 3 });
		const row = tableRow(lamp);
		const { handle } = lamp;
		lamp.destroy();
		expect(row.live).toBe(false);
		// The light no longer names its old row, which the next light created takes.
		expect(lamp.id).toBe(0);
		expect(commands().at(-1)).toEqual([C.COMMAND_DESTROY, handle, 0, 0]);
		// Its handle now holds the generation that no live object has, so a later call on it can
		// never reach the object that takes its slot.
		expect(lamp.handle).toBe(handle | (C.HANDLE_DEAD_GENERATION << C.HANDLE_SLOT_BITS));
		expect(lamp.handle & ((1 << C.HANDLE_SLOT_BITS) - 1)).toBe(
			handle & ((1 << C.HANDLE_SLOT_BITS) - 1),
		);
		expect(scene.find('Lamp')).toBeUndefined();
	});
});

describe('light maps', () => {
	/** A picture of 2 x 2 white pixels. */
	const picture = () => ({ width: 2, height: 2, data: new Uint8Array(16).fill(255) });

	test('a spot light takes a map, which the core writes into a light tables layer', async () => {
		const { scene, tableRow, images, sizes } = fakeCore();
		const spot = scene.createSpotLight({ range: 6, map: picture() });
		await scene.imagesSettled();
		expect(images).toEqual([spot.id]);
		// A small picture keeps the fewest texels that an image takes.
		expect(sizes).toEqual([128]);
		expect(tableRow(spot).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);
		// A new map goes into the light's own place.
		spot.setMap(picture());
		await scene.imagesSettled();
		expect(images).toEqual([spot.id, spot.id]);
		expect(tableRow(spot).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);
		// Null goes back to one color and frees the place.
		spot.setMap(null);
		expect(tableRow(spot).values[C.LIGHT_VALUE_IMAGE]).toBe(0);
	});

	test('a detailed map keeps its detail up to the most texels an image takes', async () => {
		const { scene, sizes } = fakeCore();
		const width = 300;
		const detail = () => ({ width, height: width, data: new Uint8Array(width * width * 4) });
		scene.createSpotLight({ range: 6, map: detail() });
		await scene.imagesSettled();
		// 300 pixels a side rounds up to the largest image size.
		expect(sizes).toEqual([512]);
	});

	test('a map whose pixels a light cannot take throws E1108', () => {
		const { scene } = fakeCore();
		const bad = [
			{ width: 0, height: 2, data: new Uint8Array(16) },
			{ width: 2, height: 1.5, data: new Uint8Array(16) },
			{ width: 2, height: 2, data: new Uint8Array(8) },
		];
		for (const map of bad) {
			expect(thrown(() => scene.createSpotLight({ range: 4, map })).code).toBe('E1108');
		}
	});
});

describe('copies of lights with pictures', () => {
	/** A picture of 2 x 2 white pixels. */
	const picture = () => ({ width: 2, height: 2, data: new Uint8Array(16).fill(255) });
	/** A still texture of 4 x 4 texels with `handle` as the engine core's handle. */
	const texture = (handle: number) =>
		new Texture(handle, 4, 4, 1, 'rgba8unorm', 'srgb', 0, {
			droppedLevelsOf: () => 0,
			destroy: () => undefined,
		} as unknown as Textures);

	test("a copy shows its light's picture from the same place", async () => {
		const { scene, images, shares } = fakeCore();
		const spot = scene.createSpotLight({ range: 6, map: picture() });
		const panel = scene.createRectAreaLight({ range: 4, image: picture() });
		await scene.imagesSettled();
		const spotCopy = scene.clone(spot);
		const panelCopy = scene.clone(panel);
		await scene.imagesSettled();
		expect(shares).toEqual([
			[spot.id, spotCopy.id],
			[panel.id, panelCopy.id],
		]);
		// The sketch thread writes no picture again.
		expect(images).toEqual([spot.id, panel.id]);
		expect(scene.takeImageFailure()).toBeUndefined();
	});

	test('copies made before the picture is written share its place too', async () => {
		const { scene, images, shares, tableRow } = fakeCore();
		// More copies than there are places, in the same task as their light.
		const spot = scene.createSpotLight({ range: 6, map: picture() });
		const copies = Array.from({ length: 40 }, () => scene.clone(spot));
		await scene.imagesSettled();
		expect(images).toEqual([spot.id]);
		expect(shares).toEqual(copies.map((copy) => [spot.id, copy.id]));
		for (const copy of copies) expect(tableRow(copy).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);
	});

	test('a copy writes the picture itself when its light goes first', async () => {
		const { scene, images, shares } = fakeCore();
		const spot = scene.createSpotLight({ range: 6, map: picture() });
		const [first, second] = [scene.clone(spot), scene.clone(spot)];
		spot.destroy();
		await scene.imagesSettled();
		expect(images).toEqual([first.id]);
		expect(shares).toEqual([[first.id, second.id]]);
	});

	test('a copy waits for the picture that its light waits for, and holds no other', async () => {
		const { scene, images, shares } = fakeCore();
		const spot = scene.createSpotLight({ range: 6, map: picture() });
		await scene.imagesSettled();
		spot.setMap(picture());
		const copy = scene.clone(spot);
		// A share of the old picture would leave its place taken while the new one needs another.
		expect(shares).toEqual([]);
		await scene.imagesSettled();
		expect(images).toEqual([spot.id, spot.id]);
		expect(shares).toEqual([[spot.id, copy.id]]);
	});

	test('a picture set twice is written twice, since the sketch may have changed its pixels', async () => {
		const { scene, images, shares } = fakeCore();
		const map = picture();
		const spot = scene.createSpotLight({ range: 6, map });
		await scene.imagesSettled();
		spot.setMap(map);
		const other = scene.createSpotLight({ range: 6, map });
		await scene.imagesSettled();
		expect(images).toEqual([spot.id, spot.id, other.id]);
		expect(shares).toEqual([]);
	});

	test('a copy of a map from a texture shares it, also once the texture is destroyed', async () => {
		const { scene, textureMaps, tableRow } = fakeCore();
		const map = texture(9);
		const spot = scene.createSpotLight({ range: 6, map });
		const early = scene.clone(spot);
		await scene.imagesSettled();
		expect(textureMaps).toEqual([[spot.id, 9, 128]]);
		map.destroy();
		const late = scene.clone(spot);
		await scene.imagesSettled();
		expect(textureMaps).toHaveLength(1);
		for (const copy of [early, late])
			expect(tableRow(copy).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);
		expect(scene.takeImageFailure()).toBeUndefined();
	});

	test('a texture destroyed before its light copied it is reported as E1112', async () => {
		const { scene, textureMaps } = fakeCore();
		const map = texture(9);
		scene.createSpotLight({ name: 'Lamp', range: 6, map });
		map.destroy();
		await scene.imagesSettled();
		expect(textureMaps).toHaveLength(0);
		const error = scene.takeImageFailure() as EngineError;
		expect(error.code).toBe('E1112');
		expect(error.message).toContain('"Lamp"');
	});
});

describe("lamps' patterns on point lights", () => {
	/** A pattern of 2 x 2 pixels. */
	const pattern = (): LightPattern => ({
		width: 2,
		height: 2,
		data: new Float32Array(16).fill(0.5),
		everyDirection: true,
	});

	test('lights with one pattern share one place, whichever of them stays', async () => {
		const { scene, images, shares, tableRow } = fakeCore();
		const map = pattern();
		const lamps = [1, 2, 3].map(() => scene.createPointLight({ range: 6, map }));
		await scene.imagesSettled();
		const [first, second, third] = lamps as [PointLight, PointLight, PointLight];
		expect(images).toEqual([first.id]);
		expect(shares).toEqual([
			[first.id, second.id],
			[first.id, third.id],
		]);
		expect(tableRow(third).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);
		// A light that goes, or takes another pattern, leaves the others to share from.
		first.destroy();
		second.setMap(pattern());
		await scene.imagesSettled();
		expect(images).toHaveLength(2);
		const late = scene.createPointLight({ range: 6, map });
		await scene.imagesSettled();
		expect(images).toHaveLength(2);
		expect(shares.at(-1)).toEqual([third.id, late.id]);
		// Once no light shows the pattern, a new light writes it again.
		third.setMap(null);
		late.destroy();
		const again = scene.createPointLight({ range: 6, map });
		await scene.imagesSettled();
		expect(images.at(-1)).toBe(again.id);
	});

	test('a copy counts among the lights that show the pattern', async () => {
		const { scene, images, shares } = fakeCore();
		const map = pattern();
		const lamp = scene.createPointLight({ range: 6, map });
		await scene.imagesSettled();
		const copy = scene.clone(lamp);
		lamp.destroy();
		const next = scene.createPointLight({ range: 6, map });
		await scene.imagesSettled();
		expect(images).toHaveLength(1);
		expect(shares.at(-1)).toEqual([copy.id, next.id]);
	});

	test('a light takes no picture of the other kind', () => {
		const { scene } = fakeCore();
		const flat = { width: 2, height: 2, data: new Uint8Array(16) };
		const calls = [
			() => scene.createPointLight({ range: 4, map: flat as unknown as LightPattern }),
			() => scene.createSpotLight({ range: 4, map: pattern() }),
			() => scene.createRectAreaLight({ range: 4, image: pattern() }),
		];
		for (const call of calls) expect(thrown(call).code).toBe('E1108');
	});

	test('40 lights with one pattern take one place, and the last light frees it', async () => {
		const { scene, images, shares, tableRow } = fakeCore(63);
		const map = pattern();
		const lamps = Array.from({ length: 40 }, () => scene.createPointLight({ range: 6, map }));
		await scene.imagesSettled();
		expect(images).toHaveLength(1);
		expect(shares).toHaveLength(39);
		for (const lamp of lamps) expect(tableRow(lamp).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);
		expect(scene.takeImageFailure()).toBeUndefined();
		for (const lamp of lamps) lamp.destroy();
		// No light shows the pattern now, so a new light writes it again.
		const again = scene.createPointLight({ range: 6, map });
		await scene.imagesSettled();
		expect(images).toHaveLength(2);
		expect(images[1]).toBe(again.id);
	});

	test('32 lights with different pictures fill the places, and a 33rd fails with E1501', async () => {
		const { scene, images, tableRow } = fakeCore(63);
		// One picture held by two lights takes one place, beside 31 more pictures of their own.
		const shared = pattern();
		const first = scene.createPointLight({ range: 6, map: shared });
		const mate = scene.createPointLight({ range: 6, map: shared });
		Array.from({ length: 31 }, () => scene.createPointLight({ range: 6, map: pattern() }));
		await scene.imagesSettled();
		expect(images).toHaveLength(32);
		expect(scene.takeImageFailure()).toBeUndefined();

		// A 33rd picture fails with E1501, and its light shows no picture.
		const extra = scene.createPointLight({ name: 'Extra', range: 6, map: pattern() });
		await scene.imagesSettled();
		const error = scene.takeImageFailure() as EngineError;
		expect(error.code).toBe('E1501');
		expect(error.message).toStartWith(
			'E1501: setMap() failed: all 32 places for light pictures are taken, and spot light maps, rectangle light pictures and lamp patterns share them.',
		);
		expect(tableRow(extra).values[C.LIGHT_VALUE_IMAGE]).toBeUndefined();
		expect(scene.takeImageFailure()).toBeUndefined();

		// A light that shares its place and asks for another picture fails the same way, and keeps the
		// picture it had.
		mate.setMap(pattern());
		await scene.imagesSettled();
		const moved = scene.takeImageFailure() as EngineError;
		expect(moved.code).toBe('E1501');
		expect(tableRow(mate).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);

		// When every light of a shared picture goes, its place is free for another picture.
		first.destroy();
		mate.destroy();
		extra.setMap(pattern());
		await scene.imagesSettled();
		expect(scene.takeImageFailure()).toBeUndefined();
		expect(tableRow(extra).values[C.LIGHT_VALUE_IMAGE]).toBe(IMAGE_LAYER);
		expect(images).toHaveLength(33);
	});

	test('a light that takes pixels refuses a texture', () => {
		const { scene } = fakeCore();
		const texture = new Texture(9, 4, 4, 1, 'rgba8unorm', 'srgb', 0, {
			droppedLevelsOf: () => 0,
			destroy: () => undefined,
		} as unknown as Textures);
		const calls = [
			() => scene.createPointLight({ range: 4, map: texture as unknown as LightPattern }),
			() =>
				scene.createRectAreaLight({
					range: 4,
					image: texture as unknown as LightImagePixels,
				}),
		];
		for (const call of calls) {
			const error = thrown(call);
			expect(error.code).toBe('E1108');
			expect(error.message).toContain('takes a picture of pixels');
		}
	});
});

describe('development checks', () => {
	test('every light call on a destroyed light throws E1101', () => {
		const { scene } = fakeCore();
		const spot = scene.createSpotLight({ name: 'Spot', range: 2 });
		const sky = scene.createHemisphereLight({ name: 'Sky' });
		spot.destroy();
		sky.destroy();
		const calls: Record<string, () => void> = {
			setColor: () => spot.setColor('#fff'),
			setIntensity: () => spot.setIntensity(2),
			setRange: () => spot.setRange(2),
			setDecay: () => spot.setDecay(2),
			setAngle: () => spot.setAngle(0.5),
			setPenumbra: () => spot.setPenumbra(0.5),
			setDirection: () => spot.setDirection(0, -1, 0),
			setCastShadows: () => spot.setCastShadows(true),
			destroy: () => spot.destroy(),
		};
		for (const [name, call] of Object.entries(calls))
			expect(thrown(call).message).toStartWith(
				`E1101: ${name}() was called on "Spot" (slot ${spot.slot}), which was destroyed in frame ${FRAME}.`,
			);
		expect(thrown(() => sky.setGroundColor('#000')).code).toBe('E1101');
	});

	test('numbers outside their ranges throw E1108, and numbers that are not finite E1203', () => {
		const { scene } = fakeCore();
		const spot = scene.createSpotLight({ name: 'Spot', range: 2 });
		const on = `on "Spot" (slot ${spot.slot})`;
		expect(thrown(() => spot.setRange(0)).message).toStartWith(
			`E1108: setRange() got the range 0 ${on}, which must be above 0.`,
		);
		expect(thrown(() => spot.setRange(-3)).code).toBe('E1108');
		expect(thrown(() => spot.setRange(Number.POSITIVE_INFINITY)).code).toBe('E1203');
		expect(thrown(() => spot.setDecay(-0.5)).message).toStartWith(
			`E1108: setDecay() got the decay -0.5 ${on}, which must be at least 0.`,
		);
		expect(thrown(() => spot.setAngle(0)).message).toStartWith(
			`E1108: setAngle() got the angle 0 ${on}, which must be above 0 and at most π/2.`,
		);
		expect(thrown(() => spot.setAngle(1.6)).code).toBe('E1108');
		expect(thrown(() => spot.setPenumbra(1.5)).message).toStartWith(
			`E1108: setPenumbra() got the penumbra 1.5 ${on}, which must be from 0 to 1.`,
		);
		expect(thrown(() => spot.setIntensity(Number.NaN)).message).toStartWith(
			`E1203: setIntensity() got NaN for intensity ${on}.`,
		);
		expect(thrown(() => spot.setDirection(0, 0, 0)).message).toStartWith(
			`E1108: setDirection() got the direction (0, 0, 0) ${on}, which points nowhere.`,
		);
		expect(thrown(() => spot.setDirection(0, Number.NaN, 0)).code).toBe('E1203');
		expect(thrown(() => spot.setColor('reddish')).code).toBe('E1204');
		// A negative intensity takes light away, as in three.js.
		spot.setIntensity(-1);
	});

	test('shadow settings outside their ranges throw E1108', () => {
		const { scene } = fakeCore();
		const sun = scene.createDirectionalLight({ name: 'Sun' });
		const on = `on "Sun" (slot ${sun.slot})`;
		expect(thrown(() => sun.setShadow({ cascades: 5 })).message).toStartWith(
			`E1108: setShadow() got the shadow cascades 5 ${on}, which must be a whole number from 1 to 4.`,
		);
		expect(thrown(() => sun.setShadow({ cascades: 2.5 })).code).toBe('E1108');
		expect(thrown(() => sun.setShadow({ mapSize: 1000 })).message).toStartWith(
			`E1108: setShadow() got the shadow map size 1000 ${on}, which must be 256, 512, 1,024, 2,048 or 4,096.`,
		);
		expect(thrown(() => sun.setShadow({ mapSize: 8192 })).code).toBe('E1108');
		expect(thrown(() => sun.setShadow({ heroTileSize: 1000 as 1024 })).message).toStartWith(
			`E1108: setShadow() got the hero shadow tile size 1000 ${on}, which must be 1,024, 2,048 or 4,096.`,
		);
		expect(thrown(() => sun.setShadow({ heroTileSize: 8192 as 4096 })).code).toBe('E1108');
		expect(thrown(() => sun.setShadow({ bias: -1 })).code).toBe('E1108');
		expect(thrown(() => sun.setShadow({ normalBias: -0.1 })).code).toBe('E1108');
		expect(thrown(() => sun.setShadow({ distance: 0 })).code).toBe('E1108');
		expect(thrown(() => sun.setShadow({ distance: Number.NaN })).code).toBe('E1203');
		expect(
			thrown(() => scene.createDirectionalLight({ shadow: { cascades: 0 } })).message,
		).toStartWith('E1108: createDirectionalLight() got the shadow cascades 0');
		sun.setShadow({ cascades: 1, mapSize: 256, bias: 0, normalBias: 0, distance: 0.5 });
		const spot = scene.createSpotLight({ range: 4, name: 'Lamp' });
		expect(thrown(() => spot.setShadow({ bias: -1 })).message).toStartWith(
			`E1108: setShadow() got the shadow bias -1 on "Lamp" (slot ${spot.slot}), which must be at least 0.`,
		);
		expect(thrown(() => scene.createSpotLight({ range: 4, shadow: { normalBias: -2 } })).code).toBe(
			'E1108',
		);
		spot.setShadow({ bias: 0, normalBias: 0 });
	});

	test('the create calls check their options and name themselves', () => {
		const { scene } = fakeCore();
		const noRange = {} as { range: number };
		expect(thrown(() => scene.createPointLight(noRange)).message).toMatch(
			/^E1108: createPointLight\(\) got the range undefined on an object \(slot \d+\), which must be above 0\./,
		);
		expect(thrown(() => scene.createSpotLight({ range: 1, angle: 2 })).message).toStartWith(
			'E1108: createSpotLight() got the angle 2',
		);
		expect(thrown(() => scene.createSpotLight({ range: 1, penumbra: -1 })).code).toBe('E1108');
		expect(
			thrown(() => scene.createDirectionalLight({ direction: [0, 0, 0] })).message,
		).toStartWith('E1108: createDirectionalLight() got the direction (0, 0, 0)');
		expect(thrown(() => scene.createAmbientLight({ intensity: Number.NaN })).code).toBe('E1203');
		expect(thrown(() => scene.createHemisphereLight({ groundColor: 'dirt' })).code).toBe('E1204');
		// A light's color stops at 1, because its intensity makes it brighter.
		const bright = [0, 1.6, 0] as const;
		for (const call of [
			() => scene.createPointLight({ range: 1, color: bright }),
			() => scene.createDirectionalLight({ color: bright }),
			() => scene.createHemisphereLight({ groundColor: bright }),
			() => scene.createAmbientLight().setColor(bright),
		])
			expect(thrown(call).message).toContain('Its linear components run from 0 to 1.');
		expect(thrown(() => scene.createPointLight({ range: 1, layers: 0.5 })).code).toBe('E1207');
	});
});

describe('the soft edges of the sun', () => {
	/** A scene that counts how often it asks for the code of soft edges. */
	const counted = () => {
		const { scene } = fakeCore();
		const asked = { times: 0 };
		scene.needSoftSun = () => asked.times++;
		return { scene, asked };
	};

	test('ask for their code only when the light casts shadows and has a size', () => {
		const { scene, asked } = counted();
		scene.createDirectionalLight({ shadow: { angularSize: 0.02 } });
		scene.createDirectionalLight({ castShadows: true, shadow: { angularSize: 0 } });
		scene.createDirectionalLight({ castShadows: true });
		expect(asked.times).toBe(0);
		scene.createDirectionalLight({ castShadows: true, shadow: { angularSize: 0.02 } });
		expect(asked.times).toBe(1);
	});

	test('ask when a light that has a size starts to cast, and so does its copy', () => {
		const { scene, asked } = counted();
		const sun = scene.createDirectionalLight({ shadow: { angularSize: 0.02 } });
		const copy = scene.clone(sun);
		expect(asked.times).toBe(0);
		sun.setCastShadows(true);
		expect(asked.times).toBe(1);
		copy.setCastShadows(true);
		expect(asked.times).toBe(2);
		sun.setShadow({ angularSize: 0 });
		expect(asked.times).toBe(2);
	});

	test('take a size from 0 to the largest one', () => {
		const { scene } = counted();
		const sun = scene.createDirectionalLight({ castShadows: true });
		for (const angularSize of [Number.NaN, -1, 0.3])
			expect(() => sun.setShadow({ angularSize })).toThrow(/E1203|E1108/);
		sun.setShadow({ angularSize: 0.2 });
	});

	test('ask for soft edges from a point or spot light that casts shadows with a size', () => {
		const { scene, asked } = counted();
		scene.createPointLight({ range: 5, shadow: { angularSize: 0.05 } });
		scene.createSpotLight({ range: 5, castShadows: true, shadow: { angularSize: 0 } });
		expect(asked.times).toBe(0);
		const lamp = scene.createPointLight({
			range: 5,
			castShadows: true,
			shadow: { angularSize: 0.05 },
		});
		const spot = scene.createSpotLight({
			range: 5,
			castShadows: true,
			shadow: { angularSize: 0.07 },
		});
		expect(asked.times).toBe(2);
		const copy = scene.clone(lamp);
		copy.setCastShadows(true);
		expect(asked.times).toBe(3);
		lamp.setShadow({ angularSize: 0 });
		expect(asked.times).toBe(3);
		lamp.setShadow({ angularSize: 0.04 });
		expect(asked.times).toBe(4);
		spot.setCastShadows(false);
		spot.setCastShadows(true);
		expect(asked.times).toBe(5);
		for (const angularSize of [Number.NaN, -1, 0.3])
			expect(() => lamp.setShadow({ angularSize })).toThrow(/E1203|E1108/);
	});
});
