import { describe, expect, it } from 'bun:test';
import { addGardenSoil, gardenPlants, gardenWalls, houseGardens, inGardens } from './gardens';
import { build } from './kit';
import { insideHouses } from './weeds';

const lots = Array.from({ length: 12 }, (_, k) => ({
	x: (k % 4) * 40,
	y: 0,
	z: Math.floor(k / 4) * 40,
	yaw: k,
	kind: k,
}));
const flat = { height: () => 0, free: (x: number, z: number) => !insideHouses(lots, 0.7)(x, z) };

describe('the gardens of the houses', () => {
	const gardens = houseGardens(lots, flat);

	it('gives most houses with room a garden that stays clear of every wall', () => {
		expect(gardens.length).toBeGreaterThan(lots.length / 2);
		const near = insideHouses(lots, 0.7);
		for (const { at } of gardens)
			for (const a of [0, 0.25, 0.5, 0.75, 1])
				for (const o of [0, 0.5, 1]) expect(near(...at(a, o))).toBe(false);
	});

	it('gives none where the ground is not open, or too steep', () => {
		expect(houseGardens(lots, { ...flat, free: () => false })).toEqual([]);
		expect(houseGardens(lots, { ...flat, height: (x) => x * 2 })).toEqual([]);
	});

	it('plants its rows inside the garden, and lays its path up to it', () => {
		const inside = inGardens(gardens);
		const plants = gardenPlants(gardens, flat.height);
		expect(plants.length).toBeGreaterThan(gardens.length * 5);
		expect(plants.every(({ x, z }) => inside(x, z))).toBe(true);
		for (const { path } of gardens) expect(inside(...(path[path.length - 1] ?? [0, 0]))).toBe(true);
	});

	it('faces every sheet of soil up, on either side of a house', () => {
		const b = build();
		addGardenSoil(b, gardens, flat.height);
		const at = (i: number) => [b.positions[i * 3], b.positions[i * 3 + 2]] as [number, number];
		for (let t = 0; t < b.indices.length; t += 3) {
			const [p, q, r] = [0, 1, 2].map((k) => at(b.indices[t + k] as number)) as [
				[number, number],
				[number, number],
				[number, number],
			];
			const up = (q[1] - p[1]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[1] - p[1]);
			expect(up).toBeGreaterThan(0);
		}
	});

	it('walls the sides that face away from the house', () => {
		for (const garden of gardens) {
			const line = gardenWalls(garden, 2);
			expect(line[0]).toEqual(garden.at(0, 0));
			expect(line[line.length - 1]).toEqual(garden.at(1, 0));
		}
	});
});
