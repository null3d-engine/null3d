// The town's night: most houses light their windows at dusk, about a third stay lit from bedtime
// until the morning, and none while the town's lamps are out. The roads' shoulders keep under the asphalt,
// and the retaining walls stand free of soil, trees and roads.
import { describe, expect, it } from 'bun:test';
import {
	doorOf,
	faceHeight,
	faceSpan,
	fillSpots,
	groundHeight,
	LOTS,
	NEAR_GRID,
	roadEdge,
	shrubSpots,
	treeSpots,
} from './plan';
import {
	clearOfWalls,
	gardenFootScrub,
	lowestOver,
	onRetainingWall,
	plantedGround,
	plantFoot,
	roadMesh,
	stoneWalls,
	streetLampPlaces,
	wallClearGround,
	wallEndScrub,
	windowsLit,
} from './town';

/** How far a shoulder may rise over the asphalt round it on a slope, in meters. */
const SHOULDER_SLACK = 0.05;

describe("the houses' windows", () => {
	it('light in most houses from dusk', () => {
		expect(windowsLit(true, 18.4)).toBeGreaterThan(0.5);
		expect(windowsLit(true, 22.99)).toBeGreaterThan(0.5);
	});

	it('stay lit in fewer houses from bedtime until the morning', () => {
		for (const hour of [23, 0.5, 3]) {
			expect(windowsLit(true, hour)).toBeGreaterThan(0);
			expect(windowsLit(true, hour)).toBeLessThan(0.4);
		}
	});

	it('stay out while the town lamps are not lit', () => {
		expect(windowsLit(false, 20)).toBe(0);
	});
});

describe('the roads', () => {
	it("lets no shoulder stand over another road's asphalt", () => {
		const { tar, kerbs, verges } = roadMesh();
		const asphalt = lowestOver(tar, 0);
		const bad: string[] = [];
		for (const { positions, indices } of [kerbs, verges])
			for (let k = 0; k < indices.length; k += 3) {
				const corners = [0, 1, 2].map((i) => (indices[k + i] as number) * 3);
				const [x, y, z] = [0, 1, 2].map(
					(axis) => corners.reduce((sum, at) => sum + (positions[at + axis] as number), 0) / 3,
				) as [number, number, number];
				// The asphalt's worn edge shows the shoulder beside it, so only its inner part counts.
				if (roadEdge(x, z) < -0.6 && y > asphalt(x, z) + SHOULDER_SLACK)
					bad.push(`${x.toFixed(0)},${z.toFixed(0)}`);
			}
		expect(bad).toEqual([]);
	});
});

describe("the plants' feet", () => {
	it('never hang over the drawn ground', () => {
		const foot = plantFoot();
		const drawn = wallClearGround();
		const held = plantedGround();
		const off = [
			...clearOfWalls()([...treeSpots(), ...fillSpots()]),
			...shrubSpots(),
			...wallEndScrub(),
			...gardenFootScrub(),
		].flatMap(({ x, z, scale }) => {
			const ground = groundHeight(x, z);
			const soil = held(x, z, ground);
			const [low] = soil > ground ? [soil] : faceSpan(x, z, NEAR_GRID, drawn);
			const over = foot(x, z, 0.55 * scale) - low;
			return over > 0.15 ? [`${over.toFixed(2)} m at ${x}, ${z}`] : [];
		});
		expect(off).toEqual([]);
	});
});

describe('the retaining walls', () => {
	const { retaining } = stoneWalls();
	/** Places along the walls, each with the way off its road and the height of the road there. */
	const places = retaining.flatMap((a, k) => {
		const c = retaining[k + 1];
		if (c?.run !== a.run) return [];
		return [0, 0.25, 0.5, 0.75].map((t) => ({
			x: a.x + (c.x - a.x) * t,
			z: a.z + (c.z - a.z) * t,
			out: a.out,
			road: (a.top - a.high) * (1 - t) + (c.top - c.high) * t,
		}));
	});

	it('stand free, with level soil before them', () => {
		const drawn = wallClearGround();
		const buried = places.flatMap(({ x, z, out, road }) => {
			const over = Math.max(
				...[0.35, 0.8, 1.3].map((d) =>
					faceHeight(x - out[0] * d, z - out[1] * d, NEAR_GRID, drawn),
				),
			);
			return over > road + 0.15 ? [`${(over - road).toFixed(2)} m at ${x}, ${z}`] : [];
		});
		expect(places.length).toBeGreaterThan(1000);
		expect(buried).toEqual([]);
	});

	it('leave their road its width, and stand clear of every lamp and door', () => {
		expect(Math.min(...places.map(({ x, z }) => roadEdge(x, z)))).toBeGreaterThan(2);
		const near = onRetainingWall();
		expect(streetLampPlaces().filter(({ x, z }) => near(x, z)).length).toBe(0);
		expect(LOTS.map(doorOf).filter(({ x, z }) => near(x, z, 1)).length).toBe(0);
	});

	it('have no tree in them or close before them', () => {
		const near = onRetainingWall();
		expect(clearOfWalls()(treeSpots()).filter(({ x, z }) => near(x, z)).length).toBe(0);
	});
});
