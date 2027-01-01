// Skyway's look through the shared stage: the rain's haze takes the sky's own color by direction,
// the air's scattering on far objects is the scene's own factor, the haze follows the hour, and the
// boxes of local mist ride on every fog the stage writes. The wetness follows the storm on every
// material the scene gives it.
import { expect, test } from 'bun:test';
import {
	AERIAL_PERSPECTIVE,
	createSkywayStage,
	FOG_DENSITY,
	FOG_LIT,
	HAZE,
	MIST_VOLUMES,
	skywayMist,
} from './sketch';
import { createSkywayWet, WET_RAIN, WET_TARGETS } from './wet';
import { partsWithout } from './without';

interface Fog {
	color?: readonly number[];
	density: number;
	background?: number;
	volumetric?: { intensity: number; anisotropy: number; distance: number };
	volumes?: readonly { center?: readonly number[]; size: readonly number[] }[];
}

interface Background {
	atmosphere?: { aerialPerspective?: number; cloudCoverage?: number };
}

/** The Skyway stage on a stand-in scene that keeps the last background and fog. */
function staged(without = partsWithout(null)) {
	const last: { background?: Background; fog?: Fog | null } = {};
	const context = {
		scene: {
			setBackground: (background: Background) => {
				last.background = background;
			},
			setEnvironment() {},
			setFog: (fog: Fog | null) => {
				last.fog = fog && { ...fog };
			},
		},
		post: { set() {} },
		assets: { lutFromData: async () => ({}) },
		time: { now: 0 },
		engine: { settleAfter() {} },
	};
	const sun = { setDirection() {}, setColor() {}, setIntensity() {} };
	// The sketch hands the stage the scene's mist volumes, which the address may leave out.
	const stage = createSkywayStage(context as never, sun as never, {} as never, {} as never, {
		volumes: skywayMist(without),
	});
	const frames = (count: number) => {
		for (let k = 0; k < count; k++) stage.update(1 / 60);
	};
	return { stage, last, frames };
}

test('the rain haze takes the sky color, the air scattering and the hour', () => {
	const { stage, last, frames } = staged();
	stage.set('Midday');
	frames(240);
	const midday = last.fog as Fog;
	expect(midday.color, 'the fog takes the sky color').toBeUndefined();
	expect(midday.density).toBeCloseTo(FOG_DENSITY * HAZE.Midday, 6);
	expect(midday.background).toBe(0);
	expect(midday.volumetric).toEqual(FOG_LIT);
	expect(midday.volumes).toEqual(MIST_VOLUMES);
	expect(last.background?.atmosphere?.aerialPerspective).toBe(AERIAL_PERSPECTIVE);
	expect(last.background?.atmosphere?.aerialPerspective).toBe(2);
	expect(last.background?.atmosphere?.cloudCoverage).toBe(0.45);

	stage.set('Dusk');
	frames(240);
	expect((last.fog as Fog).density).toBeCloseTo(FOG_DENSITY * HAZE.Dusk, 6);

	const left = staged(partsWithout('mist'));
	left.stage.set('Midday');
	left.frames(240);
	expect((left.last.fog as Fog).volumes).toEqual([]);
});

test('the stage writes no fog before the first mood when the air starts hidden', () => {
	const { stage, last, frames } = staged();
	stage.show('fog', false);
	stage.setShafts(false);
	stage.set('Midday');
	frames(240);
	expect(last.fog ?? null).toBeNull();
	// The fog and its mist come back when the air is shown.
	stage.show('fog', true);
	frames(240);
	expect((last.fog as Fog).volumes).toEqual(MIST_VOLUMES);
});

test('the fog switch hides the mist with the fog, and brings it back with it', () => {
	const { stage, last, frames } = staged();
	stage.set('Midday');
	frames(240);
	stage.show('fog', false);
	frames(2);
	expect(last.fog ?? null).toBeNull();
	stage.show('fog', true);
	frames(240);
	expect((last.fog as Fog).volumes).toEqual(MIST_VOLUMES);
});

test('the rain wets every material it is given, and the storm wets them again', () => {
	const context = {
		textures: { fromData: () => ({}) },
		quality: { preset: 'high', onChange() {} },
		render: {},
	};
	const wet = createSkywayWet(context as never);
	expect(wet.surface.uniforms.wet0[0]).toBe(0.55);
	// The scene's wet targets: the walls, roof steel, bridge casings and hero paint are custom
	// surface functions that take wetness after their surface function returns; the lamp steel and
	// the hero hoops are standard.
	expect(Object.keys(WET_TARGETS)).toEqual([
		'facades',
		'roofSteel',
		'bridgeCasings',
		'lampSteel',
		'heroPaint',
		'heroHoops',
	]);
	const seen: Record<string, unknown>[] = [];
	const material = {
		set(values: { wetness: Record<string, unknown> }) {
			seen.push(values.wetness);
		},
	};
	for (const options of Object.values(WET_TARGETS)) wet.apply(material as never, options);
	expect(seen).toEqual(
		Object.values(WET_TARGETS).map((options) => ({ amount: WET_RAIN.clear, ...options })),
	);
	wet.setRain(WET_RAIN.storm);
	expect(seen.slice(-Object.keys(WET_TARGETS).length)).toEqual(
		Object.values(WET_TARGETS).map((options) => ({ amount: 1, ...options })),
	);
});

test('the lowest tier starts the wet surfaces dry, and the rain returns', () => {
	const context = {
		textures: { fromData: () => ({}) },
		quality: { preset: 'low', onChange() {} },
		render: {},
	};
	const wet = createSkywayWet(context as never, 0);
	expect(wet.surface.uniforms.wet2[1]).toBe(0);
	const seen: Record<string, unknown>[] = [];
	const material = {
		set(values: { wetness: Record<string, unknown> }) {
			seen.push(values.wetness);
		},
	};
	for (const options of Object.values(WET_TARGETS)) wet.apply(material as never, options);
	expect(seen).toEqual(Object.values(WET_TARGETS).map((options) => ({ amount: 0, ...options })));
	wet.setRain(WET_RAIN.clear);
	expect(seen.slice(-Object.keys(WET_TARGETS).length)).toEqual(
		Object.values(WET_TARGETS).map((options) => ({ amount: WET_RAIN.clear, ...options })),
	);
});
