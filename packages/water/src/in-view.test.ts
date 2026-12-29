// The test of a water's boxes against the camera's view never drops a box that shows: thousands of
// cameras at fixed odd angles look at boxes, and any point of a box that lands in the picture must
// keep that box.
import { describe, expect, it } from 'bun:test';
import type { Camera, SketchContext } from '@null3d/engine';
import { boxesInView } from './in-view';

/** The same odd numbers in each run, evenly spread from `from` to `to`. */
function spread(seed: number): (from: number, to: number) => number {
	let state = seed;
	return (from, to) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return from + (state / 2 ** 32) * (to - from);
	};
}

describe('the test of a water’s boxes against the view', () => {
	it('keeps every box that shows, and drops most that do not', () => {
		const pick = spread(7);
		const engine = { viewport: { width: 1600, height: 900, pixelRatio: 1 } };
		const atRest = new Float64Array(2);
		let dropped = 0;
		let wrong = 0;
		let kept = 0;
		const views = 20000;
		for (let view = 0; view < views; view++) {
			const box = new Float64Array(6);
			for (let k = 0; k < 3; k++) {
				const middle = pick(-20, 20);
				const half = k === 1 ? 0.1 : pick(0.5, 8);
				box[k] = middle - half;
				box[k + 3] = middle + half;
			}
			const turn = new Float64Array([pick(-1, 1), pick(-1, 1), pick(-1, 1), pick(-1, 1)]);
			const length = Math.hypot(...turn);
			for (let k = 0; k < 4; k++) turn[k] = (turn[k] as number) / length;
			const place = new Float64Array([pick(-10, 10), pick(1, 10), pick(-10, 10)]);
			const fov = pick(20, 80);
			const camera = { isOrthographic: false, getParent: () => null, lensShift: [0, 0], fov };
			const context = { engine, scene: { activeCamera: camera } } as unknown as SketchContext;
			const seen = boxesInView(camera as unknown as Camera, context, box)(place, turn, atRest);
			const [x, y, z, w] = turn as unknown as [number, number, number, number];
			const high = Math.tan((fov * Math.PI) / 360);
			const wide = (high * 16) / 9;
			let shows = false;
			for (let at = 0; at < 60 && !shows; at++) {
				const a = pick(box[0] as number, box[3] as number) - (place[0] as number);
				const b = pick(box[1] as number, box[4] as number) - (place[1] as number);
				const c = pick(box[2] as number, box[5] as number) - (place[2] as number);
				// The turn taken back, which gives the point in the camera's own space.
				const tx = 2 * (z * b - y * c);
				const ty = 2 * (x * c - z * a);
				const tz = 2 * (y * a - x * b);
				const right = a + w * tx + z * ty - y * tz;
				const up = b + w * ty + x * tz - z * tx;
				const ahead = -(c + w * tz + y * tx - x * ty);
				shows = ahead > 0 && Math.abs(right) < ahead * wide && Math.abs(up) < ahead * high;
			}
			if (!seen) dropped++;
			if (shows && !seen) wrong++;
			if (seen && !shows) kept++;
		}
		expect(wrong).toBe(0);
		expect(dropped / views).toBeGreaterThan(0.7);
		expect(kept / views).toBeLessThan(0.08);
	});
});
