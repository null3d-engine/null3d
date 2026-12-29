// The Island's sun and moon travel one straight path across the sky: one plane, one heading, all
// day. The test builds the sketch's own stage factory with stubs, so the real stage options,
// its mood hours and any turn it gives the sun are what it checks. No browser is needed: the
// stage aims the path from `timeOfDay`.
import { describe, expect, it } from 'bun:test';
import { timeOfDay } from '@null3d/engine';
import { HOURS, sunClock } from '../../lib/stage';
import { createIslandStage, SUN_PATH } from './sketch';

/** A stage on a scene that keeps the last background and light, with no GPU work. */
function islandStage() {
	const last: {
		background?: { atmosphere: { sunPosition: number[]; moonPosition: number[] } };
		dir?: number[];
		intensity?: number;
	} = {};
	const scene = {
		setBackground: (background: typeof last.background) => {
			last.background = background;
		},
		setEnvironment: () => {},
		setFog: () => {},
	};
	const sun = {
		setDirection: (x: number, y: number, z: number) => {
			last.dir = [x, y, z];
		},
		setColor: () => {},
		setIntensity: (value: number) => {
			last.intensity = value;
		},
	};
	const context = {
		scene,
		post: { set: () => {} },
		assets: {
			builtinEnvironment: () => Promise.resolve({ name: 'room' }),
			lutFromData: () => Promise.resolve({ name: 'night sight' }),
		},
		time: { now: 0 },
		engine: { settleAfter: () => {} },
	};
	const stage = createIslandStage(
		context as never,
		sun as never,
		{ name: 'sky' } as never,
		{ name: 'room' } as never,
		{ starMap: () => Promise.resolve({} as never) },
	);
	return { stage, last };
}

/** The dot product of two vectors. */
const dot = (a: readonly number[], b: readonly number[]) =>
	a.reduce((sum, c, k) => sum + c * (b[k] as number), 0);

/** The cross product of two vectors. */
const cross = (a: readonly number[], b: readonly number[]) => [
	(a[1] as number) * (b[2] as number) - (a[2] as number) * (b[1] as number),
	(a[2] as number) * (b[0] as number) - (a[0] as number) * (b[2] as number),
	(a[0] as number) * (b[1] as number) - (a[1] as number) * (b[0] as number),
];

/** The path and light options the Island uses, as `timeOfDay` takes them. */
const OPTIONS = {
	heading: SUN_PATH.heading,
	noonSide: SUN_PATH.noonSide,
	model: 'physical' as const,
};

describe("the island's sun path", () => {
	it('keeps every sun and moon direction, and the sky second sun, in one plane under one heading', () => {
		const { stage, last } = islandStage();
		const clock = sunClock(SUN_PATH.sunHourAt);
		// The plane through the path's east-to-west horizon line and its noon sun.
		const rise = timeOfDay(6, OPTIONS).atmosphere.sunPosition as number[];
		const noon = timeOfDay(12, OPTIONS).atmosphere.sunPosition as number[];
		const normal = cross(rise, noon);
		expect(Math.hypot(...normal)).toBeGreaterThan(0.5);
		for (let hours = 0; hours < 24; hours += 0.1) {
			stage.setHour(hours);
			// A large step settles the eased look onto the hour at once.
			stage.update(100);
			stage.update(100);
			const atmosphere = last.background?.atmosphere;
			expect(atmosphere).toBeDefined();
			const sun = atmosphere?.sunPosition as number[];
			const moon = atmosphere?.moonPosition as number[];
			// The stage aims the fixed heading, without a turn that changes through the day.
			const day = timeOfDay(clock(hours), OPTIONS);
			for (let k = 0; k < 3; k++) {
				expect(sun[k] as number).toBeCloseTo(day.atmosphere.sunPosition[k] as number, 5);
				expect(moon[k] as number).toBeCloseTo(day.atmosphere.moonPosition[k] as number, 5);
				expect(moon[k] as number).toBeCloseTo(-(sun[k] as number), 9);
				expect(day.sky.secondSunPosition[k] as number).toBeCloseTo(moon[k] as number, 9);
			}
			// Both bodies and the analytic sky's second sun lie in the one plane.
			expect(dot(sun, normal)).toBeCloseTo(0, 5);
			expect(dot(moon, normal)).toBeCloseTo(0, 5);
			expect(dot(day.sky.secondSunPosition as readonly number[], normal)).toBeCloseTo(0, 9);
		}
	});

	it('aims the main light along the path at each fixed mood', () => {
		const { stage, last } = islandStage();
		const clock = sunClock(SUN_PATH.sunHourAt);
		const rise = timeOfDay(6, OPTIONS).atmosphere.sunPosition as number[];
		const noon = timeOfDay(12, OPTIONS).atmosphere.sunPosition as number[];
		const normal = cross(rise, noon);
		for (const mood of ['Dawn', 'Morning', 'Midday', 'Afternoon', 'Golden', 'Dusk', 'Night']) {
			stage.set(mood as keyof typeof HOURS);
			stage.update(100);
			stage.update(100);
			const day = timeOfDay(clock(HOURS[mood as keyof typeof HOURS]), OPTIONS);
			const direction = last.dir as number[];
			if (day.light.intensity > 1e-6) {
				// The stage passes the hour's light direction through to the main light. That direction
				// runs along the same plane, from the sun by day and the moon at night.
				for (let k = 0; k < 3; k++)
					expect(direction[k] as number).toBeCloseTo(day.light.direction[k] as number, 4);
				expect(Math.abs(dot(direction, normal))).toBeLessThan(0.01);
				expect(last.intensity).toBeGreaterThan(0);
			} else {
				// Dusk has just set: the main light is out, so its direction is not a visible light.
				expect(last.intensity).toBe(0);
			}
		}
	});

	it('keeps the Auto loop on the one plane and carries the light from sun to moon', () => {
		const { stage, last } = islandStage();
		const rise = timeOfDay(6, OPTIONS).atmosphere.sunPosition as number[];
		const noon = timeOfDay(12, OPTIONS).atmosphere.sunPosition as number[];
		const normal = cross(rise, noon);
		stage.setHour(10);
		stage.set('Auto');
		let sawSun = false;
		let sawMoon = false;
		let litFrames = 0;
		let worstSun = 0;
		let worstMoon = 0;
		let worstOpposite = 0;
		let worstLight = 0;
		let worstAngle = 0;
		let leastHour = Infinity;
		let mostHour = -Infinity;
		// The stage's Auto day is 80 seconds: one whole loop through day and night.
		for (let frame = 0; frame < 80 * 60; frame++) {
			stage.update(1 / 60);
			if (frame % 6 !== 0) continue;
			const atmosphere = last.background?.atmosphere;
			const sun = atmosphere?.sunPosition as number[];
			const moon = atmosphere?.moonPosition as number[];
			worstSun = Math.max(worstSun, Math.abs(dot(sun, normal)));
			worstMoon = Math.max(worstMoon, Math.abs(dot(moon, normal)));
			for (let k = 0; k < 3; k++)
				worstOpposite = Math.max(worstOpposite, Math.abs((moon[k] as number) + (sun[k] as number)));
			if ((sun[1] as number) > 0.05) sawSun = true;
			if ((moon[1] as number) > 0.05) sawMoon = true;
			if ((last.intensity as number) > 0.05) {
				litFrames++;
				const direction = last.dir as number[];
				const source = (sun[1] as number) > 0 ? sun : moon;
				const along = -dot(direction, source) / Math.hypot(...direction) / Math.hypot(...source);
				worstAngle = Math.max(
					worstAngle,
					Math.acos(Math.min(1, Math.max(-1, along))) * (180 / Math.PI),
				);
				worstLight = Math.max(worstLight, Math.abs(dot(direction, normal)));
			}
			leastHour = Math.min(leastHour, stage.hours);
			mostHour = Math.max(mostHour, stage.hours);
		}
		expect(sawSun).toBe(true);
		expect(sawMoon).toBe(true);
		expect(litFrames).toBeGreaterThan(0);
		expect(worstSun).toBeLessThan(1e-5);
		expect(worstMoon).toBeLessThan(1e-5);
		expect(worstOpposite).toBeLessThan(1e-9);
		// The light follows the body that is up; the pre-existing 1-degree floor near the horizon
		// puts up to about 0.3 degrees between the light and the body.
		expect(worstAngle).toBeLessThan(2);
		expect(worstLight).toBeLessThan(0.02);
		expect(leastHour).toBeGreaterThanOrEqual(0);
		expect(mostHour).toBeLessThan(24);
	});

	it('puts the Dawn and Golden suns at their fixed hours clear of the square', () => {
		const hours = { Dawn: 8.2, Golden: 16.2 } as const;
		for (const mood of ['Dawn', 'Golden'] as const) {
			expect(SUN_PATH.sunHourAt[mood]).toBe(hours[mood]);
			const { stage, last } = islandStage();
			stage.set(mood);
			stage.update(100);
			stage.update(100);
			const sun = last.background?.atmosphere.sunPosition as number[];
			const want = timeOfDay(hours[mood], OPTIONS).atmosphere.sunPosition as number[];
			for (let k = 0; k < 3; k++) expect(sun[k] as number).toBeCloseTo(want[k] as number, 5);
			// Above 20 degrees, so the sun stands over the roofs around the square.
			expect(Math.asin(sun[1] as number) * (180 / Math.PI)).toBeGreaterThan(20);
		}
	});

	it('keeps the sun in the southern sky by day and the moon there by night', () => {
		const { stage, last } = islandStage();
		// The opening hour, the Dawn and Golden sun and the night's moon stand over the south side.
		for (const [hours, wantSun] of [
			[10, true],
			[HOURS.Dawn, true],
			[HOURS.Golden, true],
			[23, false],
		] as const) {
			stage.setHour(hours);
			stage.update(100);
			stage.update(100);
			const atmosphere = last.background?.atmosphere;
			const body = wantSun ? atmosphere?.sunPosition : atmosphere?.moonPosition;
			expect((body as number[])[2]).toBeGreaterThan(0);
		}
	});
});
