// The sun's shadow range follows the camera's view of the scene's core. It rises at once when the
// need passes the held range, also while the camera moves, and falls only while the camera stands
// at rest, so a route never changes the cascade split and texel size in one frame mid-move
// ([D-589](../../.dev/decisions/D-589-shadow-range-holds-while-the-camera-moves.md)).
import { describe, expect, it } from 'bun:test';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { SHOTS } from '../showcase/creek/route';
import { routePosition, routeTimeline } from './cinematic';
import { createShadowRange, type ShadowReach, shadowStep } from './shadow-range';

/** Creek's shadow reach: the range it asks for close up, and the sphere of its cliff top. */
const REACH: ShadowReach = { distance: 50, center: [0, 1, 0], radius: 28 };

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

/** How far along the view the core's far side lies from a camera at `eye` looking at `target`. */
function needOf(eye: readonly number[], target: readonly number[]): number {
	const look = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]] as number[];
	const length = Math.hypot(look[0] as number, look[1] as number, look[2] as number);
	const along = look.reduce(
		(sum, v, k) =>
			sum + ((v as number) / length) * ((REACH.center[k] as number) - (eye[k] as number)),
		0,
	);
	return along + REACH.radius;
}

/**
 * Walks the Creek route from `from` to `to` seconds at 60 frames a second, fitting the range at
 * each pose, and gives the need, the held range and every call that changed the sun's setting.
 */
function walk(from: number, to: number) {
	const camera = new StandInCamera();
	const { ranges, sun } = recordingSun();
	const range = createShadowRange(sun as never, camera as never, REACH);
	const route = routeTimeline(SHOTS);
	const pose = new Float32Array(6);
	const samples: { at: number; need: number; held: number }[] = [];
	const frames = Math.round((to - from) * 60);
	for (let k = 0; k <= frames; k++) {
		const at = from + k / 60;
		routePosition(route, at, pose);
		camera.setPosition(pose[0] as number, pose[1] as number, pose[2] as number);
		camera.lookAt(pose[3] as number, pose[4] as number, pose[5] as number);
		range.fit();
		samples.push({
			at,
			need: needOf([pose[0], pose[1], pose[2]], [pose[3], pose[4], pose[5]]),
			held: range.distance,
		});
	}
	return { samples, ranges, range, camera, sun };
}

describe('the shadow range of a moving camera', () => {
	it('holds one range while the automatic camera moves from 12 to 22 seconds', () => {
		const { samples } = walk(12, 22);
		// The first fit rises from the close range to the shortest step that reaches the need.
		expect(samples[0]?.held).toBe(78.125);
		for (const sample of samples) {
			expect(sample.held, `at ${sample.at.toFixed(2)} s`).toBeGreaterThanOrEqual(sample.need);
			expect(sample.held, `at ${sample.at.toFixed(2)} s`).toBe(samples[0]?.held as number);
		}
	});

	it('never lowers the range through the whole Creek route', () => {
		const { samples, ranges } = walk(0, 97);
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
		const range = createShadowRange(sun as never, camera as never, REACH);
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
});

describe('the shadow range of a camera at rest', () => {
	it('lowers the range once the camera stands at rest, and not while it moves or turns', () => {
		const camera = new StandInCamera();
		const { sun } = recordingSun();
		const range = createShadowRange(sun as never, camera as never, REACH);
		// Raise the range from far away, where the need is 60 + 28 = 88 m.
		camera.setPosition(0, 1, 60);
		camera.lookAt(0, 1, 0);
		range.fit();
		expect(range.distance).toBe(97.65625);
		// Move in to 30 m, where the need is 58 m: the range stays while the camera moves.
		camera.setPosition(0, 1, 30);
		camera.lookAt(0, 1, 0);
		range.fit();
		expect(range.distance).toBe(97.65625);
		// Turn 90 degrees on the spot: a turn alone keeps the range too.
		camera.lookAt(30, 1, 30);
		range.fit();
		expect(range.distance).toBe(97.65625);
		// Hold the same pose: the need is a step and a half below the range, so it falls to the base.
		range.fit();
		expect(range.distance).toBe(50);
	});

	it('keeps the still ladder pure function unchanged without the moving flag', () => {
		expect(shadowStep(62, 97.65625, 50)).toBe(62.5);
		expect(shadowStep(62, 97.65625, 50, true)).toBe(97.65625);
		expect(shadowStep(80, 62.5, 50, true)).toBe(97.65625);
		expect(shadowStep(30, 62.5, 50)).toBe(50);
	});
});
