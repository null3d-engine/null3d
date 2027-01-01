// The plan of what stands on and between Skyway's towers. The bridges must leave the camera, its
// hero car, the sky lanes and the roaming cars their room, the setbacks must stay inside the towers
// under them, and the signs must stay over the pavements.
import { expect, test } from 'bun:test';
import { routePlaces } from '../../lib/route-poses';
import {
	CHASE_DISTANCE,
	CHASE_TILT,
	type Crossing,
	cityTowers,
	createSight,
	easeChase,
	type Flight,
	flightBridges,
	fly,
	forgetCrossing,
	keepOffBridges,
	keepOut,
	settleSight,
} from './drive';
import { BLOCKS, STREET, skyLanes, streetLine } from './layout';
import { makeRoamer, ROAMING, stepRoamer } from './roamers';
import { SHOTS } from './route';
import { BRIDGE, type Bridge, bridgeRoofs, fittings, planSkyline } from './skyline';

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

test('no car of a sky lane can meet a bridge, and no roaming car as it cruises', () => {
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

test('the lift towers of a bridge stand on the pavements', () => {
	const inner = BRIDGE.length / 2 - BRIDGE.tower;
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
	const { signs } = plan;
	expect(signs.length).toBeGreaterThan(80);
	for (const sign of signs) {
		const at = sign.alongZ ? sign.x : sign.z;
		const half = (sign.alongZ ? sign.width : sign.depth) / 2;
		const gap = Math.min(...LINES.map((line) => Math.abs(line - at))) - half - STREET / 2;
		// The arm of a sign may hang a little over the kerb.
		expect(gap).toBeGreaterThan(-1.5);
		expect(sign.y - sign.height / 2).toBeGreaterThan(10);
	}
	expect(signs).toContain(plan.sparking as (typeof signs)[number]);
});

test('no roaming car flies through a bridge as it makes room for the camera', () => {
	const eyes = routePlaces(SHOTS).filter((_, k) => k % 6 === 0);
	const bridges = flightBridges(plan.bridges);
	let seed = 9;
	const random = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	const roamers = Array.from({ length: 56 }, () => makeRoamer(random));
	let highest = 0;
	for (let lap = 0; lap < 4; lap++)
		for (const [k, { at, x, y, z }] of eyes.entries()) {
			const dt = Math.min(Math.max(at - (eyes[k - 1]?.at ?? at), 0), 0.1);
			for (const r of roamers) {
				const was = r.y;
				stepRoamer(r, dt, random, [x, y, z], bridges);
				highest = Math.max(highest, r.y);
				if (Math.abs(r.y - was) > ROAMING.dodge * dt * 2 + 0.2)
					throw new Error(`a roamer jumped from ${was} to ${r.y}`);
				const gap = Math.hypot(r.x - x, r.y - y, r.z - z);
				if (gap < 5) throw new Error(`a roamer came within ${gap} m of the camera`);
				for (const bridge of plan.bridges) {
					const [halfX, halfZ] = reach(bridge) as [number, number];
					if (
						Math.abs(r.x - bridge.x) < halfX &&
						Math.abs(r.z - bridge.z) < halfZ &&
						Math.abs(r.y + 0.6 - bridge.y) < BRIDGE.height / 2 + 0.6
					)
						throw new Error(`a roamer flew through the bridge at ${bridge.x}, ${bridge.z}`);
				}
			}
		}
	// Some of them do fly as high as the bridges.
	expect(highest).toBeGreaterThan(130);
});

/** Flies a car and its chase camera past a bridge for `seconds`, and checks each frame. */
function pass(startY: number, lift: (at: number) => number, seconds: number) {
	const bridges = flightBridges(plan.bridges);
	const bridge = plan.bridges.find((b) => b.alongX && Math.abs(b.z) < 400) as Bridge;
	// Along the middle of the street, toward the bridge from 90 m away.
	const car: Flight = {
		x: bridge.x,
		y: startY + bridge.y,
		z: bridge.z - 90,
		yaw: 0,
		speed: 30,
		climb: 0,
		turning: 0,
	};
	const [own, camera]: [Crossing, Crossing] = [
		{ bridge: -1, way: 1 },
		{ bridge: -1, way: 1 },
	];
	const towers = cityTowers(plan.upper);
	const sight = createSight(CHASE_DISTANCE);
	const aim: Flight = { ...car };
	const eye: Flight = { ...car, y: car.y + 4.4, z: car.z - 13 };
	const dt = 1 / 60;
	const most = { car: 0, eye: 0 };
	let hidden = 0;
	for (let at = 0; at < seconds; at += dt) {
		const [carY, eyeY] = [car.y, eye.y];
		fly(car, { throttle: 0.5, steer: 0, lift: lift(at) }, dt, towers, undefined, bridges, own);
		settleSight(
			sight,
			car.x,
			car.y,
			car.z,
			car.yaw + Math.PI,
			car.yaw + Math.PI,
			CHASE_TILT,
			CHASE_DISTANCE,
			towers,
			dt,
			aim,
		);
		keepOffBridges(aim, bridges, camera, Number.POSITIVE_INFINITY, own);
		const k = 1 - Math.exp(-7 * dt);
		easeChase(eye, aim, k, dt);
		keepOut(eye, towers);
		most.car = Math.max(most.car, Math.abs(car.y - carY));
		most.eye = Math.max(most.eye, Math.abs(eye.y - eyeY));
		// The car's middle stays out of the hall, and the line from the camera seldom crosses it.
		const inside = (z: number, y: number) =>
			Math.abs(z - bridge.z) < BRIDGE.width / 2 && Math.abs(y - bridge.y) < BRIDGE.height / 2;
		expect(inside(car.z, car.y)).toBe(false);
		for (let share = 0; share <= 1; share += 0.05)
			if (inside(eye.z + (car.z - eye.z) * share, eye.y + (car.y - eye.y) * share)) {
				hidden += dt;
				break;
			}
	}
	expect(car.z).toBeGreaterThan(bridge.z + 30);
	return { ...most, hidden };
}

test('the driven car and its camera pass a bridge on one side, with no jump', () => {
	// Straight at the hall, a little over and a little under its middle, and a climb behind it.
	const flights = [
		pass(0.5, () => 0, 5),
		pass(-0.5, () => 0, 5),
		pass(-3, (at) => (at > 3.2 ? 1 : 0), 6),
		pass(3, (at) => (at > 3.2 ? -1 : 0), 6),
	];
	for (const { car, eye, hidden } of flights) {
		expect(car).toBeLessThan(0.35);
		expect(eye).toBeLessThan(0.35);
		expect(hidden).toBeLessThan(0.6);
	}
});

test('a driver can change sides before a bridge, and an old side moves the car little', () => {
	const bridges = flightBridges(plan.bridges);
	const bridge = plan.bridges.find((b) => b.alongX) as Bridge;
	const car = (y: number, z: number): Flight => ({
		x: bridge.x,
		y: bridge.y + y,
		z: bridge.z + z,
		yaw: 0,
		speed: 0,
		climb: 0,
		turning: 0,
	});
	const none = new Float32Array(0);
	// The car hovers under the hall's height in front of the bridge, and the driver holds R.
	const hover = car(-3, -26);
	const crossing: Crossing = { bridge: -1, way: 1 };
	for (let k = 0; k < 120; k++) {
		const was = hover.y;
		fly(hover, { throttle: 0, steer: 0, lift: 1 }, 1 / 60, none, undefined, bridges, crossing);
		expect(Math.abs(hover.y - was)).toBeLessThan(0.6);
	}
	expect(hover.y).toBeGreaterThan(bridge.y + BRIDGE.height / 2 + 3);
	// A side from an earlier flight, far over the car, lifts it by no more than a frame's share.
	const low = car(-80, 0);
	const old: Crossing = { bridge: plan.bridges.indexOf(bridge), way: 1 };
	fly(low, { throttle: 0, steer: 0, lift: 0 }, 1 / 60, none, undefined, bridges, old);
	expect(low.y).toBeLessThan(bridge.y - 79);
	forgetCrossing(old);
	fly(low, { throttle: 0, steer: 0, lift: 0 }, 1 / 60, none, undefined, bridges, old);
	expect(old.way).toBe(-1);
	// The camera takes the car's side, also where it came to the bridge first.
	const eye = car(2, -10);
	const camera: Crossing = { bridge: -1, way: 1 };
	keepOffBridges(eye, bridges, camera, Number.POSITIVE_INFINITY, old);
	expect(eye.y).toBeLessThan(bridge.y);
});
