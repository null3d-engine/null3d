// The town's night: most houses light their windows at dusk, about a third stay lit from bedtime
// until the morning, and none while the town's lamps are out. The roads' shoulders keep under the asphalt,
// and the retaining walls stand free of soil, trees and roads. Loose stones and the rock of the
// banks reach into the ground, and scrub grows on the rock's ledges. The harbour stays deep at its quay.
import { describe, expect, it } from 'bun:test';
import {
	type Material,
	type SketchContext,
	type StandardValues,
	type Vec3,
	vec3,
} from '@null3d/engine';
import { hewnBlock, isCap, mortarBed, STONE_FORMS, wallStones } from './capstones';
import { cliffPatch, ledgeScrub } from './cliff-shape';
import { QUAY_FROM, QUAY_TO, quayWallZ, SEA_LEVEL } from './island';
import type { Build } from './kit';
import {
	DRAWN_GRIDS,
	doorOf,
	drawnGround,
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
import { quaysideMesh } from './quayside';
import {
	clearOfWalls,
	cutStones,
	gardenFootScrub,
	harbourStone,
	hexByQuality,
	knobPlan,
	lowestOver,
	onRetainingWall,
	plantedGround,
	plantFoot,
	roadMesh,
	stoneGap,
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

/**
 * How many triangles of a mesh lie behind one that faces the other way in the same plane. Of two such
 * faces, the hidden one throws its shadow on the one that shows. `upright` leaves out level faces.
 */
function doubledFaces({ positions, indices }: Build, upright = false): number {
	const corner = (k: number) => positions.slice(k * 3, k * 3 + 3) as unknown as Vec3;
	const planes = new Map<string, { corners: Vec3[]; normal: Vec3; side: number }[]>();
	for (let k = 0; k < indices.length; k += 3) {
		const corners = [0, 1, 2].map((n) => corner(indices[k + n] as number)) as [Vec3, Vec3, Vec3];
		const normal = crossOf(corners[0], corners[1], corners[2]);
		if (vec3.length(normal) < 1e-6) continue;
		vec3.normalize(normal, normal);
		if (upright && Math.abs(normal[1]) > 0.9) continue;
		// Both faces of a plane share the normal whose first large part is positive.
		const side = Math.sign([...normal].find((part) => Math.abs(part) > 0.02) as number);
		const at = vec3.dot(normal, corners[0]) * side;
		const key = [...normal.map((part) => part * side * 50), at * 50].map(Math.round).join(' ');
		planes.set(key, [...(planes.get(key) ?? []), { corners, normal, side }]);
	}
	let doubled = 0;
	for (const faces of planes.values())
		for (const face of faces) {
			const middle = vec3.create();
			for (const p of face.corners) vec3.scaleAndAdd(middle, middle, p, 1 / 3);
			doubled += Number(
				faces.some(
					({ corners, normal, side }) =>
						side !== face.side &&
						corners.every((p, k) => {
							const across = crossOf(p, corners[(k + 1) % 3] as Vec3, middle);
							return vec3.dot(across, normal) > 1e-6;
						}),
				),
			);
		}
	return doubled;
}

/** The cross product of a corner's two ways, to `a` and to `b`. */
function crossOf(from: Vec3, a: Vec3, b: Vec3): Vec3 {
	return vec3.cross(
		vec3.create(),
		vec3.sub(vec3.create(), a, from),
		vec3.sub(vec3.create(), b, from),
	);
}

describe("the town's stone work", () => {
	it('draws each face once, so no hidden face shades the one that shows', () => {
		const { paving, walls } = harbourStone();
		// A field wall steps down a slope in blocks, and one block's underside lies on the next one's top.
		const doubled = {
			paving: doubledFaces(paving),
			walls: doubledFaces(walls),
			quayside: doubledFaces(quaysideMesh()),
			fieldWalls: doubledFaces(stoneWalls().mesh, true),
		};
		expect(doubled).toEqual({ paving: 0, walls: 0, quayside: 0, fieldWalls: 0 });
	});
});

describe('the harbour', () => {
	it('keeps the bed deep right before the quay at every grid that the ground draws', () => {
		for (const cells of DRAWN_GRIDS)
			for (let x = QUAY_FROM + 1; x < QUAY_TO; x++)
				expect(faceHeight(x, quayWallZ(x) + 1, cells, groundHeight)).toBeLessThan(SEA_LEVEL - 2);
	});
});

describe('the stones and the rock of the banks', () => {
	it('seat every loose stone with its whole back in the ground', () => {
		const stones = [...knobPlan().rocks, ...cutStones()];
		expect(stones.length).toBeGreaterThan(1000);
		expect(stones.filter((stone) => stoneGap(stone) > 0)).toEqual([]);
	});

	it('fill the joints of the loose stones with mortar that stays behind their faces', () => {
		const stones = stoneWalls().tops.flatMap(wallStones);
		expect(stones.length).toBeGreaterThan(1000);
		for (const stone of stones) {
			const [long, high, deep] = stone.sides;
			if (!isCap(stone)) continue;
			// It reaches past the stone along the row, and stays behind its faces.
			const bed = mortarBed(stone).sides;
			expect(Math.min(...bed)).toBeGreaterThan(0);
			expect(bed[0]).toBeGreaterThan(long);
			expect(bed[1]).toBeLessThan(high);
			expect(bed[2]).toBeLessThan(deep);
		}
	});

	it('have whole shapes that keep to their own meter', () => {
		for (let form = 0; form < STONE_FORMS; form++)
			for (const parts of [1, 4]) {
				const { positions, uvs } = hewnBlock(parts, form, [1, 1, 1]);
				expect([...positions, ...uvs].every(Number.isFinite)).toBe(true);
				expect(Math.max(...positions.map(Math.abs))).toBeLessThanOrEqual(0.5);
			}
	});

	it('hide every edge of the rock skin under the ground', () => {
		const { positions, colors, indices } = cliffPatch(
			-48,
			-192,
			96,
			onRetainingWall(),
		) as NonNullable<ReturnType<typeof cliffPatch>>;
		expect(indices.length).toBeGreaterThan(1000);
		const over: number[] = [];
		let edges = 0;
		for (let k = 0; k < positions.length; k += 3) {
			if ((colors[k] as number) > 0) continue;
			edges++;
			const [x, y, z] = positions.subarray(k, k + 3) as unknown as [number, number, number];
			if (y > drawnGround(x, z)) over.push(y - drawnGround(x, z));
		}
		expect(edges).toBeGreaterThan(10);
		expect(over).toEqual([]);
	});

	it('grow scrub on the ledges, none of it in the ground behind the rock', () => {
		const spots = ledgeScrub(onRetainingWall());
		expect(spots.length).toBeGreaterThan(100);
		for (const { x, y, z } of spots) expect(y).toBeGreaterThan(groundHeight(x, z) - 0.2);
	});
});

describe('the tiled surfaces’ hex tiling', () => {
	it('turns it off at Low and the governor’s lowest tier, and on otherwise', () => {
		const changes: unknown[] = [];
		const material = {
			set: (options: unknown) => changes.push(options),
		} as unknown as Material<StandardValues>;
		let report: ((quality: { preset: string; governor: { lowest: boolean } }) => void) | undefined;
		const quality = {
			preset: 'high',
			governor: { lowest: false },
			onChange: (handler: typeof report) => {
				report = handler;
				return () => {};
			},
		};
		hexByQuality({ quality } as unknown as Pick<SketchContext, 'quality'>, material);
		expect(changes).toEqual([{ hexTiling: true }]);
		report?.({ preset: 'low', governor: { lowest: false } });
		expect(changes.at(-1)).toEqual({ hexTiling: false });
		report?.({ preset: 'high', governor: { lowest: true } });
		expect(changes.at(-1)).toEqual({ hexTiling: false });
		report?.({ preset: 'medium', governor: { lowest: false } });
		expect(changes.at(-1)).toEqual({ hexTiling: true });
		// A cost run leaves it out on every preset.
		hexByQuality({ quality } as unknown as Pick<SketchContext, 'quality'>, material, false);
		report?.({ preset: 'ultra', governor: { lowest: false } });
		expect(changes.at(-1)).toEqual({ hexTiling: false });
	});
});
