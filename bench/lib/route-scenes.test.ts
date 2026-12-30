// The hours of the route check against the scenes' own stages, built with stubs and no browser: the
// low sun stands low over the horizon in the evening and the night has no sun, in both scenes.
import { describe, expect, it } from 'bun:test';
import { HOURS, type Stage } from '../../examples/lib/stage';
import { createCreekStage } from '../../examples/showcase/creek/look';
import { createIslandStage, MORNING } from '../../examples/showcase/island/sketch';
import { ROUTE_SCENES, type RouteScene } from './route';
import { clockHour, LOW_SUN_DEGREES, routeLength, sunHeight } from './route-scenes';

interface Background {
	atmosphere?: { sunPosition: readonly number[] };
}

/** A scene's real stage, and the height of the sun that it last gave its sky, in degrees. */
function staged(scene: RouteScene): { stage: Stage; height: () => number } {
	let background: Background = {};
	const context = {
		scene: {
			setBackground: (next: Background) => {
				background = next;
			},
			setEnvironment() {},
			setFog() {},
		},
		post: { set() {} },
		assets: {
			builtinEnvironment: async () => ({}),
			lutFromData: async () => ({}),
			// The Creek loads its stars itself, which the sun's height does not need.
			loadImageBitmap: () => new Promise(() => {}),
		},
		time: { now: 0 },
		engine: { settleAfter() {} },
	};
	const sun = { setDirection() {}, setColor() {}, setIntensity() {} };
	const create = { creek: createCreekStage, island: createIslandStage }[scene];
	const stage = create(
		context as never,
		sun as never,
		{} as never,
		{} as never,
		{
			starMap: async () => ({}) as never,
		} as never,
	);
	const height = () => {
		if (!background.atmosphere) throw new Error('the stage gave its sky no sun');
		const [x, y, z] = background.atmosphere.sunPosition as readonly [number, number, number];
		return (Math.asin(y / Math.hypot(x, y, z)) * 180) / Math.PI;
	};
	return { stage, height };
}

describe.each([...ROUTE_SCENES])('the hours of %s', (scene) => {
	/** The height of the sun in the scene's own sky at an hour. */
	const skyAt = (hour: number) => {
		const { stage, height } = staged(scene);
		stage.setHour(hour);
		// A large step settles the eased look onto the hour at once.
		stage.update(100);
		stage.update(100);
		expect(stage.hours).toBe(hour);
		return height();
	};

	it('work out the height that the stage gives its sun', () => {
		for (const hour of [9, 14, 16.5, 18, 19, 22])
			expect(sunHeight(scene, hour)).toBeCloseTo(skyAt(hour), 1);
	});

	it('have a low sun in the evening, up and on its way down', () => {
		const low = clockHour(scene, 'low');
		expect(low).toBeGreaterThan(15);
		expect(LOW_SUN_DEGREES).toBe(8);
		expect(Math.abs(skyAt(low) - 8)).toBeLessThan(0.5);
		expect(skyAt(low + 0.1)).toBeLessThan(skyAt(low));
	});

	it('have a high sun by day and none at night', () => {
		expect(skyAt(clockHour(scene, 'day'))).toBeGreaterThan(25);
		expect(skyAt(clockHour(scene, 'night'))).toBeLessThan(-18);
	});

	it('take a plain hour as it is', () => {
		expect(clockHour(scene, 19)).toBe(19);
	});
});

it('opens by day at the hour that the scene opens at', () => {
	const { stage } = staged('creek');
	stage.set('Morning');
	expect(clockHour('creek', 'day')).toBe(stage.hours);
	expect(stage.hours).toBe(HOURS.Morning);
	expect(clockHour('island', 'day')).toBe(MORNING);
});

it('takes the length of each route from its shots', () => {
	expect(routeLength('creek')).toBeCloseTo(97, 1);
	expect(routeLength('island')).toBeCloseTo(245.9, 1);
});
