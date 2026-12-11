import { describe, expect, test } from 'bun:test';
import {
	decodeOctahedral,
	encodeOctahedral,
	frameDirection,
	impostorFrame,
	nearestFrame,
	octahedralAtlas,
	octahedralCells,
} from './octahedral';

describe('octahedralAtlas', () => {
	test('holds at least the views asked for, in the squarest grid', () => {
		expect(octahedralAtlas(1)).toEqual({ columns: 1, rows: 1 });
		expect(octahedralAtlas(8)).toEqual({ columns: 3, rows: 3 });
		expect(octahedralAtlas(16)).toEqual({ columns: 4, rows: 4 });
		expect(octahedralCells(octahedralAtlas(8))).toBe(9);
	});

	test('refuses a count that is not a whole number from 1', () => {
		expect(() => octahedralAtlas(0)).toThrow(RangeError);
		expect(() => octahedralAtlas(2.5)).toThrow(RangeError);
	});
});

describe('encodeOctahedral', () => {
	test('is the inverse of decodeOctahedral across the square', () => {
		const out = [0, 0] as [number, number];
		for (const u of [-0.9, -0.7, -0.2, 0, 0.3, 0.9]) {
			for (const v of [-0.9, -0.5, 0, 0.4, 0.8]) {
				const direction = decodeOctahedral([u, v]);
				encodeOctahedral(direction, out);
				expect(out[0]).toBeCloseTo(u, 6);
				expect(out[1]).toBeCloseTo(v, 6);
			}
		}
	});

	test("sends the axes to the square's middle, edges and corner", () => {
		expect(encodeOctahedral([0, 0, 1])).toEqual([0, 0]);
		expect(encodeOctahedral([0, 0, -1])).toEqual([1, 1]);
		expect(encodeOctahedral([1, 0, 0])[0]).toBeCloseTo(1, 6);
		expect(encodeOctahedral([-1, 0, 0])[0]).toBeCloseTo(-1, 6);
		expect(encodeOctahedral([0, 1, 0])[1]).toBeCloseTo(1, 6);
		expect(encodeOctahedral([0, -1, 0])[1]).toBeCloseTo(-1, 6);
	});

	test('keeps back directions with x or y at 0 in the back half', () => {
		for (const direction of [
			[0, 0, -1],
			[0, 0.6, -0.8],
			[0, -0.6, -0.8],
			[0.6, 0, -0.8],
			[-0.6, 0, -0.8],
		] as const) {
			const back = decodeOctahedral(encodeOctahedral(direction));
			expect(back[0]).toBeCloseTo(direction[0], 6);
			expect(back[1]).toBeCloseTo(direction[1], 6);
			expect(back[2]).toBeCloseTo(direction[2], 6);
		}
	});

	test('reads a direction of length 0 as the middle', () => {
		expect(encodeOctahedral([0, 0, 0])).toEqual([0, 0]);
	});
});

describe('impostorFrame and frameDirection', () => {
	test('round trips every frame of a grid', () => {
		const atlas = { columns: 4, rows: 4 };
		for (let frame = 0; frame < octahedralCells(atlas); frame++) {
			expect(impostorFrame(frameDirection(frame, atlas), atlas)).toBe(frame);
		}
	});

	test('round trips a grid that does not fill its last row', () => {
		const atlas = { columns: 4, rows: 3 };
		for (let frame = 0; frame < octahedralCells(atlas); frame++) {
			expect(impostorFrame(frameDirection(frame, atlas), atlas)).toBe(frame);
		}
	});

	test('looks from straight up in the middle cell and along the horizon in the outer ring', () => {
		const atlas = { columns: 5, rows: 5 };
		const up = frameDirection(12, atlas);
		expect(up[0]).toBeCloseTo(0, 6);
		expect(up[1]).toBeCloseTo(1, 6);
		expect(up[2]).toBeCloseTo(0, 6);
		expect(impostorFrame([0, 1, 0], atlas)).toBe(12);
		let level = 0;
		for (let frame = 0; frame < octahedralCells(atlas); frame++) {
			const column = frame % 5;
			const row = Math.floor(frame / 5);
			const outer = column === 0 || column === 4 || row === 0 || row === 4;
			const direction = frameDirection(frame, atlas);
			if (outer) {
				expect(direction[1]).toBeCloseTo(0, 6);
				level++;
			} else expect(direction[1]).toBeGreaterThan(0.5);
		}
		expect(level).toBe(16);
	});

	test('gives every side of the object level views, whichever way the camera faces', () => {
		const atlas = { columns: 5, rows: 5 };
		for (let degrees = 0; degrees < 360; degrees += 5) {
			const turn = (degrees * Math.PI) / 180;
			const seen = frameDirection(impostorFrame([Math.cos(turn), 0, Math.sin(turn)], atlas), atlas);
			expect(seen[1]).toBeCloseTo(0, 6);
			// The nearest level view lies within half the widest gap between two of them.
			const dot = seen[0] * Math.cos(turn) + seen[2] * Math.sin(turn);
			expect((Math.acos(Math.min(1, dot)) * 180) / Math.PI).toBeLessThanOrEqual(13.3);
		}
	});

	test('shows a camera below the horizon the level view beside it', () => {
		const atlas = { columns: 5, rows: 5 };
		for (const direction of [
			[1, -0.3, 0],
			[0, -0.5, -1],
			[-0.7, -0.2, 0.7],
		] as const) {
			const below = frameDirection(impostorFrame(direction, atlas), atlas);
			const level = frameDirection(impostorFrame([direction[0], 0, direction[2]], atlas), atlas);
			expect(below).toEqual(level);
		}
	});

	test('holds a lone row of views on the horizon, and one view in front', () => {
		const atlas = { columns: 2, rows: 1 };
		for (let frame = 0; frame < octahedralCells(atlas); frame++) {
			expect(frameDirection(frame, atlas)[1]).toBeCloseTo(0, 6);
			expect(impostorFrame(frameDirection(frame, atlas), atlas)).toBe(frame);
		}
		const front = frameDirection(0, { columns: 1, rows: 1 });
		expect(front[0]).toBeCloseTo(0, 6);
		expect(front[1]).toBeCloseTo(0, 6);
		expect(front[2]).toBeCloseTo(1, 6);
	});

	test('refuses a frame outside the grid in frameDirection', () => {
		expect(() => frameDirection(9, { columns: 3, rows: 3 })).toThrow(RangeError);
		expect(() => frameDirection(-1, { columns: 3, rows: 3 })).toThrow(RangeError);
	});
});

describe('nearestFrame', () => {
	test('picks the view whose direction is nearest', () => {
		const views = [
			[0, 0, 1],
			[1, 0, 0],
			[-1, 0, 0],
			[0, 1, 0],
		] as const;
		expect(nearestFrame([0.2, 0, 1], views)).toBe(0);
		expect(nearestFrame([1, 0.1, 0], views)).toBe(1);
		expect(nearestFrame([0, 1, 0], views)).toBe(3);
		expect(nearestFrame([0, 0, 0], views)).toBe(0);
		expect(nearestFrame([1, 0, 0], [])).toBe(-1);
	});
});
