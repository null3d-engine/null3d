// Each scene's Auto route against its Manual camera's bounds and its shadow range
// ([D-170](../../.dev/decisions/D-170-showcase-camera.md), owner's ruling). Every pose of
// the route lies inside the bounds, so taking the camera over at any moment never moves it, and the
// sun's shadow range reaches past the scene's core from every pose, so the core's shadows never
// vanish as the route draws back. The film takes the route's pose whatever stands there, so the tests
// here also prove that each route misses the scene's solid objects.
import { describe, expect, it } from 'bun:test';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { gardenPlaces } from '../showcase/creek/garden';
import * as creekLand from '../showcase/creek/land';
import * as creek from '../showcase/creek/sketch';
import * as islandPlace from '../showcase/island/island';
import { type Build, church, HOUSE_KINDS, keep, lighthouse } from '../showcase/island/kit';
import * as islandPlan from '../showcase/island/plan';
import * as island from '../showcase/island/sketch';
import {
	BOUNDED_POLAR_ANGLE,
	type CameraBounds,
	keepInside,
	routePosition,
	routeTimeline,
} from './cinematic';
import { placeText, routePlaces } from './route-poses';
import { createShadowRange, type ShadowReach } from './shadow-range';

/** How many points of the loop the checks sample, finely enough for the spline's bends. */
const SAMPLES = 2000;

/** The most acceleration of a route, in meters per second squared. A step at a join reads in the hundreds. */
const MOST_ACCELERATION = 20;
/** The most that the camera's speed changes between two frames at 60 frames a second, in meters a second. */
const MOST_SPEED_STEP = MOST_ACCELERATION / 60;
/** The most that the turning rate changes in a second, in degrees per second. */
const MOST_TURN_CHANGE = 60;

/** Each scene's route, its camera's bounds and the ground under them. */
const SCENES = [
	{
		name: 'island',
		sketch: island,
		ground: (x: number, z: number) => Math.max(islandPlan.groundHeight(x, z), 0),
	},
	{
		name: 'creek',
		sketch: creek,
		ground: creekLand.cameraFloor,
	},
];

/** The most that a tree on the island rises above where it stands, per unit of its scale, in meters. */
const TREE_RISE = 16;
/** How far the Island's route keeps from the middle of the highest tower, from its trees and from them. */
const TOWER_CLEARANCE = 40;
const TREE_CLEARANCE = 2;

describe("the island's close look at its highest tower", () => {
	const [towerX, towerZ] = islandPlace.SUMMITS[0] as readonly [number, number, number, number];
	const route = routeTimeline(island.SHOTS);
	const trees = [...islandPlan.treeSpots(), ...islandPlan.fillSpots()];
	const close: number[][] = [];
	const pose = new Float32Array(6);
	for (let step = 0; step <= SAMPLES; step++) {
		routePosition(route, (step / SAMPLES) * route.total, pose);
		const reach = Math.hypot((pose[0] as number) - towerX, (pose[2] as number) - towerZ);
		if (reach < 150) close.push([pose[0] as number, pose[1] as number, pose[2] as number, reach]);
	}

	it('comes close, and goes most of the way around the tower', () => {
		const [x, , z] = close.reduce((a, b) =>
			(a[3] as number) < (b[3] as number) ? a : b,
		) as number[];
		expect(Math.hypot((x as number) - towerX, (z as number) - towerZ)).toBeLessThan(70);
		const bearings = close
			.filter((p) => (p[3] as number) < 90)
			.map((p) =>
				Math.floor(
					(Math.atan2((p[0] as number) - towerX, (p[2] as number) - towerZ) + Math.PI) /
						(Math.PI / 4),
				),
			);
		expect(new Set(bearings).size).toBeGreaterThanOrEqual(6);
	});

	it('keeps clear of the tower, of the ground and of the tops of the trees it passes', () => {
		for (const [x, y, z, reach] of close as [number, number, number, number][]) {
			const where = `${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`;
			expect(reach, `the route nears the tower at ${where}`).toBeGreaterThan(TOWER_CLEARANCE);
			expect(
				y - islandPlan.groundHeight(x, z),
				`the route nears the ground at ${where}`,
			).toBeGreaterThan(5);
			for (const tree of trees)
				if (Math.hypot(tree.x - x, tree.z - z) < 8)
					expect(y, `the route nears a tree at ${where}`).toBeGreaterThan(
						tree.y + tree.scale * TREE_RISE + TREE_CLEARANCE,
					);
		}
	});
});

/** How far a route keeps from a solid object, in meters. */
const SOLID_CLEARANCE = 0.5;

/**
 * The tops of Creek's garden models over their own foot, in meters at their own size, as the model
 * files give them. The gate's counts the dragons on its ridge.
 */
const GARDEN_TOPS = { statue: 7.98, gate: 4.53, lantern: 2.78 } as const;

/** An upright box about a place: its near and far corners in its own frame, and its turn about y. */
interface Box {
	readonly name: string;
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly low: readonly [number, number, number];
	readonly high: readonly [number, number, number];
}

/** The box around some built parts, which stand at a place. */
function boxOf(
	name: string,
	parts: readonly Build[],
	[x, y, z]: readonly [number, number, number],
	yaw = 0,
): Box {
	const low: [number, number, number] = [Infinity, Infinity, Infinity];
	const high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	for (const { positions } of parts)
		for (const [k, value] of positions.entries()) {
			low[k % 3] = Math.min(low[k % 3] as number, value);
			high[k % 3] = Math.max(high[k % 3] as number, value);
		}
	return { name, x, y, z, yaw, low, high };
}

/** The solid objects of the island that a route could meet: its houses and its landmarks. */
function islandSolids(): Box[] {
	const { CHURCH_AT, KEEPS, LOTS } = islandPlan;
	const kinds = HOUSE_KINDS.map(({ walls, roof }) => boxOf('house', [walls, roof], [0, 0, 0]));
	const hall = church();
	const tower = keep();
	const mole = islandPlace.MOLES[0].b;
	return [
		...LOTS.map((lot) => ({
			...(kinds[lot.kind] as Box),
			x: lot.x,
			y: lot.y,
			z: lot.z,
			yaw: lot.yaw,
		})),
		boxOf(
			'church',
			[hall.stone, hall.roof],
			[CHURCH_AT.x, islandPlan.groundHeight(CHURCH_AT.x, CHURCH_AT.z), CHURCH_AT.z],
		),
		...KEEPS.map(([x, z, y]) => boxOf('keep', [tower], [x, y, z])),
		boxOf('lighthouse', [lighthouse()], [mole[0], 1.9, mole[1]]),
	];
}

describe('the routes miss the solid objects', () => {
	it('the island’s film keeps off the houses, the church, the keeps, the lighthouse, the ground and the sea', () => {
		const places = routePlaces(island.SHOTS);
		const solids = islandSolids();
		for (const place of places) {
			const { x, y, z } = place;
			expect(
				y - Math.max(islandPlan.groundHeight(x, z), islandPlace.SEA_LEVEL),
				`the film nears the ground at ${placeText(place)}`,
			).toBeGreaterThan(SOLID_CLEARANCE);
			for (const solid of solids) {
				const [dx, dz] = [x - solid.x, z - solid.z];
				const [c, s] = [Math.cos(solid.yaw), Math.sin(solid.yaw)];
				const own = [dx * c - dz * s, y - solid.y, dx * s + dz * c];
				const inside = own.every(
					(v, k) =>
						v > (solid.low[k] as number) - SOLID_CLEARANCE &&
						v < (solid.high[k] as number) + SOLID_CLEARANCE,
				);
				if (inside)
					expect.unreachable(
						`the film meets the ${solid.name} at ${solid.x.toFixed(1)}, ${solid.z.toFixed(1)}: ${placeText(place)}`,
					);
			}
		}
	});

	it('the creek’s film keeps off the statue, the gate, the lanterns and the rocks', () => {
		const { statue, gate, lanterns, rocks, ring } = gardenPlaces();
		// Each thing stands as an upright cylinder over its footprint, as tall as its model.
		const solids = [
			{ name: 'statue', top: GARDEN_TOPS.statue * statue.size, ...statue },
			{ name: 'gate', top: GARDEN_TOPS.gate * gate.size, ...gate },
			...lanterns.map((lantern) => ({
				name: 'lantern',
				top: GARDEN_TOPS.lantern * lantern.size,
				...lantern,
			})),
			...rocks.map((rock) => ({ name: 'rock', top: 4 * rock.size, ...rock })),
			...ring.map((rock) => ({ ...rock, name: 'rock', top: rock.top - rock.y })),
		];
		for (const place of routePlaces(creek.SHOTS))
			for (const solid of solids)
				if (
					place.y < solid.y + solid.top + SOLID_CLEARANCE &&
					Math.hypot(place.x - solid.x, place.z - solid.z) < solid.reach + SOLID_CLEARANCE
				)
					expect.unreachable(
						`the film meets the ${solid.name} at ${solid.x.toFixed(1)}, ${solid.z.toFixed(1)}: ${placeText(place)}`,
					);
	});
});

for (const { name, ground, sketch } of SCENES) {
	describe(`the ${name}'s route`, () => {
		const bounds: CameraBounds = {
			...sketch.BOUNDS,
			ground,
		};
		const route = routeTimeline(sketch.SHOTS);
		const pose = new Float32Array(6);
		const at = (step: number) => {
			routePosition(route, (step / SAMPLES) * route.total, pose);
			return {
				position: [pose[0], pose[1], pose[2]] as number[],
				target: [pose[3], pose[4], pose[5]] as number[],
			};
		};

		it('changes its speed and its turning smoothly, with no step at a join between shots', () => {
			const dt = 1 / 60;
			const frames = Math.round(route.total / dt);
			const speeds: number[] = [];
			const turns: number[] = [];
			const aim = (p: Float32Array) => {
				const d = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!];
				const size = Math.hypot(d[0]!, d[1]!, d[2]!);
				return d.map((v) => v / size);
			};
			routePosition(route, 0, pose);
			let [place, facing] = [[pose[0]!, pose[1]!, pose[2]!], aim(pose)];
			for (let k = 1; k <= frames; k++) {
				routePosition(route, k * dt, pose);
				const here = [pose[0]!, pose[1]!, pose[2]!];
				const looks = aim(pose);
				speeds.push(
					Math.hypot(here[0]! - place[0]!, here[1]! - place[1]!, here[2]! - place[2]!) / dt,
				);
				const cosine = looks[0]! * facing[0]! + looks[1]! * facing[1]! + looks[2]! * facing[2]!;
				turns.push((Math.acos(Math.min(1, cosine)) * (180 / Math.PI)) / dt);
				[place, facing] = [here, looks];
			}
			for (let k = 1; k < speeds.length; k++) {
				const at = `at ${(k * dt).toFixed(2)} s`;
				expect(Math.abs(speeds[k]! - speeds[k - 1]!), `the speed steps ${at}`).toBeLessThan(
					MOST_SPEED_STEP,
				);
				expect(Math.abs(turns[k]! - turns[k - 1]!) / dt, `the turning steps ${at}`).toBeLessThan(
					MOST_TURN_CHANGE,
				);
			}
		});

		it('stays inside the Manual camera’s bounds, so a takeover never moves the camera', () => {
			for (let step = 0; step <= SAMPLES; step++) {
				const { position, target } = at(step);
				const where = position.map((v) => v.toFixed(2)).join(', ');
				const [ox, oy, oz] = position.map((v, k) => v - (target[k] as number)) as number[];
				const distance = Math.hypot(ox as number, oy as number, oz as number);
				expect(distance, `the route stands ${distance.toFixed(1)} m back at ${where}`).toBeLessThan(
					bounds.distance,
				);
				const polar = Math.acos((oy as number) / distance);
				expect(polar, `the route looks up too steeply at ${where}`).toBeLessThan(
					BOUNDED_POLAR_ANGLE,
				);
				expect(
					keepInside(bounds, [...target], [...position]),
					`the bounds move the camera at ${where}`,
				).toBe(false);
			}
		});

		it('keeps the scene’s core inside the shadow range through the whole flight', () => {
			// A scene whose look is a capture of light casts no live shadows, so it declares no range.
			const reach =
				'SHADOW_REACH' in sketch
					? (sketch as { SHADOW_REACH: ShadowReach }).SHADOW_REACH
					: undefined;
			if (reach === undefined) return;
			const { center, radius } = reach;
			const camera = new StandInCamera();
			const sun = { setShadow: () => {} };
			const range = createShadowRange(sun as never, camera as never, reach);
			const flight = new Float32Array(6);
			const fps = 60;
			let held = range.distance;
			for (let k = 0; k <= Math.round(route.total * fps); k++) {
				const at = k / fps;
				routePosition(route, at, flight);
				camera.setPosition(flight[0] as number, flight[1] as number, flight[2] as number);
				camera.lookAt(flight[3] as number, flight[4] as number, flight[5] as number);
				range.fit(at);
				const look = [flight[3]! - flight[0]!, flight[4]! - flight[1]!, flight[5]! - flight[2]!];
				const length = Math.hypot(look[0]!, look[1]!, look[2]!);
				const need =
					look.reduce(
						(sum, v, k) => sum + (v / length) * ((center[k] as number) - (flight[k] as number)),
						0,
					) + radius;
				expect(range.distance).toBeGreaterThanOrEqual(need);
				if (reach.holdWhileMoving)
					expect(range.distance, `the range falls at ${at.toFixed(2)} s`).toBeGreaterThanOrEqual(
						held,
					);
				held = range.distance;
			}
		});
	});
}
