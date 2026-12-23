// The footprints' sheets: they lie over the sand and face up, so the camera above sees them.
import { describe, expect, it } from 'bun:test';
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
