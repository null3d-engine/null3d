// The tea light's light casts shadows, and a point light inside a closed mesh that casts them
// lights nothing outside it: the room goes dark in the frame the light crosses the surface and
// lights again in the frame it leaves. These tests keep the light out of the jade knot, the soap
// egg and the candles: on the scripted loop, which still passes through the knot, and while the
// pointer leads the tea light anywhere over its area and the light glides back to its loop. The
// pointer's easing is the demo's own, from the shared pointer helper.
import { expect, test } from 'bun:test';
import { math, type Vec3Like, vec3 } from '@null3d/engine';
import { EASE, FOLLOW, IDLE } from '../lib/interact';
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
/** The scene times at which the pointer takes the tea light: just before the knot, and the egg. */
const STARTS = [8.6, 14.6];
/** The spacing of the pointed places over the pointer's area, in meters. */
const SPACING = 0.02;
/** The most that a frame may move the light beyond its goal's own move, in meters: its catch-up. */
const GLIDE = 0.01;

const LINE = knotCenterLine();

const U = vec3.create();
const V = vec3.create();

/** The distance from a point to the segment from `a` to `b`. */
function segmentDistance(p: Vec3Like, a: Vec3Like, b: Vec3Like): number {
	vec3.sub(U, b, a);
	vec3.sub(V, p, a);
	const along = math.clamp(vec3.dot(V, U) / vec3.squaredLength(U), 0, 1);
	return vec3.distance(p, vec3.scaleAndAdd(U, a, U, along));
}

/**
 * How far the light at `x`, `z` is outside the jade, the soap and the candles: the least of the
 * three, each less its own margin, so that a negative number breaks a margin.
 */
const P = vec3.create();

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
 * Runs the demo's pointer steering from scene time `t0` for `seconds`, the pointer at `pointed(i)`
 * in frame `i`, or still when that gives nothing. Returns the worst margin, the largest move of the
 * light beyond its goal's own move, and how far the light ends from its loop.
 */
function lead(t0: number, seconds: number, pointed: (frame: number) => [number, number] | null) {
	const guard = new TeaLightGuard();
	const scripted = vec3.create();
	const goal = vec3.create();
	const point = vec3.create();
	const hit = vec3.create();
	const light = vec3.create();
	const before = vec3.create();
	const goalBefore = vec3.create();
	let steering = 0;
	let idle = IDLE;
	let worst = Number.POSITIVE_INFINITY;
	let jump = 0;
	const frames = Math.round(seconds / FRAME);
	for (let i = 0; i < frames; i++) {
		const t = t0 + i * FRAME;
		const at = pointed(i);
		if (at) {
			vec3.set(hit, at[0], 0, at[1]);
			if (steering < 0.01) vec3.copy(point, hit);
			idle = 0;
		} else idle += FRAME;
		vec3.lerp(point, point, hit, 1 - Math.exp(-FOLLOW * FRAME));
		const target = idle < IDLE ? 1 : 0;
		steering = math.damp(steering, target, EASE, FRAME);
		if (target === 0 && steering < 0.001) steering = 0;
		vec3.lerp(goal, teaLightPath(t, scripted), point, steering);
		vec3.copy(before, light);
		guard.follow(vec3.copy(light, goal), scripted, t);
		const gaps = room(light[0], light[2]);
		worst = Math.min(worst, gaps.knot, gaps.egg, gaps.candle);
		if (i > 0)
			jump = Math.max(jump, vec3.distance(light, before) - vec3.distance(goal, goalBefore));
		vec3.copy(goalBefore, goal);
	}
	return { worst, jump, off: vec3.distance(light, scripted) };
}

/** The pointed places over the pointer's whole area, `SPACING` apart. */
function pointerArea(): [number, number][] {
	const [x0, , z0, x1, , z1] = POINTER_AREA;
	const places: [number, number][] = [];
	for (let x = x0; x <= x1 + 1e-9; x += SPACING)
		for (let z = z0; z <= z1 + 1e-9; z += SPACING) places.push([x, z]);
	return places;
}

test('the pointer cannot lead the tea light into the jade, the soap or a candle, and it glides back to its loop', () => {
	let worst = Number.POSITIVE_INFINITY;
	let jump = 0;
	let off = 0;
	for (const t0 of STARTS)
		for (const place of pointerArea()) {
			// One hover, then the pointer rests: the light glides to the place and, once the pointer
			// has rested for the idle time, back to its loop.
			const run = lead(t0, IDLE + 4, (frame) => (frame === 0 ? place : null));
			worst = Math.min(worst, run.worst);
			jump = Math.max(jump, run.jump);
			off = Math.max(off, run.off);
		}
	expect(worst).toBeGreaterThan(-1e-6);
	expect(jump).toBeLessThan(GLIDE);
	expect(off).toBeLessThan(1e-6);
});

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
				const run = lead(t0, 1 + sweep + IDLE + 4, (frame) => {
					const k = math.clamp((frame - settle) / frames, 0, 1);
					return frame <= settle + frames ? [from + (to - from) * k, z] : null;
				});
				worst = Math.min(worst, run.worst);
				jump = Math.max(jump, run.jump);
				off = Math.max(off, run.off);
			}
	expect(worst).toBeGreaterThan(-1e-6);
	expect(jump).toBeLessThan(GLIDE);
	expect(off).toBeLessThan(1e-6);
});
