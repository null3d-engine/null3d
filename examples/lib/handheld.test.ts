import { expect, test } from 'bun:test';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { type Cinematic, createCinematic, type Shot } from './cinematic';
import { sway } from './handheld';
import { OPENED_MESSAGE } from './progress';

const DEGREE = Math.PI / 180;
/** The seconds of a tour that the tests walk, and the frames a second. */
const TOUR = 300;
const RATE = 60;
/** The vertical field of view of a wide lens, in degrees. */
const FOV = 50;

/** A pose that looks along `direction` from a place off the origin, at a distance. */
const looking = (direction: readonly [number, number, number], distance: number) => {
	const length = Math.hypot(...direction) / distance;
	const [x, y, z] = direction;
	return new Float32Array([3, 2, 5, 3 + x / length, 2 + y / length, 5 + z / length]);
};

/** The unit way that a pose looks. */
const view = (pose: Float32Array): number[] => {
	const d = [0, 1, 2].map((c) => (pose[3 + c] as number) - (pose[c] as number));
	const length = Math.hypot(...d);
	return d.map((v) => v / length);
};

/** The angle between two unit vectors, in degrees. */
const apart = (a: readonly number[], b: readonly number[]) =>
	(2 * Math.asin(Math.hypot(...a.map((v, c) => v - (b[c] as number))) / 2)) / DEGREE;

test('the sway turns the view by a fraction of a degree and never quickly', () => {
	const still = view(looking([1, -0.3, -2], 40));
	let last = still;
	let most = 0;
	let fastest = 0;
	for (let k = 0; k <= TOUR * RATE; k++) {
		const pose = looking([1, -0.3, -2], 40);
		sway(pose, k / RATE, FOV);
		const now = view(pose);
		most = Math.max(most, apart(now, still));
		fastest = Math.max(fastest, apart(now, last) * RATE);
		last = now;
	}
	expect(most).toBeGreaterThan(0.1);
	expect(most).toBeLessThan(0.25);
	expect(fastest).toBeLessThan(0.4);
});

test('a long lens moves the picture no further than a normal one, and no share means no sway', () => {
	/** The furthest that the middle of the picture moves, in picture heights, through a lens. */
	const furthest = (millimeters: number, amount?: number) => {
		const half = 12 / millimeters;
		const still = view(looking([1, -0.3, -2], 40));
		let most = 0;
		for (let seconds = 0; seconds < TOUR; seconds += 0.1) {
			const pose = looking([1, -0.3, -2], 40);
			sway(pose, seconds, (2 * Math.atan(half)) / DEGREE, amount);
			most = Math.max(most, Math.tan(apart(view(pose), still) * DEGREE) / (2 * half));
		}
		return most;
	};
	const normal = furthest(50);
	expect(furthest(24)).toBeLessThan(normal);
	for (const long of [85, 135]) expect(furthest(long)).toBeCloseTo(normal, 5);
	expect(furthest(50, 0.5)).toBeCloseTo(normal / 2, 5);
	expect(furthest(50, 0)).toBe(0);
});

test('the sway keeps the camera in place and what it looks at in focus', () => {
	for (const distance of [0.4, 40, 900])
		for (let seconds = 0; seconds < 60; seconds += 0.7) {
			const pose = looking([-1, 0.8, 0.4], distance);
			const place = pose.slice(0, 3);
			sway(pose, seconds, FOV);
			expect(pose.slice(0, 3)).toEqual(place);
			const away = Math.hypot(
				...[0, 1, 2].map((c) => (pose[3 + c] as number) - (pose[c] as number)),
			);
			expect(Math.abs(away / distance - 1)).toBeLessThan(1e-3);
		}
});

test('the sway starts from the pose itself, and a view straight down stays whole', () => {
	const pose = looking([1, 0, 0], 10);
	const before = pose.slice();
	sway(pose, 0, FOV);
	expect(pose).toEqual(before);
	const down = looking([0, -1, 0], 10);
	sway(down, 20, FOV);
	expect(down.every(Number.isFinite)).toBe(true);
});

const SHOTS: readonly Shot[] = [
	{ position: [0, 5, 0], target: [0, 4, -40], seconds: 20 },
	{ position: [20, 5, 0], target: [0, 4, -40], seconds: 20 },
	{ position: [20, 5, 20], target: [0, 4, -40], seconds: 20 },
];

/** A camera on the route with a clock that the test moves, and the way it looks each frame. */
function tour(settings: {
	handheld?: boolean;
	held?: boolean;
	reducedMotion?: boolean;
	covered?: boolean;
}) {
	const time = { now: 0 };
	const listeners: ((type: string, value: unknown) => void)[] = [];
	const camera = new StandInCamera();
	const preferences = { reducedMotion: settings.reducedMotion ?? false };
	const target: [number, number, number] = [0, 0, 0];
	const film: Cinematic = createCinematic(
		{
			input: {
				wasPressed: () => false,
				isDown: () => false,
				pointer: { wheel: 0, pinch: 0, buttons: 0, x: 0, y: 0, locked: false, isTouch: false },
				touches: [],
			},
			time,
			page: {
				post: () => {},
				onMessage: (listener: (type: string, value: unknown) => void) => {
					listeners.push(listener);
					return () => {};
				},
			},
			data: { covered: settings.covered ?? false },
			engine: {
				held: settings.held ?? false,
				viewport: { width: 640, height: 360, pixelRatio: 1 },
			},
			preferences,
		} as never,
		camera as never,
		{ shots: SHOTS, target, handheld: settings.handheld ?? true },
	);
	const frames = (count: number, dt = 1 / RATE) => {
		for (let k = 0; k < count; k++) {
			time.now += dt;
			film.update(dt);
		}
	};
	const turn = () => {
		const out = [0, 0, 0, 1];
		camera.getRotation(out);
		return out;
	};
	/** Opens the loading overlay that covers the scene. */
	const open = () => {
		for (const listener of listeners) listener(OPENED_MESSAGE, undefined);
	};
	return { film, frames, open, preferences, target, turn };
}

test('Auto sways only where a scene asks, on a live page, for a visitor who takes motion', () => {
	const still = tour({ handheld: false });
	still.frames(600);
	for (const [settings, moves] of [
		[{}, true],
		[{ held: true }, false],
		[{ reducedMotion: true }, false],
	] as const) {
		const other = tour(settings);
		other.frames(600);
		expect(apart(other.turn(), still.turn()) > 1e-3).toBe(moves);
	}
	const changed = tour({});
	changed.frames(300);
	changed.preferences.reducedMotion = true;
	changed.frames(300);
	expect(apart(changed.turn(), still.turn())).toBeLessThan(1e-6);
});

test('a visitor who asks for less motion during the tour sees the sway fade, not a jump', () => {
	for (const seconds of [6, 9.4, 14]) {
		const film = tour({});
		const still = tour({ handheld: false });
		film.frames(seconds * RATE);
		still.frames(seconds * RATE);
		const away = () => apart(film.turn(), still.turn());
		for (const reducedMotion of [true, false]) {
			film.preferences.reducedMotion = reducedMotion;
			let last = away();
			for (let k = 0; k < 2 * RATE; k++) {
				film.frames(1);
				still.frames(1);
				expect(Math.abs(away() - last)).toBeLessThan(0.02);
				last = away();
			}
			expect(last < 1e-6).toBe(reducedMotion);
		}
	}
});

test('taking the camera from a swaying tour does not turn it, and the sway stops', () => {
	for (const seconds of [2, 7.3, 13]) {
		const { film, frames, turn } = tour({});
		frames(Math.round(seconds * RATE));
		const before = turn();
		film.select('Manual');
		frames(1);
		// The camera holds the view of its last frame, or the view one frame on.
		expect(apart(turn(), before)).toBeLessThan(0.1);
		const taken = turn();
		frames(120);
		expect(apart(turn(), taken)).toBeLessThan(1e-3);
	}
});

test('the view stands still under the loading overlay, and the sway starts when it opens', () => {
	const { frames, open, turn } = tour({ covered: true });
	const steady = tour({ handheld: false, covered: true });
	frames(1);
	const first = turn();
	frames(900);
	expect(apart(turn(), first)).toBe(0);
	steady.frames(901);
	open();
	steady.open();
	frames(2);
	steady.frames(2);
	expect(apart(turn(), steady.turn())).toBeLessThan(1e-3);
	frames(600);
	steady.frames(600);
	expect(apart(turn(), steady.turn())).toBeGreaterThan(1e-3);
});
