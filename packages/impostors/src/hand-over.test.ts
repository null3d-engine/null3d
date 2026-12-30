import { describe, expect, test } from 'bun:test';
import type { InstanceBatch } from '@null3d/engine';
import {
	EDGE_BAND,
	HAND_OVER_GROUPS,
	HAND_OVER_SPREAD,
	handOverCards,
	handOverDistance,
	handOverMeshes,
	handOverSwitches,
	handOverToCards,
	viewRows,
} from './hand-over';

/** A stand-in for the engine's instance batch: its sizes, and the draw range it was given. */
function fakeBatch(sizes: readonly (readonly [number, number])[]) {
	const range: number[] = [];
	const batch = {
		scales: new Float32Array(sizes.flatMap(([w, h]) => [w, h, 1])),
		setDrawRange(near: number, far: number) {
			range.splice(0, range.length, near, far);
		},
	};
	return { batch: batch as unknown as InstanceBatch, range };
}

describe('handOverToCards', () => {
	test('the meshes draw from the start up to the switch', () => {
		const meshes = fakeBatch([]);
		handOverToCards(meshes.batch, fakeBatch([[4, 6]]).batch, 200, 50);
		expect(meshes.range).toEqual([50, 200]);
	});

	test("the cards' faded edge ends before the meshes' edge begins to thin", () => {
		const cards = fakeBatch([
			[4, 6],
			[10, 12],
		]);
		const meshes = fakeBatch([]);
		handOverToCards(meshes.batch, cards.batch, 200);
		const [start = 0, far = 0] = cards.range;
		// The largest card reaches its corner from its middle, so its nearest point is that much closer.
		const corner = Math.hypot(5, 6);
		// That card stands whole at the distance where the meshes' own faded edge begins.
		expect(start * (1 + EDGE_BAND) + corner).toBeCloseTo(200 / (1 + EDGE_BAND), 9);
		expect(far).toBe(Number.POSITIVE_INFINITY);
	});

	test('a card larger than the switch distance starts at the camera', () => {
		const cards = fakeBatch([[500, 500]]);
		handOverToCards(fakeBatch([]).batch, cards.batch, 100);
		expect(cards.range[0]).toBe(0);
	});

	test('refuses a switch distance that is not above zero, and a start past the switch', () => {
		const meshes = fakeBatch([]).batch;
		const cards = fakeBatch([[1, 1]]).batch;
		expect(() => handOverToCards(meshes, cards, 0)).toThrow(RangeError);
		expect(() => handOverToCards(meshes, cards, Number.NaN)).toThrow(RangeError);
		expect(() => handOverToCards(meshes, cards, 100, 100)).toThrow(RangeError);
		expect(() => handOverToCards(meshes, cards, 100, -1)).toThrow(RangeError);
	});
});

describe('the groups of a plant', () => {
	test('the switches straddle the plant distance evenly, and their mean is that distance', () => {
		const switches = handOverSwitches(268);
		expect(switches).toHaveLength(HAND_OVER_GROUPS);
		expect(switches[0]).toBeCloseTo(268 * (1 - HAND_OVER_SPREAD), 9);
		expect(switches.at(-1)).toBeCloseTo(268 * (1 + HAND_OVER_SPREAD), 9);
		const mean = switches.reduce((sum, value) => sum + value, 0) / switches.length;
		expect(mean).toBeCloseTo(268, 9);
		// Each switch is later than the one before it, so the groups hand over one after another.
		for (let k = 1; k < switches.length; k++)
			expect(switches[k] as number).toBeGreaterThan(switches[k - 1] as number);
	});

	test('one group hands over at the plant distance itself', () => {
		expect(handOverSwitches(268, 1)).toEqual([268]);
	});

	test('a group draws its meshes to its own switch, and the cards stand behind the earliest', () => {
		const switches = handOverSwitches(268);
		const cards = fakeBatch([[10, 12]]);
		handOverCards(cards.batch, switches[0] as number);
		const [cardsNear = 0] = cards.range;
		for (const distance of switches) {
			const meshes = fakeBatch([]);
			handOverMeshes(meshes.batch, distance);
			expect(meshes.range).toEqual([0, distance]);
			// The cards' own faded edge ends before this group's mesh begins to thin.
			expect(cardsNear * (1 + EDGE_BAND)).toBeLessThanOrEqual(distance * (1 - EDGE_BAND) + 1e-9);
		}
	});

	test('refuses a count or a spread that cannot make groups', () => {
		expect(() => handOverSwitches(100, 0)).toThrow(RangeError);
		expect(() => handOverSwitches(100, 2.5)).toThrow(RangeError);
		expect(() => handOverSwitches(100, 4, 1)).toThrow(RangeError);
		expect(() => handOverSwitches(100, 4, -0.1)).toThrow(RangeError);
		expect(() => handOverSwitches(0)).toThrow(RangeError);
	});

	test('a spread has a later group than the plant distance and an earlier one, never both on one side', () => {
		for (const spread of [0.02, 0.06, 0.2]) {
			const switches = handOverSwitches(200, 4, spread);
			expect((switches[0] as number) < 200).toBe(true);
			expect((switches.at(-1) as number) > 200).toBe(true);
		}
	});
});

describe('handOverDistance', () => {
	test('places a hand-over where the object covers the chosen pixels', () => {
		// A ten-meter tree at 40 pixels of a 1080-pixel view of a 45-degree field of view.
		const distance = handOverDistance({
			height: 10,
			pixels: 40,
			fov: 45,
			renderHeight: 1080,
		});
		expect(distance).toBeCloseTo((10 * 1080) / (2 * Math.tan(Math.PI / 8) * 40), 6);
		// The same size at the distance it gives: the angle the tree covers over one pixel's angle.
		const screen = (10 / distance) * (1080 / (2 * Math.tan(Math.PI / 8)));
		expect(screen).toBeCloseTo(40, 6);
	});

	test('a taller screen or a taller tree hands over farther out', () => {
		const size = { height: 10, pixels: 40, fov: 45, renderHeight: 1080 };
		expect(handOverDistance({ ...size, renderHeight: 2160 })).toBeCloseTo(
			2 * handOverDistance(size),
			6,
		);
		expect(handOverDistance({ ...size, height: 20 })).toBeCloseTo(2 * handOverDistance(size), 6);
	});

	test('refuses a size it cannot measure', () => {
		const size = { height: 10, pixels: 40, fov: 45, renderHeight: 1080 };
		expect(() => handOverDistance({ ...size, height: 0 })).toThrow(RangeError);
		expect(() => handOverDistance({ ...size, pixels: 0 })).toThrow(RangeError);
		expect(() => handOverDistance({ ...size, fov: 0 })).toThrow(RangeError);
		expect(() => handOverDistance({ ...size, renderHeight: 0 })).toThrow(RangeError);
	});
});

describe('viewRows', () => {
	const rows = (pixelRatio: number, renderScale: number, cardPixelRatio: number) =>
		viewRows({
			engine: { viewport: { height: 860, pixelRatio } },
			quality: { renderScale, settings: { cardPixelRatio } },
		});

	test('counts CSS pixels on a dense screen, and drawn pixels on a plain one', () => {
		expect(rows(1, 1, 2)).toBe(860);
		expect(rows(1.5, 1, 2)).toBeCloseTo(860, 9);
		expect(rows(2, 1, 2)).toBe(860);
		// A picture of fewer drawn pixels than CSS pixels has only those.
		expect(rows(1, 0.75, 2)).toBe(645);
		expect(rows(2, 0.25, 2)).toBe(430);
	});

	test("stops at the setting's ratio, and counts drawn pixels where it is 1", () => {
		expect(rows(3, 1, 2)).toBe(1290);
		expect(rows(2, 1, 1)).toBe(1720);
	});

	test('keeps the hand-over where it is while the render scale of a dense screen falls', () => {
		for (const scale of [1, 0.8, 0.5]) expect(rows(2, scale, 2)).toBeCloseTo(860, 9);
	});
});
