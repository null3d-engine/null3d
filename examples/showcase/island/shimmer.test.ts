// The island's hot air follows the sun, and the preset that phones draw at leaves its pass out.
import { describe, expect, it } from 'bun:test';
import type { PerspectiveCamera, SketchContext } from '@null3d/engine';
import { HOURS } from '../../lib/stage';
import { SQUARE } from './ground';
import { quayWallZ } from './island';
import { groundHeight } from './plan';
import { createIslandShimmer, HOT_AIR, shimmerAt } from './shimmer';

describe("the island's hot air", () => {
	it('is strongest by day, weaker toward the evening and gone in the dark', () => {
		expect(shimmerAt(HOURS.Midday, 'high')).toBe(1);
		const golden = shimmerAt(HOURS.Golden, 'high');
		expect(golden).toBeGreaterThan(0);
		expect(golden).toBeLessThan(0.5);
		for (const hour of [0, HOURS.Dawn, HOURS.Dusk, HOURS.Night, 24])
			expect(shimmerAt(hour, 'high')).toBe(0);
	});

	it('lies on the paving of the quay and of the square', () => {
		const [low] = HOT_AIR;
		if (!low) throw new Error('the island has no hot air');
		const paving = [-150, -100, -50].map((x) => [x, quayWallZ(x) - 14] as const);
		for (const [x, z] of [...paving, [SQUARE.x, SQUARE.z] as const]) {
			expect(Math.abs(x - low.position[0])).toBeLessThan(low.size[0] / 2);
			expect(Math.abs(z - low.position[2])).toBeLessThan(low.size[2] / 2);
			// The air is hottest at the box's floor, so the paving stands in its lower half.
			const height = groundHeight(x, z) - low.position[1];
			expect(height).toBeGreaterThanOrEqual(0);
			expect(height).toBeLessThan(low.size[1] / 2);
		}
	});

	it('eases to a new hour, and takes the first frame, the studio and a new preset at once', () => {
		let sent = 0;
		const quality = { preset: 'high' };
		const post = {
			addEffect: () => ({}),
			removeEffect: () => {
				sent = 0;
			},
			setEffectUniform: (_: object, name: string, value: readonly number[]) => {
				if (name === 'air_a') sent = value[3] as number;
			},
		};
		const camera = {
			fov: 50,
			lensShift: [0, 0],
			getParent: () => null,
			getPosition() {},
			getRotation() {},
		};
		const shimmer = createIslandShimmer(
			{ post, quality } as unknown as SketchContext,
			camera as unknown as PerspectiveCamera,
		);
		const after = (dt: number, hours?: number) => {
			shimmer.update(dt, hours);
			return sent;
		};
		expect(after(0, HOURS.Midday)).toBe(1);
		expect(after(0.5, HOURS.Dusk)).toBe(0.75);
		expect(after(10, HOURS.Dusk)).toBe(0);
		expect(after(0.5, HOURS.Midday)).toBe(0.25);
		expect(after(0.01)).toBe(0);
		quality.preset = 'low';
		expect(after(0, HOURS.Midday)).toBe(0);
		quality.preset = 'medium';
		expect(after(0, HOURS.Midday)).toBe(1);
	});

	it('leaves the frame at Low, and draws alike on the other presets', () => {
		expect(shimmerAt(HOURS.Midday, 'low')).toBe(0);
		for (const preset of ['medium', 'high', 'ultra'] as const)
			expect(shimmerAt(HOURS.Midday, preset)).toBe(1);
	});
});
