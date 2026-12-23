// The ferns and the hostas that are built in code: each shape is its own, stands on its foot and keeps
// within the room that the planting gives its kind.
import { expect, test } from 'bun:test';
import { TUFT_LEVELS } from './cover';
import { fern, grassTuft, hosta, LEAFY_SHAPES, shrub } from './fronds';
import { SIZES } from './valley';

for (const [kind, build] of [
	['fern', fern],
	['hosta', hosta],
	['low-shrub', shrub],
] as const)
	test(`each shape of ${kind} differs and keeps within its room`, () => {
		const sums = new Set<number>();
		for (let shape = 0; shape < LEAFY_SHAPES; shape++) {
			const { positions, colors, indices } = build(shape);
			const at = positions as Float32Array;
			let sum = 0;
			for (let v = 0; v < at.length; v += 3) {
				const [x, y, z] = [at[v] as number, at[v + 1] as number, at[v + 2] as number];
				sum += x + 3 * y + 7 * z;
				expect(Math.hypot(x, z)).toBeLessThan(SIZES[kind].reach * 1.1);
				expect(y).toBeLessThan(SIZES[kind].height * 1.2);
				expect(y).toBeGreaterThan(-0.25);
			}
			sums.add(sum);
			expect(Math.min(...(colors as Float32Array))).toBeGreaterThan(0);
			expect(Math.max(...(indices as Uint32Array))).toBeLessThan(at.length / 3);
		}
		expect(sums.size).toBe(LEAFY_SHAPES);
	});

for (const [kind, build] of [
	['fern', fern],
	['hosta', hosta],
	['low-shrub', shrub],
] as const)
	test(`each simpler ${kind} holds about half the triangles and keeps the plant's outline`, () => {
		const reachOf = ({ positions }: { positions?: unknown }) => {
			const at = positions as Float32Array;
			let reach = 0;
			for (let v = 0; v < at.length; v += 3)
				reach = Math.max(reach, Math.hypot(at[v] as number, at[v + 2] as number));
			return reach;
		};
		for (let shape = 0; shape < LEAFY_SHAPES; shape++) {
			const levels = ([0, 1, 2] as const).map((level) => build(shape, level));
			const triangles = levels.map(({ indices }) => (indices as Uint32Array).length / 3);
			expect(triangles[1] as number).toBeLessThan((triangles[0] as number) * 0.62);
			expect(triangles[2] as number).toBeLessThan((triangles[1] as number) * 0.7);
			for (const level of levels)
				expect(
					Math.abs(reachOf(level) - reachOf(levels[0] as (typeof levels)[number])),
				).toBeLessThan(0.12);
		}
	});

test('the triangle budget counts a tuft of low grass as it is built', () => {
	for (const level of [0, 1] as const)
		expect((grassTuft(0, level).indices as Uint32Array).length / 3).toBe(
			TUFT_LEVELS.triangles[level] as number,
		);
});
