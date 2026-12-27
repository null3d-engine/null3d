// The ferns and the sedges that are built in code: each shape is its own, stands on its foot and keeps
// within the room that the planting gives its kind.
import { expect, test } from 'bun:test';
import { azalea, clippedShrub, fern, hanger, LEAFY_SHAPES, sedge, shrub } from './fronds';
import { SIZES } from './valley';

for (const [kind, build] of [
	['fern', fern],
	['sedge', sedge],
	['low-shrub', shrub],
	['clipped-shrub', clippedShrub],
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
	['sedge', sedge],
	['low-shrub', shrub],
	['clipped-shrub', clippedShrub],
	['azalea', azalea],
	['hanger', hanger],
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

test('the plant on the wall grows out from the rock and hangs below its root, each shape its own way', () => {
	const hangs: number[] = [];
	for (let shape = 0; shape < LEAFY_SHAPES; shape++) {
		const at = hanger(shape).positions as Float32Array;
		let [out, back, down] = [0, 0, 0];
		for (let v = 0; v < at.length; v += 3) {
			out = Math.max(out, at[v + 2] as number);
			back = Math.min(back, at[v + 2] as number);
			down = Math.min(down, at[v + 1] as number);
		}
		expect(out, 'its reach out from the rock').toBeGreaterThan(-back);
		hangs.push(-down);
	}
	expect(Math.max(...hangs)).toBeGreaterThan(0.8);
	expect(Math.min(...hangs)).toBeLessThan(0.6 * Math.max(...hangs));
});
