// The growth at the foot of the town's walls comes from the house plan. It hugs the walls, leaves the
// doors free and stands where the ground lets it.
import { describe, expect, it } from 'bun:test';
import { HOUSE_KINDS } from './kit';
import { DOORS } from './objects';
import { bankGrowth, fieldStone, insideHouses, pavingEdge, wallFoot } from './weeds';

const lots = HOUSE_KINDS.map((_, kind) => ({ x: 0, y: 0, z: kind * 100, yaw: 0, kind }));
const flat = () => 0;
const open = () => true;

describe('the foot of a wall', () => {
	const { tufts, grit } = wallFoot(lots, flat, open);

	it('grows tufts and gathers grit at every kind of house', () => {
		lots.forEach((lot) => {
			const near = ({ z }: { z: number }) => Math.abs(z - lot.z) < 50;
			expect(tufts.filter(near).length).toBeGreaterThan(3);
			expect(grit.filter(near).length).toBeGreaterThan(20);
		});
	});

	it('stands outside every block of its house, within a hand of a wall', () => {
		for (const spot of [...tufts, ...grit]) {
			const kind = Math.round(spot.z / 100);
			const z = spot.z - kind * 100;
			const away = (HOUSE_KINDS[kind]?.blocks ?? []).map(([x0, z0, x1, z1]) =>
				Math.hypot(Math.max(x0 - spot.x, 0, spot.x - x1), Math.max(z0 - z, 0, z - z1)),
			);
			const nearest = Math.min(...away);
			expect(nearest).toBeGreaterThan(0.05);
			expect(nearest).toBeLessThan(0.2);
		}
	});

	it('leaves the ground before a door bare', () => {
		for (const spot of [...tufts, ...grit]) {
			const kind = Math.round(spot.z / 100);
			const [across, forward] = DOORS[kind] ?? [0, 4];
			expect(Math.hypot(spot.x - across, spot.z - kind * 100 - forward)).toBeGreaterThan(0.8);
		}
	});

	it('stands nothing in the road or under a wall that ends above the ground', () => {
		expect(wallFoot(lots, flat, () => false).grit).toEqual([]);
		expect(wallFoot(lots, () => -3, open).tufts).toEqual([]);
	});
});

describe('the banks between the houses', () => {
	const circle = { x: 0, z: 0, radius: 30 };
	const ground = { height: flat, free: (x: number) => x > -10 };
	const { tufts, grit, stones, leaves, flowers, shrubs } = bankGrowth(circle, ground, (x) =>
		x > 20 ? 1 : 0,
	);

	it('grows grass, flowers, stones and shrubs on the free ground of the circle alone', () => {
		for (const list of [tufts, grit, stones, leaves, flowers, shrubs])
			expect(list.length).toBeGreaterThan(5);
		for (const spot of [...tufts, ...grit, ...leaves, ...flowers, ...shrubs]) {
			expect(Math.hypot(spot.x, spot.z)).toBeLessThanOrEqual(circle.radius);
			expect(spot.x).toBeGreaterThan(-10);
		}
	});

	it('leaves a footpath to its grit', () => {
		expect([...tufts, ...leaves, ...flowers, ...shrubs].filter((spot) => spot.x > 20)).toEqual([]);
		expect(grit.filter((spot) => spot.x > 20).length).toBeGreaterThan(5);
	});

	it('blooms where a group is named, and only on free ground', () => {
		const posy = { z: 0, count: 20, bloom: 'poppy' } as const;
		const { blooms } = bankGrowth(circle, ground, () => 0, undefined, [
			{ ...posy, x: 5 },
			{ ...posy, x: -10 },
			{ ...posy, x: -25 },
		]);
		const [inside, edge] = [
			blooms.poppy.filter((spot) => spot.x > 0),
			blooms.poppy.filter((spot) => spot.x <= 0),
		];
		expect(inside.length).toBe(20);
		expect(edge.length).toBeGreaterThan(0);
		expect(edge.length).toBeLessThan(20);
		expect(edge.every((spot) => spot.x > -10)).toBe(true);
		expect(blooms.chamomile).toEqual([]);
	});

	it('lets few stones lie on a slope, and none stand on the ground', () => {
		const steep = bankGrowth(circle, { ...ground, height: (x) => x * 0.6 }, () => 0);
		const level = bankGrowth(circle, ground, () => 0);
		expect(steep.stones.length).toBeLessThan(level.stones.length / 3);
		for (const stone of level.stones) expect(stone.y).toBeLessThan(0);
	});
});

describe('the edge of the paving', () => {
	const floor = { x: 5, z: -3, halfX: 12, halfZ: 8 };
	const { tufts, grit } = pavingEdge(floor, { height: flat, free: (_, z) => z < 0 }, () => 0.04);
	/** How far a spot lies out from the paving, and below zero how far in. */
	const out = (spot: { x: number; z: number }) =>
		Math.max(Math.abs(spot.x - floor.x) - floor.halfX, Math.abs(spot.z - floor.z) - floor.halfZ);

	it('roots its grass in the soil by the edge and scatters grit a step inside it', () => {
		for (const spot of tufts) expect(out(spot)).toBeGreaterThan(0.09);
		for (const spot of tufts) expect(out(spot)).toBeLessThan(0.45);
		for (const spot of grit) expect(out(spot)).toBeLessThanOrEqual(1e-6);
		for (const spot of grit) expect(out(spot)).toBeGreaterThan(-0.9);
	});

	it('leaves an edge free where a wall or a road meets it', () => {
		for (const spot of [...tufts, ...grit]) expect(spot.z).toBeLessThan(0.7);
	});
});

describe('the houses that a place may lie in', () => {
	it('holds each house by its own walls, turned as it stands', () => {
		const inside = insideHouses([{ x: 50, y: 0, z: 20, yaw: Math.PI / 2, kind: 0 }], 0);
		const [x0, z0, x1, z1] = HOUSE_KINDS[0]?.blocks[0] ?? [0, 0, 0, 0];
		const [u, v] = [(x0 + x1) / 2, z1 - 0.1];
		expect(inside(50 + v, 20 - u)).toBe(true);
		expect(inside(50 + z1 + 0.1, 20 - u)).toBe(false);
		expect(inside(50 + z0 - 40, 20)).toBe(false);
	});
});

describe('a loose stone', () => {
	const { positions, indices, colors } = fieldStone();

	it('is a closed skin whose faces look away from its middle', () => {
		const at = (k: number) => positions.slice(k * 3, k * 3 + 3) as [number, number, number];
		for (let k = 0; k < indices.length; k += 3) {
			const [a, b, c] = [0, 1, 2].map((i) => at(indices[k + i] as number)) as [
				[number, number, number],
				[number, number, number],
				[number, number, number],
			];
			const [u, v] = [b.map((n, i) => n - (a[i] as number)), c.map((n, i) => n - (a[i] as number))];
			const [ux, uy, uz] = u as [number, number, number];
			const [vx, vy, vz] = v as [number, number, number];
			const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
			// The triangles at the two poles have no area.
			expect(normal.reduce((sum, n, i) => sum + n * (a[i] as number), 0)).toBeGreaterThan(-1e-9);
		}
	});

	it('is darker at its foot, where the soil clings to it', () => {
		const mean = (low: boolean) => {
			const rows = Array.from({ length: positions.length / 3 }, (_, k) => k).filter(
				(k) => (positions[k * 3 + 1] as number) < -0.3 === low,
			);
			return rows.reduce((sum, k) => sum + (colors[k * 3] as number), 0) / rows.length;
		};
		expect(mean(true)).toBeLessThan(mean(false) * 0.85);
	});
});
