// The footprints' sheets: they lie over the sand and face up, so the camera above sees them.
import { describe, expect, it } from 'bun:test';
import { inWater, roadEdge } from './plan';
import { loungerStands } from './props';
import { beachWalks, parasolClubs, walksShow } from './town';
import { trackLine, trackMesh } from './tracks';

describe("the footprints' sheets", () => {
	it('face up along every line, whichever way it runs', () => {
		const lines = [
			trackLine([0, 0], [12, 3]),
			trackLine([5, 5], [-9, 5]),
			trackLine([0, 0], [1, -14]),
		];
		const { positions, indices } = trackMesh(lines, () => 1);
		const at = (k: number) => positions.slice(k * 3, k * 3 + 3) as [number, number, number];
		expect(indices.length).toBeGreaterThan(300);
		for (let k = 0; k < indices.length; k += 3) {
			const [a, b, c] = [0, 1, 2].map((i) => at(indices[k + i] as number)) as [
				[number, number, number],
				[number, number, number],
				[number, number, number],
			];
			const up = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
			expect(up).toBeGreaterThan(0);
			expect(a[1]).toBeGreaterThan(1);
		}
	});
});

describe('the walks over the beach', () => {
	const spots = parasolClubs();
	const walks = beachWalks(spots);

	it('are whole lines that stay on the sand and off the road', () => {
		for (const walk of walks)
			walk.forEach(([x, z], k) => {
				expect(inWater(x, z)).toBe(false);
				expect(roadEdge(x, z)).toBeGreaterThan(-0.5);
				const last = walk[k - 1];
				if (last) expect(Math.hypot(x - last[0], z - last[1])).toBeLessThan(3.1);
			});
	});

	it('reach nearly every parasol and run through none', () => {
		const nearest = spots.map((spot) =>
			Math.min(
				...walks.flatMap((walk) => walk.map(([x, z]) => Math.hypot(x - spot.x, z - spot.z))),
			),
		);
		expect(nearest.filter((d) => d > 4).length).toBeLessThan(spots.length * 0.05);
		expect(nearest.filter((d) => d < 1).length).toBeLessThan(spots.length * 0.05);
	});

	it('leave the feet of the loungers clear', () => {
		const { positions, colors } = trackMesh(walks, () => 0, walksShow(spots));
		const stands = loungerStands(spots.map((spot) => ({ ...spot, y: 0 })));
		for (let k = 0; k < positions.length; k += 3) {
			if (!colors[k]) continue;
			const [x, z] = [positions[k] as number, positions[k + 2] as number];
			for (const stand of stands)
				expect(Math.hypot(x - stand.x, z - stand.z)).toBeGreaterThan(0.95);
		}
	});
});
