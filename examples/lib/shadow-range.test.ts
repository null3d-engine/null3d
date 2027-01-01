// The sun's shadow range follows the camera's view of the scene's core. It rises at once when the
// need passes the held range, also while the camera moves. A scene whose reach asks it to hold
// while the camera moves keeps the range it has until the camera stands at rest, so a route never
// changes the cascade split and texel size in one frame mid-move
// ([D-589](../../.dev/decisions/D-589-shadow-range-holds-while-the-camera-moves.md)). A scene that
// does not ask keeps the former ladder, which may fall while the camera moves.
import { describe, expect, it } from 'bun:test';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { SHOTS as CREEK_SHOTS } from '../showcase/creek/route';
import { SHADOW_REACH as CREEK_REACH } from '../showcase/creek/sketch';
import { SHADOW_REACH as ISLAND_REACH } from '../showcase/island/shadow';
import { SHOTS as ISLAND_SHOTS } from '../showcase/island/sketch';
import { routePosition, routeTimeline, type Shot } from './cinematic';
import { createShadowRange, type ShadowReach, shadowStep } from './shadow-range';

/** The reach of the synthetic tests: a core at the origin, and the close range of 50 m. */
const CORE: ShadowReach = {
	distance: 50,
	center: [0, 1, 0],
	radius: 28,
	holdWhileMoving: true,
};

/** A sun that records the shadow distance of every `setShadow` call. */
function recordingSun() {
	const ranges: number[] = [];
	return {
		ranges,
		sun: {
			setShadow: ({ distance }: { distance?: number }) => {
				if (distance !== undefined) ranges.push(distance);
			},
		},
	};
}

/** How far along the view the core's far side lies from `eye` looking at `target`. */
function needOf(reach: ShadowReach, eye: readonly number[], target: readonly number[]): number {
	const look = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]] as number[];
	const length = Math.hypot(look[0] as number, look[1] as number, look[2] as number);
	const along = look.reduce(
		(sum, v, k) =>
			sum + ((v as number) / length) * ((reach.center[k] as number) - (eye[k] as number)),
		0,
	);
	return along + reach.radius;
}

/**
 * Walks a route from `from` to `to` seconds at `fps`, fitting the range at each pose and giving the
 * time of the frame to `fit`, as a sketch does. Gives each pose's need, the held range and every
 * call that changed the sun's setting.
 */
function walk(reach: ShadowReach, shots: readonly Shot[], from: number, to: number, fps = 60) {
	const camera = new StandInCamera();
	const { ranges, sun } = recordingSun();
	const range = createShadowRange(sun as never, camera as never, reach);
	const route = routeTimeline(shots);
	const pose = new Float32Array(6);
	const samples: { at: number; need: number; held: number }[] = [];
	const frames = Math.round((to - from) * fps);
	for (let k = 0; k <= frames; k++) {
		const at = from + k / fps;
		routePosition(route, at, pose);
		const eye = [pose[0] as number, pose[1] as number, pose[2] as number];
		const target = [pose[3] as number, pose[4] as number, pose[5] as number];
		camera.setPosition(eye[0] as number, eye[1] as number, eye[2] as number);
		camera.lookAt(target[0] as number, target[1] as number, target[2] as number);
		range.fit(at);
		samples.push({ at, need: needOf(reach, eye, target), held: range.distance });
	}
	return { samples, ranges };
}

describe('the shadow range of a moving camera', () => {
	it('holds one range while Creek’s automatic camera moves from 12 to 22 seconds', () => {
		expect(CREEK_REACH.holdWhileMoving).toBe(true);
		const { samples } = walk(CREEK_REACH, CREEK_SHOTS, 12, 22);
		// The first fit rises from the close range to the shortest step that reaches the need.
		expect(samples[0]?.held).toBe(78.125);
		for (const sample of samples) {
			expect(sample.held, `at ${sample.at.toFixed(2)} s`).toBeGreaterThanOrEqual(sample.need);
			expect(sample.held, `at ${sample.at.toFixed(2)} s`).toBe(samples[0]?.held as number);
		}
	});

	it('never lowers the range through Creek’s whole route', () => {
		const { samples, ranges } = walk(CREEK_REACH, CREEK_SHOTS, 0, 97);
		expect(samples[0]?.held).toBe(97.65625);
		for (let k = 1; k < samples.length; k++) {
			const before = samples[k - 1] as { at: number; need: number; held: number };
			const now = samples[k] as { at: number; need: number; held: number };
			expect(now.held, `at ${now.at.toFixed(2)} s`).toBeGreaterThanOrEqual(now.need);
			expect(now.held, `at ${now.at.toFixed(2)} s`).toBeGreaterThanOrEqual(before.held);
		}
		// The range starts at the base, rises once, and keeps that setting for the whole loop.
		expect(ranges).toEqual([50, 97.65625]);
	});

	it('rises while the camera moves when the need passes the held range', () => {
		const camera = new StandInCamera();
		const { ranges, sun } = recordingSun();
		const range = createShadowRange(sun as never, camera as never, CORE);
		// Start 8 m in front of the core, looking at it, and fly straight back while moving.
		for (let k = 0; k <= 120; k++) {
			camera.setPosition(0, 1, 8 + k);
			camera.lookAt(0, 1, 0);
			range.fit();
		}
		// The need at the end is 120 + 8 + 28 = 156 m: the ladder rose past the base while moving.
		expect(range.distance).toBeGreaterThanOrEqual(156);
		expect(range.distance).toBe(shadowStep(156, 50, 50, true));
		expect(ranges.length).toBeGreaterThan(1);
		// A rise while moving goes to the shortest step that reaches the need.
		expect(shadowStep(80, 62.5, 50, true)).toBe(97.65625);
	});

	it('keeps the range while the camera travels in, when the reach asks it to hold', () => {
		const camera = new StandInCamera();
		const { sun } = recordingSun();
		const range = createShadowRange(sun as never, camera as never, CORE);
		// Draw back to 120 m, where the need is 148 m, then come in again one meter a fit.
		for (let k = 0; k <= 112; k++) {
			camera.setPosition(0, 1, 8 + k);
			camera.lookAt(0, 1, 0);
			range.fit();
		}
		const far = range.distance;
		expect(far).toBeGreaterThanOrEqual(148);
		for (let back = 120; back >= 20; back--) {
			camera.setPosition(0, 1, back);
			camera.lookAt(0, 1, 0);
			range.fit();
			expect(range.distance, `at ${back} m`).toBe(far);
		}
	});

	it('keeps the former ladder while moving when the reach does not ask to hold', () => {
		const camera = new StandInCamera();
		const { sun } = recordingSun();
		const reach: ShadowReach = { distance: 50, center: [0, 1, 0], radius: 28 };
		const range = createShadowRange(sun as never, camera as never, reach);
		for (let k = 0; k <= 112; k++) {
			camera.setPosition(0, 1, 8 + k);
			camera.lookAt(0, 1, 0);
			range.fit();
		}
		const far = range.distance;
		expect(far).toBeGreaterThanOrEqual(148);
		// Coming in while moving falls by a step once the need is a whole step below the range.
		let fell = false;
		for (let back = 120; back >= 20; back--) {
			camera.setPosition(0, 1, back);
			camera.lookAt(0, 1, 0);
			range.fit();
			if (range.distance < far) fell = true;
			expect(range.distance).toBeGreaterThanOrEqual(back + 28);
		}
		expect(fell).toBe(true);
		// At 20 m the need is 48 m: the former ladder sits at the next step above it.
		expect(range.distance).toBe(62.5);
	});
});

describe('the shadow range of a camera at rest', () => {
	it('lowers the range only at rest, one step at a time', () => {
		const camera = new StandInCamera();
		const { sun } = recordingSun();
		const range = createShadowRange(sun as never, camera as never, CORE);
		const frame = 1 / 60;
		let seconds = 0;
		const fit = (): number => {
			seconds += frame;
			range.fit(seconds);
			return range.distance;
		};
		// Raise the range from 60 m away, where the need is 60 + 28 = 88 m.
		camera.setPosition(0, 1, 60);
		camera.lookAt(0, 1, 0);
		expect(fit()).toBe(97.65625);
		// Move in to 30 m, where the need is 58 m: the range holds in a moving frame.
		camera.setPosition(0, 1, 30);
		camera.lookAt(0, 1, 0);
		expect(fit()).toBe(97.65625);
		// Hold that pose: the need is a whole step below the range, so it falls to the next step.
		expect(fit()).toBe(62.5);
		// Turn 90 degrees on the spot: a turn alone holds the range.
		camera.lookAt(30, 1, 30);
		expect(fit()).toBe(62.5);
		// Two fits with no time between them hold too, as one frame may fit twice.
		range.fit(seconds);
		expect(range.distance).toBe(62.5);
		// Hold the turned pose: the need is 28 m, a whole step below 62.5 m, so it falls to the base.
		expect(fit()).toBe(50);
	});

	it('measures rest by speed, whatever the frame rate', () => {
		for (const fps of [30, 120]) {
			const camera = new StandInCamera();
			const { sun } = recordingSun();
			const range = createShadowRange(sun as never, camera as never, CORE);
			// Raise the range from 60 m, then jump to 30 m, where the need is 58 m.
			camera.setPosition(0, 1, 60);
			camera.lookAt(0, 1, 0);
			range.fit(0);
			camera.setPosition(0, 1, 30);
			camera.lookAt(0, 1, 0);
			range.fit(0.1);
			expect(range.distance).toBe(97.65625);
			// Drift in at 0.1 m/s for 20 m: above 0.05 m/s, so the range holds at every rate.
			let seconds = 0.1;
			for (let k = 1; k <= 20 * 10 * fps; k++) {
				seconds = 0.1 + k / fps;
				camera.setPosition(0, 1, 30 - 0.1 * (k / fps));
				camera.lookAt(0, 1, 0);
				range.fit(seconds);
				expect(range.distance, `at ${fps} fps, frame ${k}`).toBe(97.65625);
			}
			// Drift in at 0.02 m/s: below 0.05 m/s, so the camera stands at rest and the range falls.
			const drifting = new StandInCamera();
			const second = recordingSun();
			const slow = createShadowRange(second.sun as never, drifting as never, CORE);
			drifting.setPosition(0, 1, 60);
			drifting.lookAt(0, 1, 0);
			slow.fit(0);
			drifting.setPosition(0, 1, 30);
			drifting.lookAt(0, 1, 0);
			slow.fit(0.1);
			seconds = 0.1;
			for (let k = 1; k <= 10 * fps; k++) {
				seconds = 0.1 + k / fps;
				drifting.setPosition(0, 1, 30 - 0.02 * (k / fps));
				drifting.lookAt(0, 1, 0);
				slow.fit(seconds);
			}
			expect(slow.distance, `at ${fps} fps`).toBe(62.5);
		}
	});

	it('keeps the still ladder pure function unchanged without the moving flag', () => {
		expect(shadowStep(62, 97.65625, 50)).toBe(62.5);
		expect(shadowStep(62, 97.65625, 50, true)).toBe(97.65625);
		expect(shadowStep(80, 62.5, 50, true)).toBe(97.65625);
		expect(shadowStep(30, 62.5, 50)).toBe(50);
	});
});

describe('the Island range', () => {
	it('keeps the former ladder, near 600 m for most of the route', () => {
		expect(ISLAND_REACH.holdWhileMoving).toBeUndefined();
		const route = routeTimeline(ISLAND_SHOTS);
		const { samples } = walk(ISLAND_REACH, ISLAND_SHOTS, 0, route.total, 30);
		const counts = new Map<number, number>();
		let falls = 0;
		for (let k = 0; k < samples.length; k++) {
			const held = (samples[k] as { held: number }).held;
			counts.set(held, (counts.get(held) ?? 0) + 1);
			if (k > 0) {
				const before = (samples[k - 1] as { held: number }).held;
				expect(held).toBeGreaterThanOrEqual((samples[k] as { need: number }).need);
				if (held < before) falls++;
			}
		}
		// The wide views of the route ask for 937.5 m; the town flights sit at 600 m.
		expect(Math.max(...counts.keys())).toBe(937.5);
		expect(Math.min(...counts.keys())).toBe(600);
		expect((counts.get(600) ?? 0) / samples.length).toBeGreaterThan(0.75);
		expect(falls).toBeGreaterThan(0);
	});

	it('would hold 937.5 m for its whole loop if it asked to hold while moving', () => {
		const route = routeTimeline(ISLAND_SHOTS);
		const { samples } = walk(
			{ ...ISLAND_REACH, holdWhileMoving: true },
			ISLAND_SHOTS,
			0,
			route.total,
			30,
		);
		for (const sample of samples) expect(sample.held).toBe(937.5);
	});
});
