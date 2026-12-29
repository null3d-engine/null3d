// The plan of what stands on and between Skyway's towers. The bridges must leave the camera, its
// hero car, the sky lanes and the roaming cars their room, the setbacks must stay inside the towers
// under them, and the signs must stay over the pavements.
import { expect, test } from 'bun:test';
import { routePlaces } from '../../lib/route-poses';
import { cityTowers, type Flight, keepOffBridges } from './drive';
import { BLOCKS, STREET, skyLanes, streetLine } from './layout';
import { ROAMING } from './roamers';
import { SHOTS } from './route';
import {
	BRIDGE,
	type Bridge,
	bladeSigns,
	bridgeRoofs,
	fittings,
	planSkyline,
	sparkingSign,
} from './skyline';

const plan = planSkyline();
/** The lines of every street, from the plan's edge to edge. */
const LINES = Array.from({ length: BLOCKS + 1 }, (_, k) => streetLine(k));
/** A bridge's reach along x and along z from its middle, in meters. */
const reach = ({ alongX }: Bridge) =>
	alongX ? [BRIDGE.length / 2, BRIDGE.width / 2] : [BRIDGE.width / 2, BRIDGE.length / 2];

test('the same plan comes out every time', () => {
	expect(planSkyline()).toEqual(plan);
	expect(plan.bridges.length).toBeGreaterThan(20);
	expect(plan.outer.length).toBeGreaterThan(plan.buildings.length);
});

test('no bridge stands within 4 m of the camera, or of the hero car under it', () => {
	for (const place of routePlaces(SHOTS))
		for (const bridge of plan.bridges) {
			const [halfX, halfZ] = reach(bridge) as [number, number];
			const x = Math.max(Math.abs(place.x - bridge.x) - halfX, 0);
			const z = Math.max(Math.abs(place.z - bridge.z) - halfZ, 0);
			// The car flies up to 5.2 m under the camera, and both keep the same path.
			const y = Math.max(
				bridge.y - BRIDGE.height / 2 - place.y,
				place.y - 5.2 - bridge.y - BRIDGE.height / 2,
				0,
			);
			if (Math.hypot(x, y, z) < 4) throw new Error(`a bridge at ${bridge.x}, ${bridge.z}`);
		}
	// The rain stops over the camera somewhere on the route.
	const under = bridgeRoofs(plan.bridges).filter((roof) =>
		routePlaces(SHOTS).some(
			({ x, y, z }) =>
				y < roof.top &&
				Math.abs(x - roof.x) < roof.width / 2 &&
				Math.abs(z - roof.z) < roof.depth / 2,
		),
	);
	expect(under.length).toBeGreaterThan(2);
});

test('no car of a sky lane and no roaming car can meet a bridge', () => {
	for (const bridge of plan.bridges) {
		const [low, high] = [bridge.y - BRIDGE.height / 2, bridge.y + BRIDGE.height / 2];
		expect(low - ROAMING.height[1]).toBeGreaterThan(2);
		for (const { heading, across, altitude } of skyLanes()) {
			const [halfX, halfZ] = reach(bridge) as [number, number];
			const aside =
				heading < 2 ? Math.abs(across - bridge.z) - halfZ : Math.abs(across - bridge.x) - halfX;
			if (aside < 1) expect(altitude > high + 2 || altitude + 1.1 < low - 2).toBe(true);
		}
	}
});

test('the piers of a bridge stand on the pavements', () => {
	const inner = BRIDGE.length / 2 - BRIDGE.pier;
	expect(inner).toBeGreaterThan(STREET / 2);
});

test('a setback stands inside the tower under it, and higher', () => {
	const under = new Map(plan.buildings.map((b) => [`${b.x} ${b.z}`, b]));
	for (const upper of plan.upper) {
		const tower = under.get(`${upper.x} ${upper.z}`);
		if (!tower) throw new Error('a setback without a tower');
		expect(upper.width).toBeLessThan(tower.width);
		expect(upper.depth).toBeLessThan(tower.depth);
		expect(upper.height).toBeGreaterThan(tower.height);
	}
	const { tops } = fittings(plan.buildings, plan.upper);
	expect(tops).toHaveLength(plan.buildings.length);
	plan.buildings.forEach((building, k) => {
		expect(tops[k]).toBeGreaterThanOrEqual(building.height);
	});
	expect(cityTowers(plan.upper).length).toBe(cityTowers().length + plan.upper.length * 5);
});

test('a blade sign stays off the road', () => {
	const signs = bladeSigns(plan.buildings);
	expect(signs.length).toBeGreaterThan(80);
	for (const sign of signs) {
		const at = sign.alongZ ? sign.x : sign.z;
		const half = (sign.alongZ ? sign.width : sign.depth) / 2;
		const gap = Math.min(...LINES.map((line) => Math.abs(line - at))) - half - STREET / 2;
		// The arm of a sign may hang a little over the kerb.
		expect(gap).toBeGreaterThan(-1.5);
		expect(sign.y - sign.height / 2).toBeGreaterThan(10);
	}
	expect(sparkingSign(plan.buildings)).toBeDefined();
});

test('the driven car goes over a bridge or under it, and never through', () => {
	const bridge = plan.bridges[0] as Bridge;
	const car = (y: number, climb: number): Flight => ({
		x: bridge.x,
		y,
		z: bridge.z,
		yaw: 0,
		speed: 20,
		climb,
		turning: 0,
	});
	const above = car(bridge.y + 1, -4);
	expect(keepOffBridges(above, plan.bridges)).toBe(true);
	expect(above.y).toBeGreaterThan(bridge.y + BRIDGE.height / 2);
	expect(above.climb).toBe(0);
	const below = car(bridge.y - 1, -4);
	keepOffBridges(below, plan.bridges);
	expect(below.y).toBeLessThan(bridge.y - BRIDGE.height / 2);
	expect(below.climb).toBe(-4);
	expect(keepOffBridges(car(bridge.y - 20, 0), plan.bridges)).toBe(false);
});
