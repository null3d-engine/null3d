// The harbour's walk: it joins the street to the quay, lies over the ground, and keeps what stands on
// it clear of the steps, the street and the water.
import { describe, expect, it } from 'bun:test';
import { QUAY_FROM, QUAY_TO } from './island';
import type { ObjectPlaces } from './objects';
import { drawnGround, roadEdge } from './plan';
import {
	dressQuayside,
	QUAY_TOP,
	quayCafes,
	quayGear,
	quaySection,
	quaysideHeight,
	quaysideMesh,
} from './quayside';

const nothing = () => false;

describe("the harbour's walk", () => {
	it('falls in steps from the street to the quay and lies over the ground', () => {
		let sections = 0;
		for (let x = QUAY_FROM + 1; x < QUAY_TO; x += 4) {
			const section = quaySection(x);
			if (!section) continue;
			sections++;
			expect(section.to - section.from).toBeGreaterThan(3);
			let before = quaysideHeight(x, section.from + 0.01) as number;
			expect(before).toBeGreaterThan(section.street);
			for (let z = section.from + 0.1; z < section.to; z += 0.1) {
				const height = quaysideHeight(x, z) as number;
				expect(height).toBeLessThanOrEqual(before + 1e-9);
				expect(before - height).toBeLessThan(0.36);
				expect(height).toBeGreaterThan(drawnGround(x, z) - 0.02);
				before = height;
			}
			expect(before).toBeCloseTo(QUAY_TOP);
		}
		expect(sections).toBeGreaterThan(30);
	});

	it('has a mesh with no broken corner', () => {
		const { positions, indices } = quaysideMesh();
		expect(indices.length).toBeGreaterThan(600);
		expect(positions.every(Number.isFinite)).toBe(true);
		expect(Math.max(...indices)).toBeLessThan(positions.length / 3);
	});
});

describe('what stands on the walk', () => {
	it('keeps off the street and stands on the paving', () => {
		const places: ObjectPlaces = {};
		dressQuayside(places, nothing);
		const stands = [...(places.bench ?? []), ...(places.crate ?? []), ...(places.barrel ?? [])];
		expect(places.bench?.length).toBeGreaterThan(4);
		for (const { x, y, z } of stands) {
			expect(roadEdge(x, z)).toBeGreaterThan(0);
			expect(Math.abs(y - (quaysideHeight(x, z) as number))).toBeLessThan(0.06);
		}
	});

	it('leaves out what a lamp stands in the way of', () => {
		expect(quayCafes(nothing).length).toBeGreaterThan(5);
		expect(quayCafes(() => true)).toEqual([]);
		expect(quayGear(nothing).positions.length).toBeGreaterThan(1000);
		expect(quayGear(() => true).positions).toEqual([]);
	});
});
