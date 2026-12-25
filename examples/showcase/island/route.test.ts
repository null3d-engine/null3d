// The tour's checks that need no GPU: its whole path keeps clear of the island's trees, lamps, parks,
// shore and traffic. The film flies its path as it is written, and nothing on the page stops it.
import { describe, expect, it } from 'bun:test';
import { routePosition, routeTimeline } from '../../lib/cinematic';
import { SQUARE } from './ground';
import { CYPRESS, drawnGround, fillSpots, OAK, OLIVE, treeSpots, UMBRELLA } from './plan';
import { SHOTS } from './sketch';
import {
	clearOfWalls,
	HULL_HALF,
	mooringSpots,
	parasolSpots,
	parkPlans,
	streetLampPlaces,
} from './town';
import { type Pose, pathAt, planTraffic } from './traffic';
import { edgeScrub } from './trees';

/** The time between two places of the path that the checks measure from, in seconds. */
const STEP = 0.05;
/** The least room between the camera and any solid, in meters: more than its near plane shows. */
const CLEAR = 1;
/** The least room between the camera and a tree's leaves, in meters: past its near plane. */
const BRUSH = 0.3;
/** The roof of each kind of vehicle over the road, and the room that the camera keeps over it, in meters. */
const ROOF = { car: 1.46, bus: 2.82 } as const;
const OVER_ROOF = 0.8;
/** The side of a cell of the path's grid, in meters. */
const CELL = 16;

type Eye = readonly [x: number, y: number, z: number, at: number];

/** The camera's places along the whole tour, by a coarse grid. */
const cells = new Map<string, Eye[]>();
{
	const route = routeTimeline(SHOTS);
	const pose = new Float32Array(6);
	for (let at = 0; at < route.total; at += STEP) {
		routePosition(route, at, pose);
		const eye: Eye = [pose[0] as number, pose[1] as number, pose[2] as number, at];
		const key = `${Math.floor(eye[0] / CELL)},${Math.floor(eye[2] / CELL)}`;
		const cell = cells.get(key);
		if (cell) cell.push(eye);
		else cells.set(key, [eye]);
	}
}

/** The camera's places within a reach of a point, seen from above. */
function* near(x: number, z: number, reach: number): Generator<Eye> {
	for (let i = Math.floor((x - reach) / CELL); i <= Math.floor((x + reach) / CELL); i++)
		for (let j = Math.floor((z - reach) / CELL); j <= Math.floor((z + reach) / CELL); j++)
			for (const eye of cells.get(`${i},${j}`) ?? [])
				if (Math.hypot(eye[0] - x, eye[2] - z) <= reach) yield eye;
}

/** The least room found so far to one kind of solid, and where the tour finds it. */
interface Least {
	room: number;
	where: string;
}
const least = (): Least => ({ room: Number.POSITIVE_INFINITY, where: 'nowhere' });
function keepLeast(into: Least, room: number, [x, y, z, at]: Eye): void {
	if (room >= into.room) return;
	into.room = room;
	into.where = `${at.toFixed(1)} s, at ${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`;
}

/** Measures the tour against a tree's round crown, which leaves may brush but never fill the view. */
function measureCrown(
	into: Least,
	{ x, y, z }: { x: number; y: number; z: number },
	radius: number,
	foot: number,
	top: number,
): void {
	const [middle, half] = [(foot + top) / 2, (top - foot) / 2];
	for (const eye of near(x, z, radius + 6)) {
		const aside = Math.hypot(eye[0] - x, eye[2] - z) / radius;
		const over = (eye[1] - y - middle) / half;
		keepLeast(into, (Math.hypot(aside, over) - 1) * Math.min(radius, half), eye);
	}
}

/** Measures the tour against an upright round solid, from its foot to its top. */
function measureRound(
	into: Least,
	{ x, z }: { x: number; z: number },
	radius: number,
	foot: number,
	top: number,
): void {
	for (const eye of near(x, z, radius + 6)) {
		const aside = Math.max(0, Math.hypot(eye[0] - x, eye[2] - z) - radius);
		const over = Math.max(0, eye[1] - top, foot - eye[1]);
		keepLeast(into, Math.hypot(aside, over), eye);
	}
}

/**
 * Each kind of tree, in meters for each unit of its scale: its crown's radius, the heights of the
 * crown's foot and top, and its trunk's radius.
 */
const TREES: Record<number, readonly [crown: number, foot: number, top: number, trunk: number]> = {
	[CYPRESS]: [1.25, 0, 13.6, 0.5],
	[UMBRELLA]: [7.1, 7, 13.9, 0.6],
	[OLIVE]: [4.6, 2.4, 7, 0.6],
	[OAK]: [5.1, 3.4, 10.4, 0.6],
};
/** A park pavilion's radius and height, and the height of a yacht's mast over the sea, in meters. */
const PAVILION = [5, 7.7] as const;
const MAST = 14;
/** How much larger the square's old trees stand than the plan's scale says. */
const OLD = 1.28;

function expectClear({ room, where }: Least, solid: string, clear = CLEAR): void {
	expect(room, `the tour nears ${solid} at ${where}`).toBeGreaterThan(clear);
}

describe("the tour's path", () => {
	it('keeps clear of every tree', () => {
		const crowns = least();
		const trunks = least();
		for (const spot of clearOfWalls()([...treeSpots(), ...fillSpots(), ...edgeScrub()])) {
			const size = TREES[spot.kind] as (typeof TREES)[number];
			const inSquare = Math.hypot(spot.x - SQUARE.x, spot.z - SQUARE.z) < 45;
			const scale = spot.scale * (inSquare ? OLD : 1);
			const [crown, foot, top, trunk] = size.map((n) => n * scale) as [
				number,
				number,
				number,
				number,
			];
			measureCrown(crowns, spot, crown, foot, top);
			measureRound(trunks, spot, trunk, spot.y, spot.y + top);
		}
		expectClear(crowns, "a tree's crown", BRUSH);
		expectClear(trunks, "a tree's trunk");
	});

	it("keeps clear of the street lamps and of the parks' pavilions, lamps and hedges", () => {
		const lamps = least();
		for (const lamp of streetLampPlaces()) measureRound(lamps, lamp, 0.4, lamp.y, lamp.y + 4.4);
		expectClear(lamps, 'a street lamp');
		const parks = least();
		for (const { gazebo, lamps: lights, hedges } of parkPlans()) {
			measureRound(parks, gazebo, PAVILION[0], gazebo.y, gazebo.y + PAVILION[1]);
			for (const light of lights) measureRound(parks, light, 0.4, light.y, light.y + 4.4);
			for (const hedge of hedges)
				measureRound(parks, hedge, 2.5 * hedge.scale, hedge.y, hedge.y + 4 * hedge.scale);
		}
		expectClear(parks, 'a park');
	});

	it('keeps clear of the parasols on the beach and of the moored boats', () => {
		const shore = least();
		for (const spot of parasolSpots()) {
			const foot = drawnGround(spot.x, spot.z);
			measureRound(shore, spot, 1.6, foot, foot + 3);
		}
		for (const [x, z] of mooringSpots()) measureRound(shore, { x, z }, HULL_HALF[1], 0, MAST);
		expectClear(shore, 'a parasol or a boat');
	});

	it('leaves room above every road, wherever the traffic stands when it passes', () => {
		// A visitor can stop the tour and start it again, so any vehicle can be anywhere on its way.
		const roads = least();
		const spot: Pose = { x: 0, y: 0, z: 0, yaw: 0 };
		for (const car of planTraffic({}).vehicles)
			for (const { route, lateral } of car.runs ?? [car]) {
				const reach = Math.abs(lateral) + car.halfWidth + OVER_ROOF;
				for (let along = 0; along < route.length; along += 1) {
					pathAt(route, along, spot);
					for (const eye of near(spot.x, spot.z, reach))
						keepLeast(roads, eye[1] - spot.y - ROOF[car.kind], eye);
				}
			}
		expect(roads.room).toBeLessThan(Number.POSITIVE_INFINITY);
		expectClear(roads, "a vehicle's roof", OVER_ROOF);
	});
});
