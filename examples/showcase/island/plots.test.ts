// The island's plots: their shares stay in range, and the gardens' plants keep to their rows, the
// circle and the free ground.
import { describe, expect, it } from 'bun:test';
import { gardenRows, type Plot, plotAt } from './plots';

const plot: Plot = { green: 0, bare: 0, row: 0, use: 0 };

describe('the plots of worked land', () => {
	it('give each place shares from 0 to 1', () => {
		for (let k = 0; k < 4000; k++) {
			plotAt((k % 64) * 3.1 - 90, Math.floor(k / 64) * 3.7 - 90, plot);
			for (const share of [plot.green, plot.bare, plot.row, plot.use]) {
				expect(share).toBeGreaterThanOrEqual(0);
				expect(share).toBeLessThanOrEqual(1);
			}
		}
	});

	it('hold gardens, plowed fields and dry grass', () => {
		const uses = new Set<string>();
		for (let x = -200; x < 200; x += 9)
			for (let z = -200; z < 200; z += 9) {
				plotAt(x, z, plot);
				uses.add(
					plot.row > 0.9 ? 'garden' : plot.bare > 0.4 ? 'plowed' : plot.green === 0 ? 'dry' : '',
				);
			}
		for (const use of ['garden', 'plowed', 'dry']) expect(uses.has(use)).toBe(true);
	});
});

describe("the gardens' rows", () => {
	const plants = gardenRows(
		{ x: 10, z: -5, radius: 80 },
		() => 2,
		(x) => x < 40,
	);

	it('stand on the rows of the free ground in the circle', () => {
		expect(plants.length).toBeGreaterThan(200);
		for (const plant of plants) {
			expect(Math.hypot(plant.x - 10, plant.z + 5)).toBeLessThanOrEqual(80);
			expect(plant.x).toBeLessThan(40);
			plotAt(plant.x, plant.z, plot);
			expect(plot.row).toBeGreaterThan(0.9);
		}
	});
});
