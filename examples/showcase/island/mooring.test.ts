import { describe, expect, it } from 'bun:test';
import { build } from './kit';
import { hanging, tieBoats } from './mooring';

describe('the harbour ropes', () => {
	/** Stone fills every place north of the line. */
	const quay = (_x: number, z: number) => (z < 0 ? 2 : undefined);

	it('ties a boat that lies stern to the quay, and leaves one at anchor free', () => {
		const b = build();
		const near = { x: 0, z: 7, yaw: 0, size: 1 };
		const far = { x: 40, z: 60, yaw: 0, size: 1 };
		expect(tieBoats(b, [near, far], quay)).toBe(1);
		expect(Math.max(...b.positions.filter((_, k) => k % 3 === 2))).toBeLessThan(7);
		expect(b.indices.every((at) => at < b.positions.length / 3)).toBe(true);
	});

	it('hangs each rope below the line between its ends', () => {
		const line = hanging([0, 1, 0], [3, 2.3, 0]);
		expect(line[0]).toEqual([0, 1, 0]);
		const [x, y] = line[5] as readonly [number, number, number];
		expect(y).toBeLessThan(1 + (1.3 * x) / 3);
	});
});
