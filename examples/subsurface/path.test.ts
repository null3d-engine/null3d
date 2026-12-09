// The tea light's light casts shadows, and a point light inside a closed mesh that casts them
// lights nothing outside it: the room goes dark in the frame the light crosses the surface and
// lights again in the frame it leaves. These tests keep the light out of the jade knot, the soap
// egg and the candles: on the scripted loop, which still passes through the knot, and while the
// pointer leads the tea light anywhere over its area and the light glides back to its loop. The
// light must also reach every place that the pointer holds, or the nearest place outside the
// solids, at slow and fast frame rates, and a goal a hair inside a solid must not stall the frame.
// The pointer's easing runs through the shared helper's own step, as in the demo.
import { expect, test } from 'bun:test';
import { math, type Vec3Like, vec3 } from '@null3d/engine';
import { scaledBudget } from '../../tests/lib/run-budget';
import { IDLE, PointerEase } from '../lib/interact';
import {
	CANDLES,
	CLEARANCE,
	EGG,
	KNOT,
	knotCenterLine,
	POINTER_AREA,
	TEA_LIGHT_HEIGHT,
	TEA_LIGHT_RADIUS,
	TeaLightGuard,
	teaLightPath,
} from './candles';

/** The loop's length in seconds. */
const LOOP = 8 * Math.PI;
/** How close to the knot's center the loop passes, in meters, so that it goes through the knot. */
const THROUGH = 0.02;
/** The demo's frame step, in seconds. */
const FRAME = 1 / 60;
/** Frame steps from a slow display to a fast one, in seconds. */
const FRAMES = [1 / 24, 1 / 60, 1 / 144];
/** The scene times at which the pointer takes the tea light: just before the knot, and the egg. */
const STARTS = [8.6, 14.6];
/** The spacing of the pointed places over the pointer's area, in meters. */
const SPACING = 0.02;
/**
 * The fastest that the light may move beyond its goal's own move, in meters per second: its
 * catch-up after a solid held it.
 */
const GLIDE = 0.6;
/** How long the pointer holds a place, in seconds, and how near the light must then be, in meters. */
const HOLD = 3;
const REACH = 0.002;
/** The spacing of the places that find the free place nearest to a pointed place, in meters. */
const FINE = 0.001;
/**
 * The budget of a test that leads the light from every place of the grid, in milliseconds: a few
 * seconds on a loaded machine, more than Bun's default allows.
 */
const GRID_MS = scaledBudget(20_000);

const LINE = knotCenterLine();
/** One guard for every run: a jump in scene time starts it again from the loop, as in the demo. */
const GUARD = new TeaLightGuard();

const U = vec3.create();
const V = vec3.create();
const P = vec3.create();

/** The distance from a point to the segment from `a` to `b`. */
function segmentDistance(p: Vec3Like, a: Vec3Like, b: Vec3Like): number {
	vec3.sub(U, b, a);
	vec3.sub(V, p, a);
	const along = math.clamp(vec3.dot(V, U) / vec3.squaredLength(U), 0, 1);
	return vec3.distance(p, vec3.scaleAndAdd(U, a, U, along));
}

/**
 * How far the light at `x`, `z` is outside the jade, the soap and the candles, each less its own
 * margin, so that a negative number breaks a margin.
 */
function room(x: number, z: number): { knot: number; egg: number; candle: number } {
	const p = vec3.set(P, x, TEA_LIGHT_HEIGHT, z);
	let knot = Number.POSITIVE_INFINITY;
	if (vec3.distance(p, KNOT.position) < 0.15)
		for (let i = 1; i < LINE.length; i++)
			knot = Math.min(knot, segmentDistance(p, LINE[i - 1] as Vec3Like, LINE[i] as Vec3Like));
	// The egg's distance in its own unstretched space, scaled by its smallest radius: never more
	// than the true distance.
	const [ex, ey, ez] = EGG.position;
	const r = EGG.radius;
	const egg =
		(Math.hypot((x - ex) / r, (TEA_LIGHT_HEIGHT - ey) / (r * EGG.stretch), (z - ez) / r) - 1) * r;
	let candle = Number.POSITIVE_INFINITY;
	for (const [cx, cz, , radius] of CANDLES)
		candle = Math.min(candle, Math.hypot(x - cx, z - cz) - radius);
	return {
		knot: knot - KNOT.tube - CLEARANCE,
		egg: egg - CLEARANCE,
		candle: candle - TEA_LIGHT_RADIUS,
	};
}

/** The least of the three margins at `x`, `z`. */
function margin(x: number, z: number): number {
	const { knot, egg, candle } = room(x, z);
	return Math.min(knot, egg, candle);
}

test("the tea light's loop threads the jade knot and passes the soap egg without its light entering either", () => {
	const [kx, ky, kz] = KNOT.position;
	const at = vec3.create();
	let knot = Number.POSITIVE_INFINITY;
	let egg = Number.POSITIVE_INFINITY;
	let nearest = Number.POSITIVE_INFINITY;
	for (let t = 0; t < LOOP; t += 1 / 120) {
		teaLightPath(t, at);
		const gaps = room(at[0], at[2]);
		knot = Math.min(knot, gaps.knot);
		egg = Math.min(egg, gaps.egg);
		nearest = Math.min(nearest, Math.hypot(at[0] - kx, TEA_LIGHT_HEIGHT - ky, at[2] - kz));
	}
	expect(knot).toBeGreaterThan(0);
	expect(egg).toBeGreaterThan(0);
	expect(nearest).toBeLessThan(THROUGH);
});

/**
 * Runs the demo's pointer steering from scene time `t0` for `seconds` in frames of `frame` seconds,
 * the pointer at `pointed(i)` in frame `i`, or still when that gives nothing. Returns the worst
 * margin, the fastest move of the light beyond its goal's own move, how far the light ends from its
 * loop, and where it ends.
 */
function lead(
	t0: number,
	seconds: number,
	frame: number,
	pointed: (i: number) => readonly [number, number] | null,
) {
	const ease = new PointerEase();
	const scripted = vec3.create();
	const goal = vec3.create();
	const hit = vec3.create();
	const light = vec3.create();
	const before = vec3.create();
	const goalBefore = vec3.create();
	let worst = Number.POSITIVE_INFINITY;
	let jump = 0;
	const frames = Math.round(seconds / frame);
	for (let i = 0; i < frames; i++) {
		const t = t0 + i * frame;
		const at = pointed(i);
		if (at) vec3.set(hit, at[0], 0, at[1]);
		ease.step(hit, at !== null, frame);
		ease.steer(vec3.copy(goal, teaLightPath(t, scripted)));
		vec3.copy(before, light);
		GUARD.follow(vec3.copy(light, goal), scripted, t);
		worst = Math.min(worst, margin(light[0], light[2]));
		if (i > 0)
			jump = Math.max(jump, vec3.distance(light, before) - vec3.distance(goal, goalBefore));
		vec3.copy(goalBefore, goal);
	}
	return { worst, jump: jump / frame, off: vec3.distance(light, scripted), light };
}

/** The pointed places over the pointer's whole area, `SPACING` apart. */
function pointerArea(): [number, number][] {
	const [x0, , z0, x1, , z1] = POINTER_AREA;
	const places: [number, number][] = [];
	for (let x = x0; x <= x1 + 1e-9; x += SPACING)
		for (let z = z0; z <= z1 + 1e-9; z += SPACING) places.push([x, z]);
	return places;
}

/**
 * For each pointed place, how far the nearest place outside the solids lies from it: 0 for a free
 * place. It searches places `FINE` apart, in rings of growing size.
 */
function freeDistances(places: [number, number][]): number[] {
	return places.map(([x, z]) => {
		if (margin(x, z) >= 0) return 0;
		let nearest = Number.POSITIVE_INFINITY;
		for (let r = 1; r * FINE < nearest + FINE; r++)
			for (let j = -r; j <= r; j++)
				for (let i = -r; i <= r; i += Math.abs(j) === r ? 1 : 2 * r) {
					const distance = Math.hypot(i, j) * FINE;
					if (distance < nearest && margin(x + i * FINE, z + j * FINE) >= 0) nearest = distance;
				}
		return nearest;
	});
}

/** The pointed places over the pointer's area, and how far each lies from the nearest free place. */
const PLACES = pointerArea();
const FREE = freeDistances(PLACES);

for (const frame of FRAMES)
	test(
		`the pointer leads the tea light to every place over the table, or as near as the solids allow, at ${Math.round(1 / frame)} frames a second`,
		() => {
			let worst = Number.POSITIVE_INFINITY;
			let jump = 0;
			const short: string[] = [];
			for (const t0 of STARTS)
				PLACES.forEach((place, k) => {
					// The pointer hovers over the place for the whole run.
					const run = lead(t0, HOLD, frame, () => place);
					worst = Math.min(worst, run.worst);
					jump = Math.max(jump, run.jump);
					const gap =
						Math.hypot(run.light[0] - place[0], run.light[2] - place[1]) - (FREE[k] as number);
					if (gap > REACH)
						short.push(`${place[0].toFixed(2)}, ${place[1].toFixed(2)} from ${t0} s: ${gap}`);
				});
			expect(short).toEqual([]);
			expect(worst).toBeGreaterThan(-1e-6);
			expect(jump).toBeLessThan(GLIDE);
		},
		GRID_MS,
	);

test(
	'the tea light glides back to its loop when the pointer rests, and never enters a solid on the way',
	() => {
		let worst = Number.POSITIVE_INFINITY;
		let jump = 0;
		let off = 0;
		for (const t0 of STARTS)
			for (const place of pointerArea()) {
				// One hover, then the pointer rests: the light glides to the place and, once the pointer
				// has rested for the idle time, back to its loop.
				const run = lead(t0, IDLE + 4, FRAME, (i) => (i === 0 ? place : null));
				worst = Math.min(worst, run.worst);
				jump = Math.max(jump, run.jump);
				off = Math.max(off, run.off);
			}
		expect(worst).toBeGreaterThan(-1e-6);
		expect(jump).toBeLessThan(GLIDE);
		expect(off).toBeLessThan(1e-6);
	},
	GRID_MS,
);

test('a pointer that sweeps across the table never takes the light into a solid, nor makes it jump', () => {
	const [x0, , z0, x1, , z1] = POINTER_AREA;
	const sweep = 1.5;
	const frames = Math.round(sweep / FRAME);
	let worst = Number.POSITIVE_INFINITY;
	let jump = 0;
	let off = 0;
	for (const t0 of STARTS)
		for (let z = z0; z <= z1 + 1e-9; z += 0.01)
			for (const [from, to] of [
				[x0, x1],
				[x1, x0],
			] as const) {
				// The pointer rests at one side for a second, sweeps across, then rests until the light
				// is back on its loop.
				const settle = Math.round(1 / FRAME);
				const run = lead(t0, 1 + sweep + IDLE + 4, FRAME, (i) => {
					const k = math.clamp((i - settle) / frames, 0, 1);
					return i <= settle + frames ? [from + (to - from) * k, z] : null;
				});
				worst = Math.min(worst, run.worst);
				jump = Math.max(jump, run.jump);
				off = Math.max(off, run.off);
			}
	expect(worst).toBeGreaterThan(-1e-6);
	expect(jump).toBeLessThan(GLIDE);
	expect(off).toBeLessThan(1e-6);
});

/** How far inside a solid's surface the goals of the next test lie, in meters. */
const HAIR = 1e-9;
/** The longest that one frame of the guard may take, in milliseconds, at an idle machine's load. */
const FRAME_MS = 50;

/**
 * The place `HAIR` inside a solid, on the line from the loop's start toward `tx`, `tz`: where `gap`,
 * the place's distance outside the solid, first falls to minus `HAIR`. It walks the line in short
 * steps to the surface, then halves the last step.
 */
function hairInside(gap: (x: number, z: number) => number, tx: number, tz: number): Vec3Like {
	const start = teaLightPath(0, vec3.create());
	const sx = start[0];
	const sz = start[2];
	const length = Math.hypot(tx - sx, tz - sz);
	const dx = (tx - sx) / length;
	const dz = (tz - sz) / length;
	const beyond = (s: number) => gap(sx + dx * s, sz + dz * s) + HAIR;
	let near = 0;
	let far = 0;
	while (beyond(far) > 0) {
		near = far;
		far += 1e-4;
	}
	for (let k = 0; k < 100; k++) {
		const half = (near + far) / 2;
		if (beyond(half) > 0) near = half;
		else far = half;
	}
	return vec3.set(vec3.create(), sx + dx * far, 0, sz + dz * far);
}

test('a goal a hair inside a solid takes the guard a moment, not seconds of creeping along its surface', () => {
	const [ex, , ez] = EGG.position;
	const goals: [string, Vec3Like][] = [
		// The guard holds the egg in an upright tube of its radius and the margin.
		['the soap', hairInside((x, z) => Math.hypot(x - ex, z - ez) - EGG.radius - CLEARANCE, ex, ez)],
		['the jade', hairInside((x, z) => room(x, z).knot, KNOT.position[0], KNOT.position[2])],
		...CANDLES.map(([cx, cz, , radius], k): [string, Vec3Like] => [
			`candle ${k}`,
			hairInside((x, z) => Math.hypot(x - cx, z - cz) - radius - TEA_LIGHT_RADIUS, cx, cz),
		]),
	];
	const limit = scaledBudget(FRAME_MS);
	const slow: string[] = [];
	for (const [name, goal] of goals) {
		// No other solid holds the goal deeper.
		expect(margin(goal[0], goal[2])).toBeGreaterThan(-2 * HAIR);
		const scripted = teaLightPath(0, vec3.create());
		// The fastest of a few tries, each with a guard of its own, so that a pause of the process
		// counts only when every try meets one.
		let fastest = Number.POSITIVE_INFINITY;
		for (let attempt = 0; attempt < 3 && fastest > limit; attempt++) {
			const guard = new TeaLightGuard();
			const light = vec3.copy(vec3.create(), goal);
			const start = performance.now();
			guard.follow(light, scripted, 0);
			fastest = Math.min(fastest, performance.now() - start);
			expect(margin(light[0], light[2])).toBeGreaterThan(-1e-6);
		}
		if (fastest > limit) slow.push(`${name}: ${fastest.toFixed(1)} ms`);
	}
	expect(slow).toEqual([]);
});

/** How many rays from each solid's axis find goals on its edge. */
const RAYS = 64;

/** The guard's own test of whether a solid, grown by a margin, holds the light at a place. */
type InsideTest = { inside(x: number, z: number, margin: number): boolean };

test('the light reaches a goal on the very edge of a solid, where the guard counts it free', () => {
	const guard = new TeaLightGuard();
	const probe = guard as unknown as InsideTest;
	const [ex, , ez] = EGG.position;
	const solids: [string, number, number, number][] = [
		['the soap', ex, ez, EGG.radius + CLEARANCE],
		...CANDLES.map(([cx, cz, , radius], k): [string, number, number, number] => [
			`candle ${k}`,
			cx,
			cz,
			radius + TEA_LIGHT_RADIUS,
		]),
	];
	const goal = vec3.create();
	const from = vec3.create();
	const missed: string[] = [];
	let time = 0;
	for (const [name, cx, cz, r] of solids)
		for (let k = 0; k < RAYS; k++) {
			const ux = Math.cos((k / RAYS) * 2 * Math.PI);
			const uz = Math.sin((k / RAYS) * 2 * Math.PI);
			// The furthest place in along the ray that the guard still counts free, found by halving
			// down to adjacent numbers.
			let held = r * 0.99;
			let free = r * 1.01;
			for (let i = 0; i < 200; i++) {
				const half = (held + free) / 2;
				if (half === held || half === free) break;
				if (probe.inside(cx + ux * half, cz + uz * half, 0)) held = half;
				else free = half;
			}
			const gx = cx + ux * free;
			const gz = cz + uz * free;
			if (margin(gx, gz) < -1e-6) continue;
			// The goal glides in from a few centimeters out, then holds still.
			vec3.set(from, cx + ux * (free + 0.03), 0, cz + uz * (free + 0.03));
			time += 100;
			for (let f = 0; f <= 40; f++) {
				const s = Math.min(1, f / 30);
				vec3.set(goal, from[0] + (gx - from[0]) * s, 0, from[2] + (gz - from[2]) * s);
				guard.follow(goal, from, time + f / 60);
			}
			if (goal[0] !== gx || goal[2] !== gz)
				missed.push(`${name} at ${k}: ${Math.hypot(goal[0] - gx, goal[2] - gz)} m off`);
		}
	expect(missed).toEqual([]);
});
