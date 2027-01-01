// The stage writes the sky, the fog and the environment light every frame, so a part that the HUD
// turns off must stay off in every later frame and mood, and come back when it turns on again.
import { expect, spyOn, test } from 'bun:test';
import {
	createMoods,
	type FixedMood,
	HOURS,
	lampShare,
	type Mood,
	moodMix,
	moodShare,
	nearestMood,
	nightAlbedo,
	type StageOptions,
	type StagePart,
	sunClock,
} from './stage';

const SKY = { name: 'sky' };
const ROOM = { name: 'room' };
const NIGHT_TABLE = { name: 'night sight' };
const BACKDROP = [0.02, 0.025, 0.04] as const;

/** A stage on a scene that keeps the last value of each setter. */
function staged(
	overrides: Partial<StageOptions> = {},
	maps: { sky?: unknown; room?: unknown } = {},
	first: Mood = 'Night',
) {
	const last: {
		background?: unknown;
		backgroundOptions?: { intensity?: number };
		environment?: unknown;
		fog?: {
			color?: readonly number[];
			density: number;
			sunGlow: number;
			height?: number;
			heightFalloff?: number;
			curve?: string;
			volumetric?: { intensity: number; anisotropy: number; distance: number };
			volumes?: readonly { center?: readonly number[]; size: readonly number[] }[];
		} | null;
		dir?: readonly number[];
		exposure?: number;
		lut?: unknown;
		lutIntensity?: number;
		sunColor?: readonly number[];
		sunIntensity?: number;
		/** The work that the scene settles after. */
		settles: Promise<unknown>[];
	} = { settles: [] };
	/** The writes of the background and the environment, in order. */
	const writes: string[] = [];
	const scene = {
		setBackground: (background: unknown, options?: { intensity?: number }) => {
			writes.push(background === BACKDROP ? 'backdrop' : 'sky');
			last.background = background;
			last.backgroundOptions = options;
		},
		setEnvironment: (environment: unknown) => {
			writes.push(environment === null ? 'no light' : 'light');
			last.environment = environment;
		},
		setFog: (fog: typeof last.fog) => {
			last.fog = fog && { ...fog };
		},
	};
	const sun = {
		setDirection(x: number, y: number, z: number) {
			last.dir = [x, y, z];
		},
		setColor(color: readonly number[]) {
			last.sunColor = [...color];
		},
		setIntensity(value: number) {
			last.sunIntensity = value;
		},
	};
	const context = {
		scene,
		post: {
			set(settings: { exposure?: number; lut?: unknown; lutIntensity?: number }) {
				// A setting that a call leaves out keeps its value, as in the engine.
				Object.assign(last, settings);
			},
		},
		assets: { lutFromData: () => Promise.resolve(NIGHT_TABLE) },
		time: { now: 0 },
		engine: { settleAfter: (work: Promise<unknown>) => last.settles.push(work) },
	};
	const { time } = context;
	const stage = createMoods(
		context as never,
		sun as never,
		(maps.sky ?? SKY) as never,
		(maps.room ?? ROOM) as never,
		{
			heading: 0,
			fogDensity: 0.01,
			cloudCoverage: 0.3,
			backdrop: BACKDROP,
			...overrides,
		},
	);
	stage.set(first);
	const frames = (count: number) => {
		for (let k = 0; k < count; k++) stage.update(1 / 60);
	};
	return { stage, last, frames, writes, time };
}

const MOODS: readonly Mood[] = ['Night', 'Auto', 'Midday', 'Studio', 'Dawn'];

test('a part that is off stays off through later frames and every mood', () => {
	for (const part of ['sky', 'fog', 'environment'] as const satisfies readonly StagePart[]) {
		const { stage, last, frames } = staged();
		stage.show(part, false);
		for (const mood of MOODS) {
			stage.set(mood);
			frames(3);
			if (part === 'sky') {
				expect(last.background).toBe(BACKDROP);
				expect(last.environment).toBeNull();
			}
			if (part === 'environment') {
				expect(last.background).not.toBe(BACKDROP);
				expect(last.environment).toBeNull();
			}
			if (part === 'fog') expect(last.fog).toBeNull();
		}
	}
});

test("the sky's clouds drift with the scene's time, or hold at the clock of a measurement", () => {
	for (const [cloudClock, wanted] of [
		[undefined, 40],
		[8, 8],
	] as const) {
		const { last, frames, time } = staged(cloudClock === undefined ? {} : { cloudClock });
		time.now = 40;
		frames(1);
		const { atmosphere } = last.background as { atmosphere: { time: number } };
		expect(atmosphere.time).toBe(wanted);
	}
});

test('a part that turns on again comes back at once, in the mood of the moment', () => {
	const { stage, last, frames } = staged();
	for (const part of ['sky', 'fog', 'environment'] as const) stage.show(part, false);
	frames(2);
	stage.show('sky', true);
	expect(last.background).not.toBe(BACKDROP);
	// The environment is still off, so the sky draws but does not light the scene.
	expect(last.environment).toBeNull();
	stage.show('environment', true);
	expect(last.environment).toBe(SKY);
	stage.show('fog', true);
	expect(last.fog).not.toBeNull();
	stage.set('Studio');
	expect(last.background).toBe(ROOM);
	expect(last.environment).toBe(ROOM);
});

test('the sky goes off and on in order, and no frame between writes it or its light', async () => {
	let land = (_: unknown) => {};
	const sky = new Promise((resolve) => {
		land = resolve;
	});
	const { stage, frames, writes } = staged({}, { sky });
	stage.set('Auto');
	/** The writes that `act` makes. */
	const writesOf = (act: () => void) => {
		writes.length = 0;
		act();
		return [...writes];
	};
	// The plain backdrop replaces the sky, and then the sky's light goes.
	expect(writesOf(() => stage.show('sky', false))).toEqual(['backdrop', 'no light']);
	// Auto moves the hour in every frame, and the sky's map lands: neither brings the sky back.
	expect(writesOf(() => frames(60))).toEqual([]);
	writes.length = 0;
	land(SKY);
	await stage.ready();
	expect(writes).toEqual([]);
	// The sky comes back with its light at once, and keeps its own write in each later frame.
	expect(writesOf(() => stage.show('sky', true))).toEqual(['sky', 'light']);
	expect(writesOf(() => frames(1))[0]).toBe('sky');
	// Without the environment light, the sky comes back and lights nothing.
	stage.show('sky', false);
	stage.show('environment', false);
	expect(writesOf(() => stage.show('sky', true))).toEqual(['no light', 'sky']);
	expect(writesOf(() => frames(3))).toEqual(['sky', 'sky', 'sky']);
});

test('leaving the studio takes the whole look back to the hour', () => {
	const { stage, last, frames } = staged();
	// Let the hour settle first, so the stage stops writing it, then go to the studio and back.
	stage.set('Midday');
	frames(240);
	expect(last.environment).toBe(SKY);
	const middayDensity = last.fog?.density as number;
	stage.set('Studio');
	expect(last.background).toBe(ROOM);
	expect(last.environment).toBe(ROOM);
	expect(last.fog?.density).not.toBeCloseTo(middayDensity, 5);
	// The studio holds, then a fixed mood returns: every part must be the hour's again, not the
	// studio's, and the fog of the hour must be back.
	stage.set('Midday');
	frames(240);
	expect(last.background).not.toBe(ROOM);
	expect(last.environment).toBe(SKY);
	expect(last.fog?.density).toBeCloseTo(middayDensity, 5);
});

test('a room that the stage makes itself waits for the studio, and lights it once made', async () => {
	let made = 0;
	let finish: (room: unknown) => void = () => {};
	const makeRoom = () => {
		made++;
		return new Promise((resolve) => {
			finish = resolve;
		});
	};
	const { stage, last, frames } = staged({}, { room: makeRoom });
	for (const mood of ['Midday', 'Auto', 'Dawn'] as const) {
		stage.set(mood);
		frames(3);
	}
	expect(made).toBe(0);
	stage.set('Studio');
	expect(made).toBe(1);
	// The studio's own light and fog stand at once; its map lights the scene once it is made.
	expect(last.sunIntensity).toBe(3);
	expect(last.environment).not.toBe(ROOM);
	const ready = stage.ready();
	finish(ROOM);
	await ready;
	expect(last.background).toBe(ROOM);
	expect(last.environment).toBe(ROOM);
	// The map is made once, however often the studio comes back.
	stage.set('Midday');
	frames(3);
	stage.set('Studio');
	expect(made).toBe(1);
	expect(last.environment).toBe(ROOM);
});

test('a held frame waits for the sky still being made, which lights the hour before the wait ends', async () => {
	let finish: (sky: unknown) => void = () => {};
	const sky = new Promise((resolve) => {
		finish = resolve;
	});
	const { stage, last } = staged({}, { sky });
	expect(last.environment).toBeUndefined();
	let settled = false;
	const ready = stage.ready().then(() => {
		settled = true;
	});
	await Promise.resolve();
	expect(settled).toBe(false);
	finish(SKY);
	await ready;
	expect(last.environment).toBe(SKY);
});

test("a scene's lit fog turns off and on without moving the rest of the fog", () => {
	const lit = { intensity: 12, anisotropy: 0.6, distance: 2200 } as const;
	const { stage, last, frames } = staged({ volumetric: lit });
	stage.set('Midday');
	frames(240);
	expect(last.fog?.volumetric).toEqual(lit);
	const density = last.fog?.density as number;
	// The shafts go, and the hour's fog stays as it was.
	stage.setShafts(false);
	expect(last.fog?.volumetric).toBeUndefined();
	expect(last.fog?.density).toBeCloseTo(density, 6);
	stage.setShafts(true);
	expect(last.fog?.volumetric).toEqual(lit);
	// A scene without lit fog keeps no shafts, whatever its switch asks.
	const plain = staged();
	plain.stage.setShafts(true);
	expect(plain.last.fog?.volumetric).toBeUndefined();
});

test("a scene's fog curve holds through the hours, and the studio's fog stays exponential", () => {
	const { stage, last, frames } = staged({ fogCurve: 'exp2' });
	stage.set('Midday');
	frames(240);
	expect(last.fog?.curve).toBe('exp2');
	stage.set('Studio');
	expect(last.fog?.curve).toBe('exponential');
	stage.set('Dawn');
	frames(240);
	expect(last.fog?.curve).toBe('exp2');
	const plain = staged();
	plain.stage.set('Midday');
	plain.frames(240);
	expect(plain.last.fog?.curve).toBeUndefined();
});

test("a scene's fog takes the sky's color or the air's, and the studio keeps its own", () => {
	const plain = staged();
	const sky = staged({ skyFog: true });
	for (const { stage, frames } of [plain, sky]) {
		stage.set('Midday');
		frames(240);
	}
	const air = plain.last.fog?.color as readonly number[];
	for (let k = 0; k < 3; k++) expect(air[k]).toBeCloseTo(plain.stage.airColor[k] as number, 4);
	// No color is what gives the engine's fog the sky's color. The air the scene reads keeps its own.
	expect(sky.last.fog?.color).toBeUndefined();
	for (let k = 0; k < 3; k++) expect(sky.stage.airColor[k]).toBeCloseTo(air[k] as number, 4);
	for (const { stage } of [plain, sky]) stage.set('Studio');
	expect(sky.last.fog?.color).toBeDefined();
	expect(sky.last.fog?.color).toEqual(plain.last.fog?.color as readonly number[]);
	sky.stage.set('Dawn');
	sky.frames(240);
	expect(sky.last.fog?.color).toBeUndefined();
});

test("a scene's fog that thins with height holds through the hours, and the studio's stays even", () => {
	const { stage, last, frames } = staged({ fogHeight: { height: -10, falloff: 0.3 } });
	stage.set('Midday');
	frames(240);
	expect(last.fog?.height).toBe(-10);
	expect(last.fog?.heightFalloff).toBe(0.3);
	stage.set('Studio');
	expect(last.fog?.heightFalloff).toBe(0);
	stage.set('Dawn');
	frames(240);
	expect(last.fog?.heightFalloff).toBe(0.3);
	// A scene that asks for none keeps an even fog.
	const even = staged();
	even.stage.set('Midday');
	even.frames(240);
	expect(even.last.fog?.heightFalloff ?? 0).toBe(0);
});

test('the light travels downward from above through every fixed mood', () => {
	const { stage, last, frames } = staged();
	// The engine gives a light's direction as the path its light takes, so a sun above the scene
	// points down. A sign flip lights the scene from below and leaves it dark.
	for (const mood of ['Dawn', 'Morning', 'Midday', 'Afternoon', 'Golden', 'Dusk', 'Night']) {
		stage.set(mood as Mood);
		frames(240);
		expect(last.dir?.[1]).toBeLessThan(0);
	}
	stage.set('Midday');
	frames(240);
	expect(last.dir?.[1]).toBeLessThan(-0.5);
});

test("a town's own lights follow the sun", () => {
	// The sun's height is the sine of its elevation: 0 is the horizon, and 1 is overhead.
	expect(lampShare(0.9)).toBe(0);
	expect(lampShare(0)).toBeCloseTo(0.32, 2);
	expect(lampShare(-0.9)).toBe(1);
	// The lamps warm up as the sun sinks and stand down as it climbs.
	expect(lampShare(0.1)).toBeGreaterThan(0);
	expect(lampShare(0.1)).toBeLessThan(0.32);
	expect(lampShare(-0.2)).toBeGreaterThan(0.32);
	expect(lampShare(-0.2)).toBeLessThan(1);
});

test("the stage's lamps are out at midday, full at night, and full in the studio", () => {
	const { stage, frames } = staged();
	stage.set('Midday');
	frames(240);
	expect(stage.lamps).toBeCloseTo(0, 3);
	stage.set('Night');
	frames(240);
	expect(stage.lamps).toBeCloseTo(1, 3);
	stage.set('Studio');
	expect(stage.lamps).toBe(1);
});

test('the daylight hours hold midday’s exposure, and a low sun opens it up', () => {
	const { stage, last, frames } = staged();
	stage.set('Midday');
	frames(240);
	const midday = last.exposure as number;
	// Morning and afternoon hold the same exposure, so the sun's own height sets how bright each
	// hour reads. The exposure must not even them out, or every hour reads as bright as the next.
	for (const mood of ['Morning', 'Afternoon'] as const) {
		stage.set(mood);
		frames(240);
		expect(last.exposure).toBeCloseTo(midday, 4);
	}
	// A camera opens up for a low sun, at dawn and at golden hour.
	for (const mood of ['Dawn', 'Golden'] as const) {
		stage.set(mood);
		frames(240);
		expect(last.exposure as number).toBeGreaterThan(midday);
	}
	// Night takes the physical model's own exposure, which lights the moonlit scene.
	stage.set('Night');
	frames(240);
	expect(last.exposure as number).toBeGreaterThan(midday);
});

test('the slider holds any hour, and Auto moves it again', () => {
	const { stage, frames } = staged();
	stage.setHour(18.4);
	frames(240);
	expect(stage.hours).toBeCloseTo(18.4, 3);
	expect(stage.auto).toBe(false);
	stage.set('Auto');
	frames(60);
	expect(stage.auto).toBe(true);
	expect(stage.hours).not.toBeCloseTo(18.4, 3);
});

test('Auto carries on from the hour on show, so turning it on never jumps the sky', () => {
	const { stage, frames } = staged();
	stage.setHour(7.05);
	frames(30);
	stage.set('Auto');
	expect(stage.hours).toBeCloseTo(7.05, 3);
	frames(60);
	// A whole day takes 80 seconds of Auto, so a second moves the hour on about 18 minutes from
	// where it started, never hours away.
	expect(stage.hours).toBeGreaterThan(7.05);
	expect(stage.hours).toBeLessThan(8);
	// From a fixed mood, it starts at that mood's hour.
	stage.set('Dusk');
	stage.set('Auto');
	expect(stage.hours).toBeCloseTo(18.4, 3);
});

test('the fixed mood nearest an hour is the one the stage names', () => {
	expect(nearestMood(6.2)).toBe('Dawn');
	expect(nearestMood(12)).toBe('Midday');
	expect(nearestMood(17.6)).toBe('Golden');
	// Around the clock: an hour after midnight is nearest to the night, not to the dawn.
	expect(nearestMood(23.5)).toBe('Night');
	expect(nearestMood(0.5)).toBe('Night');
	expect(nearestMood(8)).toBe('Morning');
});

test('a look moves between the moods with the light, never at once', () => {
	// At each fixed mood's own hour, the look is that mood's alone.
	for (const [mood, hours] of Object.entries(HOURS))
		expect(moodShare(moodMix(hours), mood as Mood)).toBe(1);
	// Through the dark hours the look holds the night, so nothing of the dawn shows after midnight.
	for (const hours of [20, 23, 0, 2.6, 4]) expect(moodShare(moodMix(hours), 'Night')).toBe(1);
	// The dawn's look comes in through the morning twilight, a little at first and whole at Dawn.
	const dawn = (hours: number) => moodShare(moodMix(hours), 'Dawn');
	expect(dawn(5)).toBeGreaterThan(0);
	expect(dawn(5)).toBeLessThan(0.25);
	expect(dawn(5.5)).toBeGreaterThan(dawn(5));
	expect(dawn(6)).toBeGreaterThan(dawn(5.5));
	// No mood's share steps between samples a minute apart, around the whole clock. The shortest
	// blend, golden hour's 48 minutes into dusk, moves at most 3 percent a minute.
	const moods: Mood[] = ['Dawn', 'Morning', 'Midday', 'Afternoon', 'Golden', 'Dusk', 'Night'];
	let before = moodMix(0);
	for (let hours = 1 / 60; hours <= 24.0001; hours += 1 / 60) {
		const now = moodMix(hours);
		for (const mood of moods)
			expect(Math.abs(moodShare(now, mood) - moodShare(before, mood))).toBeLessThan(0.035);
		before = now;
	}
});

test("a scene's own scales hold through every hour", () => {
	const { stage, last, frames } = staged({
		exposureScale: 4.5,
		environmentScale: 2.2,
		skyScale: 2.6,
	});
	stage.set('Midday');
	frames(240);
	const day = last.exposure as number;
	// The sky's scale holds at every hour, and is not the hour's own value of 1.
	expect(last.backgroundOptions?.intensity as number).toBeCloseTo(2.6, 2);
	stage.set('Night');
	frames(240);
	expect(last.backgroundOptions?.intensity as number).toBeCloseTo(2.6, 2);
	// The physical model's own exposure is lower by day, so a scene lit by its lamps opens up most
	// at night without even the hours out.
	expect(last.exposure as number).toBeGreaterThan(day);
});

test("a scene's weather thickens the fog and dims the light, and clears again", () => {
	const { stage, last, frames } = staged();
	stage.set('Night');
	frames(240);
	const clearDensity = last.fog?.density as number;
	const clearSky = last.backgroundOptions?.intensity as number;
	const clearSun = last.sunIntensity as number;
	stage.setWeather({ fog: 2.4, cloud: 1, light: 0.35, sky: 0.5 });
	frames(240);
	expect(last.fog?.density as number).toBeCloseTo(clearDensity * 2.4, 4);
	expect(last.backgroundOptions?.intensity as number).toBeCloseTo(clearSky * 0.5, 4);
	expect(last.sunIntensity as number).toBeCloseTo(clearSun * 0.35, 4);
	stage.setWeather({});
	frames(240);
	expect(last.fog?.density as number).toBeCloseTo(clearDensity, 4);
	expect(last.backgroundOptions?.intensity as number).toBeCloseTo(clearSky, 4);
	expect(last.sunIntensity as number).toBeCloseTo(clearSun, 4);
});

test('the stage gives the direction toward the sun, above the horizon and under it', () => {
	const { stage, frames } = staged();
	for (const [mood, low, high] of [
		['Midday', 0.8, 0.9],
		['Golden', 0.05, 0.15],
		['Dusk', -0.15, -0.05],
		['Night', -1, -0.7],
	] as const) {
		stage.set(mood);
		frames(240);
		expect(Math.hypot(...stage.sunToward)).toBeCloseTo(1, 9);
		expect(stage.sunToward[1]).toBeGreaterThan(low);
		expect(stage.sunToward[1]).toBeLessThan(high);
	}
	// A frame reads one array, written in place.
	expect(stage.sunToward).toBe(stage.sunToward);
});

test('open ground darkens from its day colour to a cool night colour as the lamps come on', () => {
	// The day's own colour, untouched.
	expect(nightAlbedo(0)).toEqual([1, 1, 1]);
	const night = nightAlbedo(1);
	expect(night[0]).toBeCloseTo(0.06, 5);
	expect(night[1]).toBeCloseTo(0.07, 5);
	expect(night[2]).toBeCloseTo(0.1, 5);
	// A share outside the range holds the ends, so a stray value cannot over-darken or brighten.
	expect(nightAlbedo(-1)).toEqual([1, 1, 1]);
	expect(nightAlbedo(2)).toEqual(night);
	// The night colour leans cool: blue keeps the largest share of its own value.
	expect(night[2] / night[0]).toBeGreaterThan(1);
	// A frame that writes into its own array gets the same colour back.
	const held: [number, number, number] = [1, 1, 1];
	expect(nightAlbedo(1, held)).toBe(held);
	expect(held).toEqual(night);
});

test('a mood’s own exposure factor opens that mood alone', () => {
	const plain = staged();
	const opened = staged({ exposureAt: { Golden: 2 } });
	for (const [mood, factor] of [
		['Midday', 1],
		['Golden', 2],
	] as const) {
		for (const { stage, frames } of [plain, opened]) {
			stage.set(mood);
			frames(240);
		}
		expect(opened.last.exposure as number).toBeCloseTo((plain.last.exposure as number) * factor, 3);
	}
});

test('a mood’s own turn moves its sun, and no other mood’s', () => {
	const plain = staged();
	const turned = staged({ turnAt: { Golden: Math.PI / 2 } });
	const bearing = (last: { dir?: readonly number[] }) =>
		Math.atan2(last.dir?.[0] as number, last.dir?.[2] as number);
	for (const [mood, turn] of [
		['Midday', 0],
		['Golden', Math.PI / 2],
	] as const) {
		for (const { stage, frames } of [plain, turned]) {
			stage.set(mood);
			frames(240);
		}
		const apart = bearing(turned.last) - bearing(plain.last);
		expect(Math.cos(apart - turn)).toBeCloseTo(1, 3);
	}
});

test('a mood’s own sun hour lowers its sun, and no other mood’s', () => {
	const plain = staged();
	const late = staged({ sunHourAt: { Midday: 10 } });
	const height = (last: { dir?: readonly number[] }) => Math.abs(last.dir?.[1] as number);
	for (const { stage, frames } of [plain, late]) {
		stage.set('Midday');
		frames(240);
	}
	expect(height(late.last)).toBeLessThan(height(plain.last) - 0.05);
	for (const { stage, frames } of [plain, late]) {
		stage.set('Golden');
		frames(240);
	}
	expect(height(late.last)).toBeCloseTo(height(plain.last), 3);
});

test('the sun sets once and rises once, whatever hours its moods give it', () => {
	for (const at of [
		{ Midday: 10, Dusk: 18.1, Night: 20 },
		{ Night: 18.5 },
		{ Night: 19 },
		{ Night: 5.8 },
	] as Partial<Record<FixedMood, number>>[]) {
		const clock = sunClock(at);
		for (const [mood, hour] of Object.entries(HOURS) as [FixedMood, number][])
			expect(clock(hour) % 24).toBeCloseTo(at[mood] ?? hour, 9);
		// Round the whole day the sun's own clock only runs forward, and makes one turn.
		let turned = 0;
		for (let hours = 0; hours < 24; hours += 0.01) {
			const step = (clock(hours + 0.01) - clock(hours) + 48) % 24;
			expect(step).toBeGreaterThan(0);
			expect(step).toBeLessThan(0.05);
			turned += step;
		}
		expect(turned).toBeCloseTo(24, 6);
	}
	expect(sunClock({})(7.3)).toBeCloseTo(7.3, 9);
});

/** The stage options of a scene whose moods move the sun, as the island's do. */
const MOVED = {
	turnAt: { Golden: -3.35, Dusk: -4.3, Night: 0.9 },
	sunHourAt: { Midday: 10, Dusk: 18.1, Night: 20 },
};

/** The angle between two directions, in degrees. */
const apart = (a: readonly number[], b: readonly number[]) => {
	const along = a.reduce((sum, c, k) => sum + c * (b[k] as number), 0);
	const length = Math.hypot(...a) * Math.hypot(...b);
	return (Math.acos(Math.min(1, Math.max(-1, along / length))) * 180) / Math.PI;
};

test('no main light shines in Auto while the sun and the moon are both down or barely up', () => {
	for (const options of [{}, MOVED]) {
		const { stage, last, frames } = staged(options);
		stage.setHour(16);
		frames(120);
		stage.set('Auto');
		let sunsets = 0;
		let up = true;
		for (let k = 0; k < 80 * 60; k++) {
			stage.update(1 / 60);
			const degrees = (Math.asin(stage.sunToward[1]) * 180) / Math.PI;
			// The look eases a moment behind the hour, so the horizon takes a little room.
			if (degrees < -1.5 && degrees > -4) expect(last.sunIntensity as number).toBeLessThan(0.02);
			if (up && degrees < -0.5) sunsets++;
			up = degrees > -0.5;
		}
		expect(sunsets).toBe(1);
	}
});

test('a tinted light stays a color that a light takes, at every hour', () => {
	const { stage, last, frames } = staged({
		...MOVED,
		sunTintAt: { Golden: [0.85, 1, 1.35], Night: [1.55, 1.35, 1] },
	});
	for (let hours = 0; hours <= 24; hours += 0.05) {
		stage.setHour(hours);
		frames(60);
		expect(Math.max(...(last.sunColor as readonly number[]))).toBeLessThanOrEqual(1);
	}
});

test('the exposure only opens from midday to the night', () => {
	const { stage, last, frames } = staged();
	let before = 0;
	for (let hours = 12; hours <= 24; hours += 0.05) {
		stage.setHour(hours);
		frames(60);
		expect(last.exposure as number).toBeGreaterThanOrEqual(before - 1e-3);
		before = last.exposure as number;
	}
});

test('the setting sun of a day that runs only fades, at any frame rate', () => {
	for (const rate of [15, 60])
		for (const options of [{}, MOVED]) {
			const { stage, last, frames } = staged(options);
			stage.setHour(17.3);
			frames(120);
			stage.set('Auto');
			let least = Number.POSITIVE_INFINITY;
			while (stage.hours < 18.4) {
				stage.update(1 / rate);
				const light = last.sunIntensity as number;
				expect(light).toBeLessThan(least * 1.01 + 1e-3);
				least = Math.min(least, light);
			}
			expect(least).toBeLessThan(0.02);
		}
});

/** The heights of the sun and the moon in the sky that the stage wrote last, in degrees. */
const heights = (last: { background?: unknown }) => {
	const { atmosphere } = last.background as {
		atmosphere: Record<'sunPosition' | 'moonPosition', readonly number[]>;
	};
	const height = (v: readonly number[]) =>
		(Math.asin((v[1] as number) / Math.hypot(...v)) * 180) / Math.PI;
	return { sun: height(atmosphere.sunPosition), moon: height(atmosphere.moonPosition) };
};

test('neither the sun nor the moon lights the scene while it is drawn under the horizon', () => {
	for (const options of [{}, MOVED]) {
		const { stage, last, frames } = staged(options);
		const check = () => {
			stage.update(1 / 60);
			const { sun, moon } = heights(last);
			if (sun <= 0 && moon <= 0) expect(last.sunIntensity).toBe(0);
			// The moon's whole light stays under this strength, so more than this is the sun's.
			if (sun <= 0) expect(last.sunIntensity as number).toBeLessThan(0.35);
		};
		for (const from of Object.keys(HOURS) as FixedMood[])
			for (const to of Object.keys(HOURS) as FixedMood[]) {
				stage.set(from);
				frames(240);
				stage.set(to);
				for (let k = 0; k < 120; k++) check();
			}
		// A quick drag of the slider over the horizon, both ways.
		for (const [from, to] of [
			[20, 16],
			[16, 20],
			[4, 8],
			[8, 4],
		] as const) {
			for (let k = 0; k <= 60; k++) {
				stage.setHour(from + ((to - from) * k) / 60);
				check();
			}
			for (let k = 0; k < 60; k++) check();
		}
	}
});

test('a change between the sun and the moon puts the light out first, so no lit light sweeps', () => {
	for (const options of [{}, MOVED])
		for (const from of Object.keys(HOURS) as FixedMood[])
			for (const to of Object.keys(HOURS) as FixedMood[]) {
				const { stage, last, frames } = staged(options);
				stage.set(to);
				frames(400);
				const end = [...(last.dir as readonly number[])];
				const endsUnderSun = heights(last).sun > 0;
				stage.set(from);
				frames(400);
				if (heights(last).sun > 0 === endsUnderSun) continue;
				const start = [...(last.dir as readonly number[])];
				stage.set(to);
				for (let k = 0; k < 90; k++) {
					stage.update(1 / 60);
					if ((last.sunIntensity as number) < 0.02) continue;
					const dir = last.dir as readonly number[];
					expect(Math.min(apart(dir, start), apart(dir, end))).toBeLessThan(3.5);
				}
			}
});

test('the main light fades out where it stands before the other body takes it', () => {
	for (const [from, to] of [
		['Morning', 'Night'],
		['Night', 'Morning'],
	] as const) {
		const { stage, last, frames } = staged();
		stage.set(from);
		frames(400);
		const start = [...(last.dir as readonly number[])];
		const whole = last.sunIntensity as number;
		stage.set(to);
		stage.update(1 / 60);
		// One frame takes a part of the light away. The rest still shines from the first body.
		expect(last.sunIntensity as number).toBeGreaterThan(whole * 0.4);
		expect(last.sunIntensity as number).toBeLessThan(whole);
		expect(apart(last.dir as readonly number[], start)).toBeLessThan(0.5);
	}
});

test('the sun’s light never blinks while the hour moves quickly through the day', () => {
	for (const options of [{}, MOVED])
		for (const rate of [15, 60, 144]) {
			const { stage, last, frames } = staged(options);
			const settled = (hours: number) => {
				stage.setHour(hours);
				frames(400);
				return last.sunIntensity as number;
			};
			for (const [from, to, seconds] of [
				[HOURS.Midday, HOURS.Golden, 0],
				[9, 16, 0.2],
				[8, 17.3, 2],
			] as const) {
				const end = settled(to);
				const least = Math.min(settled(from), end) - 1e-3;
				const steps = Math.max(1, Math.round(seconds * rate));
				for (let k = 1; k <= steps + rate; k++) {
					stage.setHour(from + (to - from) * Math.min(1, k / steps));
					stage.update(1 / rate);
					expect(last.sunIntensity as number).toBeGreaterThan(least);
				}
			}
		}
});

test('layered clouds and the air’s haze reach the sky only when a scene asks for them', () => {
	const sky = (last: { background?: unknown }) =>
		(last.background as { atmosphere: Record<string, unknown> }).atmosphere;
	const plain = sky(staged().last);
	expect('clouds' in plain || 'aerialPerspective' in plain).toBe(false);
	const clouds = { layers: [{ kind: 'cumulus' }] } as const;
	const asked = sky(staged({ clouds, aerialPerspective: 2 }).last);
	expect(asked.clouds).toBe(clouds);
	expect(asked.aerialPerspective).toBe(2);
});

test('the land gives back its own share of the sun by day alone, and only when a scene asks', () => {
	const given = (last: { background?: unknown }) =>
		(last.background as { atmosphere: { groundAlbedo?: number } }).atmosphere.groundAlbedo;
	for (const groundAlbedo of [undefined, 0.7]) {
		const { stage, last, frames } = staged(groundAlbedo === undefined ? {} : { groundAlbedo });
		stage.set('Midday');
		frames(300);
		expect(given(last)).toBe(groundAlbedo);
		stage.set('Night');
		frames(600);
		expect(given(last)).toBeUndefined();
	}
});

test('night sight comes in with the dark, never by day or in the studio, and only when asked', async () => {
	const { stage, last, frames } = staged({ nightEye: 0.8 });
	// The scene settles only with the table in the picture, whether or not it waits for the stage.
	expect(last.settles).toHaveLength(1);
	await last.settles[0];
	frames(1);
	expect(last.lut).toBe(NIGHT_TABLE);
	expect(last.lutIntensity).toBeCloseTo(0.8, 6);
	stage.setHour(18.7);
	frames(400);
	expect(last.lutIntensity as number).toBeGreaterThan(0);
	expect(last.lutIntensity as number).toBeLessThan(0.8);
	stage.set('Studio');
	expect(last.lut).toBe(false);
	stage.set('Night');
	frames(400);
	expect(last.lut).toBe(NIGHT_TABLE);
	const plain = staged();
	await plain.stage.ready();
	plain.frames(10);
	expect(plain.last.settles).toEqual([]);
	expect(plain.last.lut).toBeUndefined();
	expect(plain.last.lutIntensity).toBeUndefined();
});

test('night sight glides away with the exposure when a mood is picked, and then leaves the table alone', async () => {
	const { stage, last, frames } = staged({ nightEye: 0.8 });
	await stage.ready();
	frames(1);
	const nightExposure = last.exposure as number;
	stage.set('Midday');
	frames(400);
	const dayExposure = last.exposure as number;
	expect(last.lut).toBe(false);
	expect(last.lutIntensity).toBe(1);
	// A table of the scene's own keeps its place and its strength through the day.
	const own = { name: 'own table' };
	last.lut = own;
	last.lutIntensity = 0.5;
	stage.setHour(14);
	frames(400);
	expect(last.lut).toBe(own);
	expect(last.lutIntensity).toBe(0.5);

	stage.set('Night');
	frames(400);
	stage.set('Midday');
	for (let k = 0; k < 40; k++) {
		frames(1);
		const left = ((last.exposure as number) - dayExposure) / (nightExposure - dayExposure);
		expect((last.lutIntensity as number) / 0.8).toBeCloseTo(left, 3);
	}
});

test('a star map loads at the first hour with stars, and turns with the hours the short way', async () => {
	const starMap = { name: 'stars' } as never;
	let asked = 0;
	let arrive = () => {};
	const made = () => {
		asked++;
		return new Promise<never>((done) => {
			arrive = () => done(starMap);
		});
	};
	const { stage, last, frames } = staged({ starMap: made }, {}, 'Midday');
	const sky = () =>
		(
			last.background as {
				atmosphere: { stars: number; starMap?: unknown; starTurn: readonly number[] };
			}
		).atmosphere;
	await stage.ready();
	frames(200);
	expect(asked).toBe(0);
	// At night the sky waits for the map, so the scattered stars never show in its place.
	stage.setHour(23);
	frames(200);
	expect([asked, sky().stars, sky().starMap]).toEqual([1, 0, undefined]);
	arrive();
	await stage.ready();
	frames(1);
	expect(sky().starMap).toBe(starMap);
	expect(sky().stars).toBeGreaterThan(0);
	expect(asked).toBe(1);
	// Around the clock the turn moves in steps as even as the hours, and it always is a rotation.
	let before = [...sky().starTurn];
	for (let hour = 0; hour <= 48; hour += 0.05) {
		stage.setHour(hour % 24);
		frames(1);
		const turn = [...sky().starTurn];
		expect(Math.hypot(...turn)).toBeCloseTo(1, 5);
		const along = turn.reduce((sum, value, k) => sum + value * (before[k] as number), 0);
		expect(along).toBeGreaterThan(0.995);
		before = turn;
	}
});

/** The stars that a stage's sky shows, from the last background that it wrote. */
const starsOf = (last: { background?: unknown }) =>
	(last.background as { atmosphere: { stars: number } }).atmosphere.stars;

test('stars whose map arrives late fade in, and a start at night has them whole at once', async () => {
	const starMap = { name: 'stars' } as never;
	const late = staged({ starMap: () => Promise.resolve(starMap) }, {}, 'Midday');
	late.frames(1);
	expect(late.last.settles).toHaveLength(0);
	late.stage.setHour(23);
	late.frames(1);
	await late.stage.ready();
	const steps: number[] = [];
	for (let k = 0; k < 180; k++) {
		late.frames(1);
		steps.push(starsOf(late.last));
	}
	const full = steps.at(-1) as number;
	expect(full).toBeGreaterThan(0);
	let before = 0;
	for (const stars of steps) {
		expect(stars).toBeGreaterThanOrEqual(before);
		expect(stars - before).toBeLessThan(full * 0.02);
		before = stars;
	}
	expect((steps[59] as number) / full).toBeCloseTo(0.5, 1);

	const night = staged({ starMap: () => Promise.resolve(starMap) }, {}, 'Night');
	expect(night.last.settles).toHaveLength(1);
	expect(starsOf(night.last)).toBe(0);
	await Promise.all(night.last.settles);
	night.frames(1);
	expect(starsOf(night.last)).toBeGreaterThan(0.99 * full);
});

test('a star map that fails to download is reported once and asked for again later', async () => {
	const starMap = { name: 'stars' } as never;
	const report = spyOn(console, 'error').mockImplementation(() => {});
	try {
		let asked = 0;
		const failing = () => {
			asked++;
			return asked < 3 ? Promise.reject(new Error('offline')) : Promise.resolve(starMap);
		};
		const { stage, last, frames } = staged({ starMap: failing }, {}, 'Night');
		// The scene settles without its stars, so a failed download holds no loading card.
		await Promise.all(last.settles);
		frames(60);
		expect([asked, starsOf(last), report.mock.calls.length]).toEqual([1, 0, 1]);
		for (const count of [2, 3]) {
			frames(60 * 31);
			await stage.ready();
			expect(asked).toBe(count);
		}
		frames(180);
		expect(report).toHaveBeenCalledTimes(1);
		expect(starsOf(last)).toBeGreaterThan(0);
		frames(60 * 31);
		expect(asked).toBe(3);
	} finally {
		report.mockRestore();
	}
});

test("a scene's local mist volumes ride on every fog it writes", () => {
	const volumes = [
		{ center: [-4, 2, 0] as const, size: [8, 4, 10] as const, density: 0.02, softness: 2 },
	];
	const { stage, last, frames } = staged({
		volumetric: { intensity: 1.5, anisotropy: 0.42, distance: 430 },
		volumes,
	});
	stage.set('Midday');
	frames(240);
	expect(last.fog?.volumes).toEqual(volumes);
	// With the shafts off the fog stays, and so does the mist that only they draw.
	stage.setShafts(false);
	expect(last.fog?.volumetric).toBeUndefined();
	expect(last.fog?.volumes).toEqual(volumes);
	stage.set('Studio');
	expect(last.fog?.volumes).toEqual(volumes);
});

test("a scene's aerial perspective and local mist follow a tier switch, and hold through the moods", () => {
	const mist = [
		{ center: [-4, 2, 0] as const, size: [8, 4, 10] as const, density: 0.02, softness: 2 },
	];
	const { stage, last, frames } = staged({ aerialPerspective: 2, volumes: mist });
	const air = (last: { background?: unknown }) =>
		(last.background as { atmosphere: { aerialPerspective?: number } }).atmosphere;
	stage.set('Midday');
	frames(240);
	expect(air(last).aerialPerspective).toBe(2);
	expect(last.fog?.volumes).toEqual(mist);
	stage.setAerialPerspective(0);
	stage.setVolumes([]);
	expect(air(last).aerialPerspective).toBe(0);
	expect(last.fog?.volumes).toEqual([]);
	stage.set('Dusk');
	frames(240);
	expect(air(last).aerialPerspective).toBe(0);
	expect(last.fog?.volumes).toEqual([]);
	stage.set('Studio');
	expect(last.fog?.volumes).toEqual([]);
	stage.set('Midday');
	frames(240);
	expect(air(last).aerialPerspective).toBe(0);
	stage.setAerialPerspective(2);
	stage.setVolumes(mist);
	expect(air(last).aerialPerspective).toBe(2);
	expect(last.fog?.volumes).toEqual(mist);
});
