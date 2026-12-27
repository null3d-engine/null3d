// Taking the camera halts the route at once: when the user takes over at any moment of the route,
// the camera holds the route's pose that moment, from the first frame and with no drift afterwards,
// and never jumps to a shot of its own ([D-170](../../.dev/decisions/D-170-showcase-camera.md),
// owner's ruling).
import { expect, test } from 'bun:test';
import { quat, vec3 } from '@null3d/engine';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { SHOTS } from '../showcase/island/sketch';
import { type Cinematic, createCinematic, routeShots, routeStart } from './cinematic';
import { type CoveredData, OPENED_MESSAGE } from './progress';

/** How far the camera may move at the switch, and over the frames after it, in meters. */
const EPSILON = 1e-3;

/** A context with no input, a still scene and a clock the test moves. */
function stub(data?: CoveredData) {
	const time = { now: 0 };
	const pointer = {
		x: 0,
		y: 0,
		ndcX: 0,
		ndcY: 0,
		buttons: 0,
		dragDx: 0,
		dragDy: 0,
		wheel: 0,
		pinch: 0,
		locked: false,
		isTouch: false,
	};
	const input = {
		wasPressed: () => false,
		isDown: () => false,
		pointer,
		touches: [] as unknown[],
	};
	const handlers: ((type: string, data: unknown) => void)[] = [];
	return {
		time,
		pointer,
		/** Sends the sketch a message, as the page does. */
		send: (type: string) => {
			for (const handler of handlers) handler(type, null);
		},
		context: {
			data,
			input,
			time,
			page: {
				post: () => {},
				onMessage: (handler: (type: string, data: unknown) => void) => {
					handlers.push(handler);
					return () => {};
				},
			},
			engine: { viewport: { width: 640, height: 360, pixelRatio: 1 } },
			scene: { raycast: () => false },
		},
	} as never as {
		time: { now: number };
		pointer: { buttons: number; dragDx: number; dragDy: number };
		send: (type: string) => void;
		context: never;
	};
}

/** Runs the cinematic for a stretch of time, in fixed frame steps, with the clock advanced. */
function run(seconds: number, cinematic: Cinematic, time: { now: number }, frames = 60): void {
	const step = seconds / frames;
	for (let k = 0; k < frames; k++) {
		time.now += step;
		cinematic.update(step);
	}
}

/** How far the camera moved between two poses. */
const moved = (a: number[], b: number[]) =>
	Math.hypot(
		(a[0] as number) - (b[0] as number),
		(a[1] as number) - (b[1] as number),
		(a[2] as number) - (b[2] as number),
	);

test('taking over halts the route at once, with no drift', () => {
	for (const at of [0, 1, 3, 6, 12]) {
		const { context, time } = stub();
		const camera = new StandInCamera();
		const target: [number, number, number] = [0, 1.4, 0];
		const cinematic = createCinematic(context, camera as never, {
			shots: SHOTS,
			target,
			speed: 420,
		});
		// Run the route to the moment of the takeover, and remember where it put the camera.
		time.now = 0;
		run(at, cinematic, time);
		const before = [...camera.stored];
		cinematic.select('Manual');
		// The first frame after the switch holds the route's pose: no ease, no drift.
		cinematic.update(1 / 60);
		const first = [...camera.stored];
		expect(
			moved(first, before),
			`the camera moved ${moved(first, before).toFixed(4)} m at the switch at ${at} s`,
		).toBeLessThan(EPSILON);
		// And it stays there with no input: the route's motion has stopped for good.
		run(1, cinematic, time);
		const later = [...camera.stored];
		expect(
			moved(later, first),
			`the camera drifted ${moved(later, first).toFixed(4)} m after taking over at ${at} s`,
		).toBeLessThan(EPSILON);
		// The pose it holds is the route's own, not a shot of its own accord.
		const pose = vec3.create();
		camera.getPosition(pose);
		expect(Math.hypot(pose[0] as number, pose[1] as number, pose[2] as number)).toBeGreaterThan(5);
		// The rotation is a unit quaternion, so a look-at happened.
		const q = quat.create();
		camera.getRotation(q);
		expect(Math.hypot(q[0] as number, q[1] as number, q[2] as number, q[3] as number)).toBeCloseTo(
			1,
			3,
		);
	}
});

test('a still route holds its start, and the user may take the camera from it', () => {
	const { context, time } = stub();
	const camera = new StandInCamera();
	const cinematic = createCinematic(context, camera as never, {
		shots: SHOTS,
		target: [0, 1.4, 0],
		start: 5,
		still: true,
	});
	cinematic.update(1 / 60);
	const first = [...camera.stored];
	run(20, cinematic, time);
	expect(moved([...camera.stored], first)).toBeLessThan(EPSILON);
	cinematic.select('Manual');
	run(1, cinematic, time);
	expect(cinematic.mode).toBe('manual');
	expect(moved([...camera.stored], first)).toBeLessThan(EPSILON);
});

test('the route stands at its first view under the loading overlay, and starts as it opens', () => {
	for (const start of [0, 9]) {
		const make = (data?: CoveredData) => {
			const { context, time, send } = stub(data);
			const camera = new StandInCamera();
			const cinematic = createCinematic(context, camera as never, {
				shots: SHOTS,
				target: [0, 1.4, 0],
				start,
			});
			return { camera, cinematic, time, send };
		};
		const fresh = make();
		const covered = make({ covered: true });
		covered.cinematic.update(0);
		const first = [...covered.camera.stored];
		run(7, covered.cinematic, covered.time);
		expect(moved([...covered.camera.stored], first)).toBeLessThan(EPSILON);
		covered.send(OPENED_MESSAGE);
		covered.cinematic.update(0);
		expect(moved([...covered.camera.stored], first)).toBeLessThan(EPSILON);
		run(2, fresh.cinematic, fresh.time);
		run(2, covered.cinematic, covered.time);
		expect(moved([...covered.camera.stored], [...fresh.camera.stored])).toBeLessThan(EPSILON);
	}
});

test("the route's clock stands under the overlay and runs in both modes after it opens", () => {
	const { context, time, send } = stub({ covered: true });
	const cinematic = createCinematic(context, new StandInCamera() as never, {
		shots: SHOTS,
		target: [0, 1.4, 0],
	});
	run(5, cinematic, time);
	expect(cinematic.clock).toBe(0);
	send(OPENED_MESSAGE);
	run(2, cinematic, time);
	expect(cinematic.clock).toBeCloseTo(2, 3);
	cinematic.select('Manual');
	run(2, cinematic, time);
	expect(cinematic.clock).toBeCloseTo(4, 3);
});

test('a point of the route picked under the loading overlay is where the route starts', () => {
	const { context, time, send } = stub({ covered: true });
	const camera = new StandInCamera();
	const cinematic = createCinematic(context, camera as never, {
		shots: SHOTS,
		target: [0, 1.4, 0],
	});
	run(4, cinematic, time);
	cinematic.select('12');
	const picked = [...camera.stored];
	run(3, cinematic, time);
	send(OPENED_MESSAGE);
	cinematic.update(0);
	expect(moved([...camera.stored], picked)).toBeLessThan(EPSILON);
});

test('the overlay leaves a camera that the user took where it is', () => {
	const { context, time, send } = stub({ covered: true });
	const camera = new StandInCamera();
	const cinematic = createCinematic(context, camera as never, {
		shots: SHOTS,
		target: [0, 1.4, 0],
	});
	run(7, cinematic, time);
	cinematic.select('Manual');
	run(1, cinematic, time);
	const held = [...camera.stored];
	send(OPENED_MESSAGE);
	run(1, cinematic, time);
	expect(moved([...camera.stored], held)).toBeLessThan(EPSILON);
});

test('a fling that damping still carries never resumes after a switch', () => {
	const { context, time, pointer } = stub();
	const camera = new StandInCamera();
	const target: [number, number, number] = [0, 1.4, 0];
	const cinematic = createCinematic(context, camera as never, { shots: SHOTS, target, speed: 420 });
	run(2, cinematic, time);
	cinematic.select('Manual');
	// A fling: a press, a drag and a release, whose damped motion the controls carry over the frames
	// that follow.
	pointer.buttons = 1;
	cinematic.update(1 / 60);
	pointer.dragDx = 60;
	cinematic.update(1 / 60);
	pointer.dragDx = 0;
	pointer.buttons = 0;
	cinematic.update(1 / 60);
	const flung = [...camera.stored];
	run(0.2, cinematic, time);
	expect(moved([...camera.stored], flung)).toBeGreaterThan(0.01);
	// Auto takes the camera: the route glides onto it. Taking it back must find a camera at rest.
	cinematic.select('Auto');
	run(0.5, cinematic, time);
	cinematic.select('Manual');
	run(1 / 60, cinematic, time);
	const held = [...camera.stored];
	run(1, cinematic, time);
	expect(
		moved([...camera.stored], held),
		`the fling resumed: the camera drifted ${moved([...camera.stored], held).toFixed(4)} m`,
	).toBeLessThan(EPSILON);
});

test('a takeover during the glide back to Auto keeps the camera where it is', () => {
	const { context, time, pointer } = stub();
	const camera = new StandInCamera();
	const target: [number, number, number] = [0, 1.4, 0];
	const cinematic = createCinematic(context, camera as never, { shots: SHOTS, target, speed: 420 });
	run(2, cinematic, time);
	cinematic.select('Manual');
	// Move the camera well away from the route's pose, so the glide has a long way to go.
	pointer.buttons = 1;
	cinematic.update(1 / 60);
	for (let k = 0; k < 6; k++) {
		pointer.dragDx = 80;
		cinematic.update(1 / 60);
		pointer.dragDx = 0;
		cinematic.update(1 / 60);
	}
	pointer.buttons = 0;
	cinematic.update(1 / 60);
	cinematic.select('Auto');
	// Mid-glide: the camera is between the user's pose and the route's, not on the route.
	run(0.25, cinematic, time);
	const mid = [...camera.stored];
	cinematic.select('Manual');
	cinematic.update(1 / 60);
	const held = [...camera.stored];
	expect(
		moved(held, mid),
		`the camera jumped ${moved(held, mid).toFixed(4)} m at the takeover`,
	).toBeLessThan(EPSILON);
});

test('a route that starts at a set time plays on from there, as the whole route does', () => {
	const at = 150;
	const play = (start: number | undefined, from: number, seconds: number) => {
		const { context, time } = stub();
		const camera = new StandInCamera();
		const cinematic = createCinematic(context, camera as never, {
			shots: SHOTS,
			target: [0, 1.4, 0],
			speed: 420,
			start,
		});
		time.now = from;
		cinematic.update(0);
		run(seconds, cinematic, time);
		return [...camera.stored];
	};
	// The camera that starts at the set time stands where the whole route stands at that time, and
	// keeps doing so as it plays on.
	expect(moved(play(at, 0, 0.5), play(undefined, at, 0.5))).toBeLessThan(EPSILON);
	expect(moved(play(at, 0, 4), play(undefined, at, 4))).toBeLessThan(EPSILON);
});

test('the address gives the route its start time, and an unreadable time starts at 0', () => {
	const of = (search: string) => routeStart(new URLSearchParams(search));
	expect(of('at=126.5')).toBe(126.5);
	expect(of('')).toBe(0);
	expect(of('at=-3')).toBe(0);
	expect(of('at=soon')).toBe(0);
});

test('the address gives the route its own shots, and an unreadable list keeps the demo’s', () => {
	const of = (search: string) => routeShots(new URLSearchParams(search), SHOTS);
	expect(of('route=0,5,9,0,1,0,2;4,5,-6.5,0,1,0,3,1')).toEqual([
		{ position: [0, 5, 9], target: [0, 1, 0], seconds: 2 },
		{ position: [4, 5, -6.5], target: [0, 1, 0], seconds: 3, through: true },
	]);
	for (const search of ['', 'route=', 'route=1,2,3', 'route=0,5,9,0,1,0,2;4,5,here,0,1,0,3'])
		expect(of(search)).toBe(SHOTS);
});

test('the route slider moves the Auto camera to its time, and the route plays on from there', () => {
	const at = 150;
	const play = (slide: boolean) => {
		const { context, time } = stub();
		const camera = new StandInCamera();
		const cinematic = createCinematic(context, camera as never, {
			shots: SHOTS,
			target: [0, 1.4, 0],
			speed: 420,
			// The clock stands at 7 s when the slider moves, so the route that starts there reads 7 s less.
			start: slide ? 0 : at - 7,
		});
		time.now = 7;
		cinematic.update(0);
		if (slide) cinematic.select(String(at));
		run(3, cinematic, time);
		return [...camera.stored];
	};
	expect(moved(play(true), play(false))).toBeLessThan(EPSILON);
});

test('the route slider shows in Auto only, and follows the camera along the route', () => {
	const { context, time } = stub();
	const posted: { groups: { name: string; slider?: { value: number; readout?: string } }[] }[] = [];
	(context as unknown as { page: { post: (name: string, data: unknown) => void } }).page.post = (
		name,
		data,
	) => {
		if (name === 'hud') posted.push(data as (typeof posted)[number]);
	};
	const cinematic = createCinematic(context, new StandInCamera() as never, {
		shots: SHOTS,
		target: [0, 1.4, 0],
		speed: 420,
	});
	const slider = () => posted.at(-1)?.groups.find((group) => group.name === 'camera')?.slider;
	cinematic.update(0);
	run(2, cinematic, time);
	expect(slider()?.value).toBeCloseTo(2, 0);
	expect(slider()?.readout).toBe('0:02');
	cinematic.select('Manual');
	expect(slider()).toBeUndefined();
});
