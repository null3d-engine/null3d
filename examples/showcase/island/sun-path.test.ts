// The Island's sun and moon travel one straight path across the sky: one plane, one heading, all
// day. The moon stands opposite the sun, so the same check covers both discs, the main light and
// the sky's reflections. No browser is needed: the stage aims the path from `timeOfDay`.
import { describe, expect, it } from 'bun:test';
import { timeOfDay } from '@null3d/engine';
import { createMoods, sunClock } from '../../lib/stage';
import { SUN_PATH } from './sketch';

/** A stage on a scene that keeps the last background and fog, with no GPU work. */
function islandStage() {
	const last: {
		background?: { atmosphere: { sunPosition: number[]; moonPosition: number[] } };
	} = {};
	const scene = {
		setBackground: (background: typeof last.background) => {
			last.background = background;
		},
		setEnvironment: () => {},
		setFog: () => {},
	};
	const sun = {
		setDirection: () => {},
		setColor: () => {},
		setIntensity: () => {},
	};
	const context = {
		scene,
		post: { set: () => {} },
		assets: {},
		time: { now: 0 },
		engine: { settleAfter: () => {} },
	};
	const stage = createMoods(
		context as never,
		sun as never,
		{ name: 'sky' } as never,
		{ name: 'room' } as never,
		{ ...SUN_PATH, fogDensity: 0.00005, cloudCoverage: 0.3, backdrop: [0, 0, 0] },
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

describe("the island's sun path", () => {
	it('keeps every sun and moon direction in one plane, under one heading all day', () => {
		const { stage, last } = islandStage();
		const clock = sunClock(SUN_PATH.sunHourAt);
		const options = {
			heading: SUN_PATH.heading,
			noonSide: SUN_PATH.noonSide,
			model: 'physical' as const,
		};
		// The plane through the path's east-to-west horizon line and its noon sun.
		const rise = timeOfDay(6, options).atmosphere.sunPosition as number[];
		const noon = timeOfDay(12, options).atmosphere.sunPosition as number[];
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
			const day = timeOfDay(clock(hours), options).atmosphere;
			for (let k = 0; k < 3; k++) {
				expect(sun[k] as number).toBeCloseTo(day.sunPosition[k] as number, 5);
				expect(moon[k] as number).toBeCloseTo(day.moonPosition[k] as number, 5);
				expect(moon[k] as number).toBeCloseTo(-(sun[k] as number), 9);
			}
			// Both bodies lie in the one plane.
			expect(dot(sun, normal)).toBeCloseTo(0, 5);
			expect(dot(moon, normal)).toBeCloseTo(0, 5);
		}
	});

	it('keeps the sun in the southern sky by day and the moon there by night', () => {
		const { stage, last } = islandStage();
		// The opening hour, the low evening sun and the night's moon all stand over the south side:
		// the morning and evening sun reach the town's fronts, and the moon reflects on the bay.
		for (const [hours, wantSun] of [
			[10, true],
			[17.4, true],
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
