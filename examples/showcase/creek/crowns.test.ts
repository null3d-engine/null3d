import { describe, expect, it, test } from 'bun:test';
import { crownBalls, standCrowns } from './crowns';
import { SIZES, type Spot, type TreeKind } from './valley';

const maple: Spot<TreeKind> = { kind: 'maple', x: 3, y: 1, z: -2, yaw: 0, size: 1, color: 'red' };

/** The balls of one tree alone. */
const ballsOf = (tree: Spot<TreeKind>) => crownBalls({ trees: [tree], plants: [] });

/** The share of straight rays from below that pass between the balls, over the middle of a crown. */
function openShare(tree: Spot<TreeKind>, reach: number): number {
	const balls = ballsOf(tree);
	const steps = 60;
	let open = 0;
	for (let i = 0; i < steps; i++)
		for (let k = 0; k < steps; k++) {
			const x = tree.x + reach * ((2 * (i + 0.5)) / steps - 1);
			const z = tree.z + reach * ((2 * (k + 0.5)) / steps - 1);
			if (balls.every(({ at, radius }) => Math.hypot(at[0] - x, at[2] - z) > radius)) open++;
		}
	return open / steps ** 2;
}

describe('crownBalls', () => {
	it('leaves as little of the sky open under a maple as its leaves do', () => {
		expect(openShare(maple, 2)).toBeLessThan(0.15);
	});

	it('leaves more of the sky open under a pine than under a maple', () => {
		const pine: Spot<TreeKind> = { ...maple, kind: 'pine-tall', color: undefined };
		expect(openShare(pine, 1.5)).toBeGreaterThan(0.15);
	});

	it('shades the ground under a shrub, and gives a fern no balls', () => {
		const plant = { x: 3, y: 1, z: -2, yaw: 0, size: 1 };
		const shrub = crownBalls({ trees: [], plants: [{ ...plant, kind: 'clipped-shrub' }] });
		expect(shrub.length).toBeGreaterThan(10);
		const { height } = SIZES['clipped-shrub'];
		for (const { at } of shrub) {
			expect(at[1]).toBeGreaterThan(1);
			expect(at[1]).toBeLessThan(1 + height);
		}
		expect(crownBalls({ trees: [], plants: [{ ...plant, kind: 'fern' }] })).toEqual([]);
	});

	it('gives a bare maple no crown', () => {
		expect(ballsOf({ ...maple, color: 'bare' })).toEqual([]);
	});

	it('grows and moves with its tree', () => {
		const small = ballsOf(maple);
		const large = ballsOf({ ...maple, x: 10, size: 2 });
		expect(large.length).toBe(small.length);
		for (const [k, { at, radius }] of large.entries()) {
			const from = small[k] as (typeof small)[number];
			expect(radius).toBeCloseTo(2 * from.radius);
			expect(at[0] - 10).toBeCloseTo(2 * (from.at[0] - 3));
			expect(at[1] - 1).toBeCloseTo(2 * (from.at[1] - 1));
		}
	});

	it('sends on a warm light that keeps the leaves of a red maple apart from those of a yellow one', () => {
		const [red] = ballsOf(maple);
		const [yellow] = ballsOf({ ...maple, color: 'yellow' });
		const warmth = (color: readonly number[]) => (color[0] as number) / (color[1] as number);
		expect(warmth(red?.color ?? [])).toBeGreaterThan(warmth(yellow?.color ?? []));
		expect(warmth(yellow?.color ?? [])).toBeGreaterThan(1);
	});
});

test('a crown passes light down through its leaves in the first bounce alone', () => {
	const batch = {
		positions: new Float32Array(9999),
		scales: new Float32Array(9999),
		rotations: new Float32Array(13332),
		markDirty() {},
	};
	const ctx = {
		scene: { createInstances: () => batch },
		geometry: { sphere() {} },
		materials: { unlit() {} },
	};
	const { colorOf } = standCrowns(ctx as never, { trees: [maple], plants: [] });
	const own = colorOf(0, 1, 1);
	expect(colorOf(0, -1, 1)[0]).toBeCloseTo(own[0] * 4, 5);
	for (const bounce of [2, 5]) expect(colorOf(0, -1, bounce)).toEqual(own);
});
