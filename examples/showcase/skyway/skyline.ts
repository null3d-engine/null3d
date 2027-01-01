// What stands on and between the towers of Skyway: the setbacks that narrow a tall tower towards its
// top, the edges and the machines of its roof, the neon on its walls, the blade signs over the
// streets and the covered bridges across them. It also plans the city beyond the streets that a
// visitor can reach, so the skyline has no edge. Everything here is a plan of boxes, made from the
// city plan and the camera's route, and `rooftops.ts` draws it.
import { math } from '@null3d/engine';
import type { Roof } from '../../addons/weather/index';
import { routePosition, routeTimeline } from '../../lib/cinematic';
import {
	BLOCK,
	BLOCKS,
	type Building,
	blockCentre,
	cityBuildings,
	PITCH,
	STREET,
	streetLine,
} from './layout';
import { SHOTS } from './route';

/** A box of the plan: its middle and its size, in meters. */
export interface Box {
	x: number;
	y: number;
	z: number;
	width: number;
	height: number;
	depth: number;
}

/** The rings of blocks around the plan that only the skyline fills, past every place a car reaches. */
const OUTER = 4;
/** The rings that the city plan itself holds past the streets that the lanes use. */
const PLANNED = 2;

/**
 * The buildings past the city plan's own, out to the haze: six slim towers to a block. A visitor
 * never gets near them, so the flight does not test them.
 */
export function outerBuildings(): Building[] {
	math.seed(67);
	const buildings: Building[] = [];
	const [first, last] = [-PLANNED - OUTER, BLOCKS + PLANNED + OUTER];
	for (let i = first; i < last; i++) {
		for (let j = first; j < last; j++) {
			const planned = (k: number) => k >= -PLANNED && k < BLOCKS + PLANNED;
			if (planned(i) && planned(j)) continue;
			for (let a = 0; a < 3; a++) {
				for (let b = 0; b < 2; b++) {
					const [slotW, slotD] = [BLOCK / 3, BLOCK / 2];
					buildings.push({
						x: blockCentre(i) - BLOCK / 2 + (a + 0.5) * slotW,
						z: blockCentre(j) - BLOCK / 2 + (b + 0.5) * slotD,
						width: slotW * math.randFloat(0.56, 0.8),
						depth: slotD * math.randFloat(0.5, 0.76),
						height: 24 + 118 * math.random() ** 2,
						seed: math.random(),
					});
				}
			}
		}
	}
	return buildings;
}

/** The least height of a tower that narrows towards its top, and of one that narrows twice. */
const STEPPED = 84;
const TWICE = 140;

/**
 * The setbacks of the tall towers: narrower boxes on their roofs. Each stands inside the footprint
 * under it, so the streets stay as wide as the plan has them.
 */
export function setbacks(buildings: readonly Building[]): Building[] {
	math.seed(23);
	const out: Building[] = [];
	for (const building of buildings) {
		if (building.height < STEPPED) continue;
		const steps = building.height > TWICE ? 2 : 1;
		let { width, depth, height } = building;
		for (let step = 0; step < steps; step++) {
			width *= math.randFloat(0.62, 0.78);
			depth *= math.randFloat(0.62, 0.78);
			height += building.height * math.randFloat(0.1, 0.2);
			out.push({ x: building.x, z: building.z, width, depth, height, seed: building.seed });
		}
	}
	return out;
}

/** A light on the walls of a tower: its box, and the place of its color in the palette. */
export interface Neon extends Box {
	color: number;
}

/** What the roofs and the walls of the towers carry. */
export interface Fittings {
	/** The edges of the roofs, and the machines, the stair houses and the tanks on them. */
	steel: Box[];
	/** The bands of light round the crowns, and the strips up the corners. */
	neon: Neon[];
	/** The top of the highest box over each building, in the buildings' order. */
	tops: number[];
}

/** The colors that the neon takes. */
export const NEON_COLOURS = 5;

/** Plans the roofs and the neon of `buildings`, whose setbacks are `upper`. */
export function fittings(buildings: readonly Building[], upper: readonly Building[]): Fittings {
	math.seed(29);
	const steel: Box[] = [];
	const neon: Neon[] = [];
	const tops: number[] = [];
	let next = 0;
	for (const building of buildings) {
		const stack: Building[] = [building];
		// A tower's setbacks follow one another in the plan's order.
		while (upper[next]?.x === building.x && upper[next]?.z === building.z)
			stack.push(upper[next++] as Building);
		const crown = stack[stack.length - 1] as Building;
		tops.push(crown.height);
		for (const { x, z, width, depth, height } of stack) {
			// The roof's edge stands a little proud of the walls and above the deck, on each side.
			for (const side of [-1, 1]) {
				steel.push(
					{ x: x + side * (width / 2), y: height, z, width: 0.7, height: 1.5, depth: depth + 0.7 },
					{ x, y: height, z: z + side * (depth / 2), width: width + 0.7, height: 1.5, depth: 0.7 },
				);
			}
		}
		const { x, z, width, depth, height } = crown;
		// The house over the stairs and the lifts, then the machines that cool the building.
		const house = {
			width: width * math.randFloat(0.24, 0.4),
			height: math.randFloat(2.6, 5),
			depth: depth * math.randFloat(0.24, 0.4),
		};
		steel.push({ x, y: height + house.height / 2, z, ...house });
		const machines = 2 + Math.floor(math.random() * 4);
		for (let k = 0; k < machines; k++) {
			const size = math.randFloat(1.4, 3);
			const tall = math.randFloat(0.9, 1.9);
			const side = k % 2 === 0 ? 1 : -1;
			steel.push({
				x: x + side * width * math.randFloat(0.24, 0.4),
				y: height + tall / 2,
				z: z + math.randFloatSpread(depth * 0.7),
				width: size,
				height: tall,
				depth: size * math.randFloat(0.7, 1.6),
			});
		}
		// About a quarter of the tall towers wear a crown of light, and a sixth have lit corners.
		const color = Math.floor(math.random() * NEON_COLOURS);
		if (building.height > 60 && math.random() < 0.26)
			neon.push({
				x,
				y: height - 1.7,
				z,
				width: width + 0.5,
				height: 0.7,
				depth: depth + 0.5,
				color,
			});
		if (building.height > 70 && math.random() < 0.16) {
			const low = building.height * 0.35;
			for (const side of [-1, 1])
				neon.push({
					x: building.x + side * (building.width / 2 + 0.12),
					y: (low + building.height) / 2,
					z: building.z + side * (building.depth / 2 + 0.12),
					width: 0.45,
					height: building.height - low,
					depth: 0.45,
					color,
				});
		}
	}
	return { steel, neon, tops };
}

/** A sign that stands out from a tower's wall over a street, readable from both ways along it. */
export interface Blade extends Box {
	/** True for a sign that a street along z shows, whose faces look along z. */
	alongZ: boolean;
	/** The place of its words in the signs' atlas. */
	word: number;
	/** The place of its color in the palette. */
	color: number;
}

/** The words of the blade signs' atlas. */
export const BLADE_WORDS = [
	'SKYWAY',
	'NOODLES',
	'HOTEL',
	'ARCADE',
	'ZERO-G',
	'ORBIT',
	'KAIJU',
	'TRANSIT',
] as const;
/** How far a blade sign reaches out from its wall, in meters: it stays over the pavement. */
const BLADE_REACH = 2.8;

/** Plans the blade signs on the towers that stand next to a street. */
export function bladeSigns(buildings: readonly Building[]): Blade[] {
	math.seed(37);
	const signs: Blade[] = [];
	for (const building of buildings) {
		if (building.height < 38 || math.random() > 0.3) continue;
		// The way from the building to the nearest street on each axis.
		const nearest = (at: number, half: number) => {
			const line = streetLine(Math.round((at - streetLine(0)) / PITCH));
			return { side: Math.sign(line - at) || 1, gap: Math.abs(line - at) - half - STREET / 2 };
		};
		const [across, along] = [
			nearest(building.x, building.width / 2),
			nearest(building.z, building.depth / 2),
		];
		const alongZ = across.gap < along.gap;
		const toward = alongZ ? across : along;
		// A sign on a building that stands back from the street would face a wall.
		if (toward.gap > 9 || toward.gap < 0.5) continue;
		const height = Math.min(math.randFloat(11, 24), building.height * 0.5);
		const y = math.randFloat(12 + height / 2, Math.min(building.height - height / 2 - 2, 96));
		const reach = Math.min(BLADE_REACH, toward.gap + 1.4);
		const out = toward.side * reach * 0.5;
		signs.push({
			x: building.x + (alongZ ? toward.side * (building.width / 2) + out : 0),
			y,
			z: building.z + (alongZ ? 0 : toward.side * (building.depth / 2) + out),
			width: alongZ ? reach : 0.4,
			height,
			depth: alongZ ? 0.4 : reach,
			alongZ,
			word: Math.floor(math.random() * BLADE_WORDS.length),
			color: Math.floor(math.random() * NEON_COLOURS),
		});
	}
	return signs;
}

/** The broken sign that sparks: the blade sign that the camera's route passes closest. */
function sparkingSign(signs: readonly Blade[]): Blade | undefined {
	const places = routeSamples();
	let best: Blade | undefined;
	let nearest = Number.POSITIVE_INFINITY;
	for (const sign of signs) {
		const foot = sign.y - sign.height / 2;
		for (const { x, y, z } of places) {
			const away = Math.hypot(x - sign.x, y - foot, z - sign.z);
			if (away < nearest) [best, nearest] = [sign, away];
		}
	}
	return best;
}

/** A covered bridge over a street, between two lift towers that stand on the pavements. */
export interface Bridge {
	/** The middle of its hall, and the height of the hall's middle, in meters. */
	x: number;
	y: number;
	z: number;
	/** True for a bridge that runs along x, over a street along z. */
	alongX: boolean;
}

/**
 * The hall of a bridge: its length over the street with both lift towers, its width and its height,
 * then a lift tower's side along the bridge and how far it rises over the hall, in meters.
 */
export const BRIDGE = { length: 42, width: 8, height: 4.4, tower: 3.4, rise: 7 } as const;
/**
 * The height of the bridges over the streets along z, and along x: half way between two levels of
 * the sky lanes, and over the tallest flight of the roaming cars.
 */
const BRIDGE_HEIGHT = { overZ: 142, overX: 130 } as const;
/** How far a bridge keeps from the camera's route and from the hero car under it, in meters. */
const ROUTE_ROOM = 9;
/** The places along the route that each bridge is checked against: about one for each two meters. */
const ROUTE_SAMPLES = 2400;
/** How far from the middle of a block a bridge stands, clear of the street lamps, in meters. */
const OFF_LAMP = 22;

/** The share of the street sections that have a bridge, where the route leaves room for one. */
const BRIDGED = 0.34;

/** The camera's places along its route. */
function routeSamples(): { x: number; y: number; z: number }[] {
	const route = routeTimeline(SHOTS);
	const pose = new Float32Array(6);
	return Array.from({ length: ROUTE_SAMPLES }, (_, k) => {
		routePosition(route, (k / ROUTE_SAMPLES) * route.total, pose);
		return { x: pose[0] as number, y: pose[1] as number, z: pose[2] as number };
	});
}

/** The covered bridges of the city. None stands in the way of the camera's route. */
export function skyBridges(): Bridge[] {
	math.seed(43);
	const places = routeSamples();
	const bridges: Bridge[] = [];
	for (const alongX of [true, false]) {
		for (let street = 0; street <= BLOCKS; street++) {
			for (let block = 0; block < BLOCKS; block++) {
				const chosen = math.random() < BRIDGED;
				const side = math.random() < 0.5 ? -1 : 1;
				if (!chosen) continue;
				const line = streetLine(street);
				const along = blockCentre(block) + side * OFF_LAMP;
				const bridge: Bridge = {
					x: alongX ? line : along,
					y: alongX ? BRIDGE_HEIGHT.overZ : BRIDGE_HEIGHT.overX,
					z: alongX ? along : line,
					alongX,
				};
				if (places.every((place) => clears(bridge, place))) bridges.push(bridge);
			}
		}
	}
	return bridges;
}

/** True when the camera at `place`, and the car that it follows, keep clear of a bridge's hall. */
function clears(bridge: Bridge, place: { x: number; y: number; z: number }): boolean {
	const [halfX, halfZ] = bridge.alongX
		? [BRIDGE.length / 2, BRIDGE.width / 2]
		: [BRIDGE.width / 2, BRIDGE.length / 2];
	const x = Math.max(Math.abs(place.x - bridge.x) - halfX, 0);
	const z = Math.max(Math.abs(place.z - bridge.z) - halfZ, 0);
	const y = Math.max(Math.abs(place.y - bridge.y) - BRIDGE.height / 2, 0);
	return Math.hypot(x, y, z) > ROUTE_ROOM;
}

/** The roofs of the bridges, as the rain keeps out from under them. */
export const bridgeRoofs = (bridges: readonly Bridge[]): Roof[] =>
	bridges.map(({ x, y, z, alongX }) => ({
		x,
		z,
		width: alongX ? BRIDGE.length : BRIDGE.width,
		depth: alongX ? BRIDGE.width : BRIDGE.length,
		top: y + BRIDGE.height / 2,
	}));

/** The whole plan of the skyline: the city plan's towers, their setbacks, the city beyond them and
 * the bridges. */
export interface Skyline {
	buildings: Building[];
	upper: Building[];
	outer: Building[];
	bridges: Bridge[];
	/** The blade signs, and the broken one of them that sparks. */
	signs: Blade[];
	sparking: Blade | undefined;
}

/** Makes the whole plan of the skyline. */
export function planSkyline(): Skyline {
	const buildings = cityBuildings();
	const signs = bladeSigns(buildings);
	return {
		buildings,
		upper: setbacks(buildings),
		outer: outerBuildings(),
		bridges: skyBridges(),
		signs,
		sparking: sparkingSign(signs),
	};
}
