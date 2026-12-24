// The Auto camera flies its route exactly: whatever stands in its way, moves through it or joins the
// scene late, the pose at a time of the film is the route's own, so every run shows the same film
// ([D-170](../../.dev/decisions/D-170-showcase-camera.md)). A return from Manual ends on the route in
// the glide's own time.
import { expect, test } from 'bun:test';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { createCinematic, routePosition, routeTimeline, type Shot } from './cinematic';

/** How far a pose may lie from the route's own, in meters. */
const EPSILON = 1e-3;

/** A route that flies along +x through a few hundred meters. */
const SHOTS: readonly Shot[] = [
	{ position: [0, 5, 0], target: [400, 5, 0], seconds: 20 },
	{ position: [200, 5, 0], target: [400, 5, 0], seconds: 20 },
	{ position: [400, 5, 0], target: [401, 5, 0], seconds: 20 },
];
const ROUTE = routeTimeline(SHOTS);

/** How far along x the route's camera stands at a time. */
const routeX = (now: number): number => {
	const own = new Float32Array(6);
	routePosition(ROUTE, now, own);
	return own[0] as number;
};

/** Where a wall that faces the camera stands along x at a time, or nothing while there is none. */
type Wall = (now: number) => number | undefined;

/** A film over a scene whose only solid is a wall, which the scene's raycast answers with. */
function film(wall: Wall) {
	const time = { now: 0 };
	const context = {
		input: {
			wasPressed: () => false,
			isDown: () => false,
			pointer: { wheel: 0, pinch: 0, buttons: 0, x: 0, y: 0, locked: false, isTouch: false },
			touches: [] as unknown[],
		},
		time,
		page: { post: () => {}, onMessage: () => () => {} },
		engine: { viewport: { width: 640, height: 360, pixelRatio: 1 } },
		scene: {
			raycast(origin: number[], direction: number[], _: unknown, hit: { distance: number }) {
				const x = wall(time.now);
				if (x === undefined || (direction[0] as number) <= 0) return false;
				hit.distance = (x - (origin[0] as number)) / (direction[0] as number);
				return hit.distance >= 0;
			},
		},
	};
	const camera = new StandInCamera();
	const cinematic = createCinematic(context as never, camera as never, {
		shots: SHOTS,
		target: [0, 5, 0],
	});
	/** Plays one frame, and gives the camera's distance from the route's own place at that time. */
	const step = (dt: number): number => {
		time.now += dt;
		cinematic.update(dt);
		const own = new Float32Array(6);
		routePosition(ROUTE, time.now, own);
		return Math.hypot(...[0, 1, 2].map((c) => (camera.stored[c] as number) - (own[c] as number)));
	};
	return { camera, cinematic, step, time };
}

const WALLS: readonly (readonly [string, Wall])[] = [
	['a wall across the route', () => 50],
	['a wall that comes toward the camera', (now) => 90 - 2 * now],
	['a wall that appears just ahead of the camera', (now) => (now > 6 ? routeX(6) + 5 : undefined)],
];
for (const [name, wall] of WALLS)
	test(`${name} never moves the camera off its route`, () => {
		const { step, time } = film(wall);
		while (time.now < 40) expect(step(1 / 60), `at ${time.now.toFixed(2)} s`).toBeLessThan(EPSILON);
	});

test('the pose at a time of the film is the same at any frame rate', () => {
	const at = 30;
	const places = [[1 / 60], [1 / 24], [0.004, 0.05, 0.3]].map((steps) => {
		const { camera, step, time } = film(() => 50);
		for (let k = 0; time.now < at - 0.5; k++) step(steps[k % steps.length] as number);
		step(at - time.now);
		return [...camera.stored];
	});
	expect(Math.abs((places[0]?.[0] as number) - routeX(at))).toBeLessThan(EPSILON);
	for (const place of places)
		for (let c = 0; c < 3; c++)
			expect(Math.abs((place[c] as number) - (places[0]?.[c] as number))).toBeLessThan(EPSILON);
});

test('a return from Manual goes to the nearest place of the route, far from where it began', () => {
	const { camera, cinematic, time } = film(() => undefined);
	const frame = () => {
		time.now += 1 / 60;
		cinematic.update(1 / 60);
	};
	while (time.now < 30) frame();
	const taken = camera.stored[0] as number;
	expect(taken).toBeGreaterThan(200);
	cinematic.select('Manual');
	cinematic.select('Auto');
	const back = time.now + 1.6;
	while (time.now < back) {
		frame();
		expect(camera.stored[0] as number).toBeGreaterThan(taken - 5);
	}
	expect(Math.abs((camera.stored[0] as number) - taken)).toBeLessThan(40);
});

test('a return from Manual ends on the route in the glide’s time, with a wall in between', () => {
	const { camera, cinematic, time } = film(() => 50);
	const frame = () => {
		time.now += 1 / 60;
		cinematic.update(1 / 60);
	};
	while (time.now < 5) frame();
	cinematic.select('Manual');
	camera.setPosition(20, 40, 60);
	cinematic.select('Auto');
	const back = time.now + 1.6;
	while (time.now < back) frame();
	const before = [...camera.stored];
	// The route's nearest place to the camera: its height and side are the route's again.
	expect(Math.abs((before[1] as number) - 5)).toBeLessThan(EPSILON);
	expect(Math.abs(before[2] as number)).toBeLessThan(EPSILON);
	// It flies on along the route from there.
	for (let k = 0; k < 60; k++) frame();
	expect(camera.stored[0] as number).toBeGreaterThan((before[0] as number) + 1);
});
