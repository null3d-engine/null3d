// What the plan's places hold: the roads with their stone walls and driveways, the houses with their
// gardens, the church on its small round piazza with a stepped fountain and cafe tables, the harbour
// with its quay wall, moles, pontoons, breakwater and moored boats, the beach with its parasols, the
// golf course, the park, the hilltop keeps, the rocks of the coast and the street lamps. Each repeated
// thing is one mesh in an instance batch.

import {
	type InstanceBatch,
	type LoadGltfOptions,
	type Material,
	type MeshGeometry,
	math,
	type PointLight,
	quat,
	type SketchContext,
	type SpotLight,
	type StandardValues,
	type Texture,
} from '@null3d/engine';
import { type GroundMaps, type GroundPicture, groundPicture } from '@null3d/engine/ground';
import type { TerrainGround } from '@null3d/terrain';
import type { Wind } from '@null3d/wind';
import { maskedPart, type Part, standPart } from '../../lib/blender-models';
import { lanternLight } from '../../lib/lantern-light';
import { INTERIOR_LAYER, markPlant } from '../../lib/layers';
import { Noise, random } from '../../lib/procedural';
import { createSway, type Sway } from '../../lib/sway';
import { addCafes, type CafeSet, cafeSet, standCafes } from './cafe';
import {
	hewnBlock,
	isCap,
	mortarBed,
	STONE_FORMS,
	type WallStone,
	type WallTop,
	wallStones,
} from './capstones';
import { bareness } from './cliff-shape';
import { CLIFFS_MODEL, loadCliffs, standCliffs } from './cliffs';
import { dirtMesh } from './dirt';
import { type BuildArrays, Form, type FormOptions, row, shared } from './forms';
import { createFountain, STREAMS, stainStreams } from './fountain';
import { addGardenSoil, type Garden, gardenWalls, houseGardens, type Place } from './gardens';
import { FOOTPATHS, FOUNTAIN_WATER, footpath, STAIR_HALF, underChurch, WAY_HALF } from './ground';
import {
	FOOT_CLIMB,
	HOUSES_MODEL,
	type HouseLook,
	type HouseLot,
	houseLook,
	loadHouses,
	standHouse,
	standsByKind,
	WALL_TILE,
} from './houses';
import {
	BAY,
	formHeight,
	GOLF,
	GROUND,
	HARBOUR,
	harbourShare,
	hypot,
	inland,
	MOLES,
	QUAY_FROM,
	QUAY_TO,
	quayWallZ,
	SEA_LEVEL,
	sandAt,
	sandWidth,
	TOWN,
	townShare,
} from './island';
import {
	awning,
	type Build,
	bareTable,
	bench,
	boulder,
	box,
	build,
	type Color,
	cafeTable,
	church,
	facing,
	finish,
	fishingBoat,
	GARDEN_KINDS,
	HOUSE_KINDS,
	keep,
	lighthouse,
	palmCrown,
	palmCrownFar,
	palmTrunk,
	palmTrunkFar,
	parasol,
	pavilion,
	planter,
	quad,
	sailboat,
	streetLamp,
	turned,
	wallLantern,
} from './kit';
import { loadLandmarks, TOWN_MODEL } from './landmarks';
import { lawnSurface } from './lawn';
import { ROPE_RADIUS, tieBoats } from './mooring';
import {
	dressDoorstep,
	loadObjects,
	OBJECTS_MODEL,
	type ObjectPlaces,
	placeShare,
	potGroup,
	standObjects,
} from './objects';
import { atOnce, type Pace } from './pace';
import {
	type IslandParts,
	partsOf,
	TIER_TOWN_OBJECTS,
	TIER_TOWN_PROPS,
	TIER_WALL_STONES,
} from './parts';
import {
	bunkerSpots,
	CHURCH_AT,
	circleRadius,
	doorOf,
	drawnGround,
	facedGround,
	faceHeight,
	faceSpan,
	fillSpots,
	groundHeight,
	HOLES,
	inPlot,
	inWater,
	KEEPS,
	LOTS,
	type Lot,
	NEAR_GRID,
	ROAD_CROWN,
	ROAD_LIFT,
	ROAD_SKIRT,
	ROAD_VERGE,
	ROADS,
	roadEdge,
	type ShrubSpot,
	SKIRT_END,
	SQUARE,
	STAIR_APRONS,
	STAIR_WALKS,
	STAIRS,
	slopeAt,
	stairTreads,
	type TerraceWall,
	type TreeSpot,
	terraceWalls,
	treeSpots,
	VERGE_DROP,
	WALL_EDGE,
	wayOf,
} from './plan';
import {
	loadProps,
	loungerModels,
	loungerStands,
	type ModelStanding,
	PROPS_MODEL,
	parasolCloth,
	parasolModels,
	parasolStands,
	replaceBatch,
	replaceWithForms,
	standsOf,
} from './props';
import { dressQuayside, quayCafes, quayGear, quaysideMesh } from './quayside';
import { CLIMB, LANE, MAIN, PARKS, type Road, type RoadPoint, SIDE_LANE, STREET } from './routes';
import {
	boatHull,
	type LampGlass,
	lampGlass,
	loadTownScans,
	ropeSkin,
	SCAN_FILES,
	SCANS,
	type ScanName,
	type TownScans,
	type TownSurface,
	townSurface,
	type WindowGlass,
} from './surfaces';
import { footprints, trackLine, trackMesh } from './tracks';
import { climberOf } from './vines';
import { insideHouses } from './weeds';

/** How far behind a retaining wall the height that it holds is read, in meters. */
const WALL_BEHIND = 3.8;
/** The depth below the land's form at which a road's wall runs on past a road's mouth, in meters. */
const DEEP_ROAD = 5;
/** The most that a retaining wall's top may change from one stretch to the next, in meters. */
const WALL_STEP = 0.3;
const RETAINING_LEAST = 1.2;
const SHORTEST_RETAINING = 18;
/** The depth below the land's form at which a road's cut must have its wall, in meters. */
export const MOST_RETAINING = 4;
/** How far along a road its flared mouth runs, in meters. */
const MOUTH_RUN = 10;
/** How far a road's surface lies under the surface of the road that it meets, at its first points, in meters. */
const MOUTH_UNDER = [0.04, 0.012] as const;
/** How far the golf course's turf and the square's paving lie above the ground. */
const DRAPE = 0.14;
/** The colors of the plastered walls: warm cream and ochre, pale rose, and a little white. */
const WALLS = [
	[0.92, 0.84, 0.68, 1],
	[0.9, 0.78, 0.58, 1],
	[0.93, 0.82, 0.7, 1],
	[0.88, 0.72, 0.58, 1],
	[0.94, 0.87, 0.76, 1],
	[0.9, 0.74, 0.64, 1],
	[0.97, 0.95, 0.9, 1],
] as const;
/** The tints of bare stone walls, on the stone's own map. */
const STONES = [
	[1, 1, 1, 1],
	[1, 0.96, 0.88, 1],
	[0.94, 0.9, 0.84, 1],
] as const;
/** The tints of the terracotta roofs, from brown through red to a pinkish fade, on the tiles' map. */
const ROOFS = [
	[1, 0.92, 0.86, 1],
	[0.9, 0.76, 0.68, 1],
	[0.8, 0.68, 0.62, 1],
	[1, 0.82, 0.72, 1],
	[0.86, 0.84, 0.82, 1],
	[0.72, 0.6, 0.54, 1],
	[0.98, 0.86, 0.84, 1],
] as const;

const noise = new Noise(29);

/** A square map from a function of a texel, which tiles, with a plain corner at its origin. */
function surfaceMap(
	{ textures }: SketchContext,
	size: number,
	texel: (u: number, v: number) => readonly [number, number, number],
	plain: readonly [number, number, number],
): Texture {
	const data = new Uint8Array(size * size * 4);
	for (let v = 0; v < size; v++)
		for (let u = 0; u < size; u++) {
			const at = (v * size + u) * 4;
			// The corners keep a plain texel, which the parts without a map of their own read.
			const corner = (u < 2 || u >= size - 2) && (v < 2 || v >= size - 2);
			const [r, g, b] = corner ? plain : texel(u / size, v / size);
			data[at] = r;
			data[at + 1] = g;
			data[at + 2] = b;
			data[at + 3] = 255;
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
	});
}

/** The meters that one repeat of the square's fan paving covers, across and along. */
const FAN_PERIOD = 6.4;

/** Fan paving: rows of small stones in scallops that overlap like fish scales, with dark joints. */
function fanMap({ textures }: SketchContext): Texture {
	const size = 1024;
	const data = new Uint8Array(size * size * 4);
	const rows = 7;
	const fans = 2;
	for (let v = 0; v < size; v++)
		for (let u = 0; u < size; u++) {
			const [px, py] = [(u / size) * fans, (v / size) * fans * 2];
			// The fan that covers a place is the one nearest above it whose half disc reaches it.
			let [ring, turn, seed] = [0.5, 0, 0];
			for (let row = Math.floor(py) + 1; row >= Math.floor(py) - 2; row--) {
				const shift = row & 1 ? 0.5 : 0;
				const cx = Math.round(px - shift) + shift;
				const [dx, dy] = [(px - cx) * 2, py - row];
				const r = hypot(dx, dy);
				if (dy > 0 && r < 1.42) continue;
				if (r >= 1.42) continue;
				ring = (r / 1.42) * rows;
				turn = (Math.atan2(-dy, dx) / Math.PI) * (2 + Math.floor(ring) * 2.6);
				seed =
					(((Math.round(cx * 2) % (fans * 2)) + fans * 2) % (fans * 2)) * 53 +
					((row + 64) % 4) * 97;
				break;
			}
			const [fr, ft] = [ring % 1, ((turn % 1) + 1) % 1];
			const joint = Math.min(fr, 1 - fr) < 0.08 || Math.min(ft, 1 - ft) < 0.06 / (0.6 + ring * 0.4);
			const h = Math.imul(
				seed + Math.floor(ring) * 131 + Math.floor(turn + 64) * 17 + 1,
				2654435761,
			);
			const tone = 0.86 + ((((h ^ (h >>> 13)) >>> 0) % 1000) / 1000) * 0.28;
			const shade = joint ? 0.62 : tone;
			const at = (v * size + u) * 4;
			data[at] = Math.min(255, 182 * shade);
			data[at + 1] = Math.min(255, 164 * shade);
			data[at + 2] = Math.min(255, 136 * shade);
			data[at + 3] = 255;
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
		anisotropy: 16,
	});
}

/** Plaster: a pale wall, stained in soft patches and finely grained. */
function plasterMap(ctx: SketchContext): Texture {
	return surfaceMap(
		ctx,
		256,
		(u, v) => {
			const stain = noise.fbm2(u * 6, v * 6, 4, 6) * 22;
			const grain = noise.value2(u * 96, v * 96, 96) * 6;
			const tone = Math.min(255, 238 + stain + grain);
			return [tone, tone * 0.99, tone * 0.97];
		},
		[255, 255, 255],
	);
}

/**
 * Rubble stone: rounded stones of many sizes and colors from cream to ochre, with wide dark joints.
 * Each texel finds the nearest two of a jittered set of stones, in a pattern that tiles.
 */
function rubbleMap(ctx: SketchContext): Texture {
	const next = random(71);
	const cells = 12;
	const stones = Array.from({ length: cells * cells }, () => ({
		x: next(),
		y: next(),
		tone: 0.84 + next() * 0.2,
		warm: next(),
		stretch: 0.75 + next() * 0.6,
	}));
	return surfaceMap(
		ctx,
		512,
		(u, v) => {
			let [first, second] = [9, 9];
			let found = stones[0] as (typeof stones)[number];
			const [cu, cv] = [Math.floor(u * cells), Math.floor(v * cells)];
			for (let i = -1; i <= 1; i++)
				for (let j = -1; j <= 1; j++) {
					const [ci, cj] = [(cu + i + cells) % cells, (cv + j + cells) % cells];
					const stone = stones[cj * cells + ci] as (typeof stones)[number];
					const dx = (cu + i + stone.x - u * cells) * stone.stretch;
					const dy = cv + j + stone.y - v * cells;
					const d = hypot(dx, dy);
					if (d < first) {
						second = first;
						first = d;
						found = stone;
					} else if (d < second) second = d;
				}
			const joint = 1 - Math.min(1, Math.max(0, (second - first - 0.05) / 0.16));
			const mottle = 1 + noise.fbm2(u * 28, v * 28, 3, 28) * 0.3;
			const tone = found.tone * mottle * (1 - joint * 0.22);
			const [r, g, b] = [214 + found.warm * 8, 198 + found.warm * 2, 172 - found.warm * 12];
			return [Math.min(255, r * tone), Math.min(255, g * tone), Math.min(255, b * tone)];
		},
		[255, 255, 255],
	);
}

/** Ashlar: coursed blocks of pale limestone, a little varied, with thin joints. */
function ashlarMap(ctx: SketchContext): Texture {
	const next = random(19);
	const [rows, cols] = [6, 3];
	const tones = Array.from({ length: rows * cols }, () => 0.9 + next() * 0.16);
	return surfaceMap(
		ctx,
		256,
		(u, v) => {
			const row = Math.floor(v * rows);
			const shifted = (u + ((row % 2) * 0.5) / cols + 1) % 1;
			const col = Math.floor(shifted * cols);
			const [fu, fv] = [shifted * cols - col, v * rows - row];
			const joint = Math.min(fu, 1 - fu) < 0.022 || Math.min(fv, 1 - fv) < 0.05;
			const mottle = 1 + noise.fbm2(u * 16, v * 16, 3, 16) * 0.14;
			const tone = (tones[row * cols + col] as number) * mottle * (joint ? 0.7 : 1);
			return [Math.min(255, 232 * tone), Math.min(255, 214 * tone), Math.min(255, 178 * tone)];
		},
		[255, 255, 255],
	);
}

/** Roof tiles: rows of round tiles in many fired tones, dark at the joints, with lichen's patches. */
function tileMap(ctx: SketchContext): Texture {
	const next = random(113);
	const [rows, cols] = [8, 8];
	const tones = Array.from({ length: rows * cols }, () => 0.72 + next() * 0.4);
	return surfaceMap(
		ctx,
		256,
		(u, v) => {
			const row = Math.floor(v * rows);
			const col = Math.floor(u * cols);
			const [fu, fv] = [u * cols - col, v * rows - row];
			const round = Math.sin(fu * Math.PI);
			const lap = 0.7 + 0.3 * Math.min(1, fv * 3.5);
			const tone = (tones[row * cols + col] as number) * (0.42 + 0.58 * round) * lap;
			const lichen = Math.max(0, noise.fbm2(u * 9, v * 9, 3, 9) + 0.06) * 1.3;
			const [r, g, b] = [204 - lichen * 90, 116 - lichen * 24, 78 - lichen * 4];
			return [Math.min(255, r * tone), Math.min(255, g * tone), Math.min(255, b * tone)];
		},
		[208, 124, 86],
	);
}

/** Adds a flat strip over the ground, from a line of points, with a color at each side. */
function strip(
	b: Build,
	line: readonly { x: number; y: number; z: number }[],
	half: number | ((k: number) => number),
	color: Color | ((k: number) => Color),
	lift: number | ((k: number) => number) = ROAD_LIFT,
	cross: (k: number) => number = () => 0,
): void {
	const first = b.positions.length / 3;
	line.forEach((p, k) => {
		const a = line[Math.max(0, k - 1)] ?? p;
		const c = line[Math.min(line.length - 1, k + 1)] ?? p;
		const length = hypot(c.x - a.x, c.z - a.z) || 1;
		const nx = -(c.z - a.z) / length;
		const nz = (c.x - a.x) / length;
		const width = typeof half === 'number' ? half : half(k);
		const tint = typeof color === 'function' ? color(k) : color;
		const raise = typeof lift === 'number' ? lift : lift(k);
		for (const side of [-1, 1]) {
			b.positions.push(
				p.x + nx * side * width,
				p.y + raise + cross(k) * side * width,
				p.z + nz * side * width,
			);
			b.colors.push(tint[0], tint[1], tint[2]);
			b.uvs.push(0, 0);
		}
		if (k + 1 < line.length) {
			const at = first + k * 2;
			b.indices.push(at, at + 1, at + 2, at + 1, at + 3, at + 2);
		}
	});
}

/**
 * A ribbon that lies on the ground across its width too, for turf, with a color along its length
 * and across it. `across` is the number of bands from one edge to the other, so mown stripes show.
 * The color takes a station's place along the line and the point's offset across it, from -1 to 1.
 * The first texture coordinate is the way in from the nearest edge, in meters.
 */
function ribbon(
	b: Build,
	line: readonly { x: number; z: number }[],
	half: (k: number) => number,
	color: (k: number, t: number) => Color,
	lift: number,
	across = 4,
): void {
	const first = b.positions.length / 3;
	let along = 0;
	const ways = line.map((p, k) => {
		const last = line[k - 1] ?? p;
		along += hypot(p.x - last.x, p.z - last.z);
		return along;
	});
	line.forEach((p, k) => {
		const a = line[Math.max(0, k - 1)] ?? p;
		const c = line[Math.min(line.length - 1, k + 1)] ?? p;
		const length = hypot(c.x - a.x, c.z - a.z) || 1;
		const [nx, nz] = [-(c.z - a.z) / length, (c.x - a.x) / length];
		// The way in from the nearer end, so an edge that breaks up runs round the ends too.
		const end = Math.min(ways[k] as number, along - (ways[k] as number));
		for (let w = 0; w <= across; w++) {
			const t = (w / across) * 2 - 1;
			const off = t * half(k);
			const [x, z] = [p.x + nx * off, p.z + nz * off];
			const tint = color(k, t);
			b.positions.push(x, groundHeight(x, z) + lift, z);
			b.colors.push(tint[0], tint[1], tint[2]);
			b.uvs.push(Math.min(half(k) * (1 - Math.abs(t)), end), 0);
		}
		if (k + 1 < line.length)
			for (let w = 0; w < across; w++) {
				const at = first + k * (across + 1) + w;
				b.indices.push(at, at + 1, at + across + 1, at + 1, at + across + 2, at + across + 1);
			}
	});
}

/**
 * Adds a road's asphalt as a row of three points at each station, with a shallow crown across it.
 * The color may vary across the width too, so the worn edges show, and a camera at its closest
 * range does not read the surface as one flat strip. `town` is 1 for a street with the town's pale sand
 * beside it, and 0 for a road through soil. The crown flattens where a road runs inside
 * the road that it meets, so no lip stands over the other road's surface.
 */
function crownStrip(
	b: Build,
	line: readonly { x: number; y: number; z: number }[],
	half: (k: number) => number,
	color: (k: number, t: number) => Color,
	lift: (k: number) => number,
	cross: (k: number) => number,
	town: number,
): void {
	const crown = (k: number) => (lift(k) === ROAD_LIFT ? ROAD_CROWN : 0);
	const first = b.positions.length / 3;
	line.forEach((p, k) => {
		const a = line[Math.max(0, k - 1)] ?? p;
		const c = line[Math.min(line.length - 1, k + 1)] ?? p;
		const length = hypot(c.x - a.x, c.z - a.z) || 1;
		const [nx, nz] = [-(c.z - a.z) / length, (c.x - a.x) / length];
		const width = half(k);
		const raise = lift(k);
		for (const t of [-1, 0, 1]) {
			const off = t * width;
			const tint = color(k, t);
			b.positions.push(
				p.x + nx * off,
				p.y + raise + cross(k) * off + crown(k) * (1 - t * t),
				p.z + nz * off,
			);
			b.colors.push(tint[0], tint[1], tint[2]);
			// The way in from the asphalt's edge, in meters, by which the surface breaks up there.
			b.uvs.push((1 - Math.abs(t)) * width, town);
		}
		if (k + 1 < line.length) {
			const at = first + k * 3;
			b.indices.push(at, at + 1, at + 3, at + 1, at + 4, at + 3);
			b.indices.push(at + 1, at + 2, at + 4, at + 2, at + 5, at + 4);
		}
	});
}

/**
 * A filled disc over the ground, for a turning circle or a green, by its radius along each bearing.
 * Its texture coordinates give the way in from its rim, in meters.
 * Its color may vary by place, so a green takes its mown stripes.
 */
function patch(
	b: Build,
	cx: number,
	cz: number,
	radius: (bearing: number) => number,
	color: Color | ((x: number, z: number) => Color),
	lift: number,
	height: (x: number, z: number) => number = groundHeight,
	sides = 40,
	rings = 4,
): void {
	const first = b.positions.length / 3;
	for (let ring = 0; ring <= rings; ring++)
		for (let k = 0; k < sides; k++) {
			const a = (k / sides) * Math.PI * 2;
			const r = (radius(a) * ring) / rings;
			const x = cx + Math.cos(a) * r;
			const z = cz + Math.sin(a) * r;
			const tint = typeof color === 'function' ? color(x, z) : color;
			b.positions.push(x, height(x, z) + lift, z);
			b.colors.push(tint[0], tint[1], tint[2]);
			b.uvs.push((radius(a) * (rings - ring)) / rings, 0);
		}
	for (let ring = 0; ring < rings; ring++)
		for (let k = 0; k < sides; k++) {
			const n = (k + 1) % sides;
			const [a, c] = [first + ring * sides + k, first + ring * sides + n];
			const [d, e] = [a + sides, c + sides];
			b.indices.push(a, c, d, c, e, d);
		}
}

/** A point on a wall's line, on the ground or the road that the wall stands on. */
interface WallPoint {
	readonly x: number;
	readonly y: number;
	readonly z: number;
}

/** Half a dry stone wall's thickness, and the longest corner between two lengths, in meters. */
const WALL_HALF = 0.26;
const WALL_CORNER = 0.42;
/** How far a wall's foot lies under the ground beside it, and how far beside it looks, in meters. */
const WALL_SUNK = 0.3;
const WALL_BESIDE = 0.5;
/** The places along a length of wall that its foot reaches under the ground at. */
const WALL_FEET = [0, 0.25, 0.5, 0.75, 1] as const;

/** Half the thickness at `at` of a wall that runs from `from` to `to` there, cut so both lengths meet. */
function wallCorner(from: WallPoint, at: WallPoint, to: WallPoint): readonly [number, number] {
	const side = (a: WallPoint, c: WallPoint): readonly [number, number] => {
		const length = hypot(c.x - a.x, c.z - a.z) || 1;
		return [-(c.z - a.z) / length, (c.x - a.x) / length];
	};
	const [one, two] = [
		from === at ? side(at, to) : side(from, at),
		at === to ? side(from, at) : side(at, to),
	];
	const [sx, sz] = [one[0] + two[0], one[1] + two[1]];
	const long = hypot(sx, sz);
	if (long < 1e-3) return [one[0] * WALL_HALF, one[1] * WALL_HALF];
	const reach = Math.min(WALL_CORNER, (2 * WALL_HALF) / long);
	return [(sx / long) * reach, (sz / long) * reach];
}

/**
 * Adds one length of dry stone wall, with its top and its two faces from under the ground up. The
 * lengths before and after it, by their far ends, share its corners, so a bend shows no gap.
 */
function wallStretch(
	b: Build,
	a: WallPoint,
	c: WallPoint,
	high: number,
	color: Color,
	cHigh = high,
	before: WallPoint = a,
	after: WallPoint = c,
): void {
	const [[ax, az], [cx, cz]] = [wallCorner(before, a, c), wallCorner(a, c, after)];
	const length = hypot(c.x - a.x, c.z - a.z) || 1;
	const [bx, bz] = [(-(c.z - a.z) / length) * WALL_BESIDE, ((c.x - a.x) / length) * WALL_BESIDE];
	// The foot follows the ground on the wall's lower side, however steep the ground falls away.
	const deep = Math.max(
		0.6,
		...WALL_FEET.map((t) => {
			const [x, z] = [a.x + (c.x - a.x) * t, a.z + (c.z - a.z) * t];
			const low = Math.min(groundHeight(x + bx, z + bz), groundHeight(x - bx, z - bz));
			return a.y + (c.y - a.y) * t - low + WALL_SUNK;
		}),
	);
	const [a0, a1] = [a.y - deep, a.y + high];
	const [c0, c1] = [c.y - deep, c.y + cHigh];
	b.mapped = true;
	quad(
		b,
		[a.x + ax, a0, a.z + az],
		[c.x + cx, c0, c.z + cz],
		[c.x + cx, c1, c.z + cz],
		[a.x + ax, a1, a.z + az],
		color,
	);
	quad(
		b,
		[c.x - cx, c0, c.z - cz],
		[a.x - ax, a0, a.z - az],
		[a.x - ax, a1, a.z - az],
		[c.x - cx, c1, c.z - cz],
		color,
	);
	b.mapped = false;
	const cap: Color = [color[0] * 1.15, color[1] * 1.12, color[2] * 1.06];
	const [px, pz, qx, qz] = [ax * 1.25, az * 1.25, cx * 1.25, cz * 1.25];
	quad(
		b,
		[a.x + px, a1 + 0.08, a.z + pz],
		[c.x + qx, c1 + 0.08, c.z + qz],
		[c.x - qx, c1 + 0.08, c.z - qz],
		[a.x - px, a1 + 0.08, a.z - pz],
		cap,
	);
	quad(
		b,
		[a.x + px, a1 - 0.02, a.z + pz],
		[c.x + qx, c1 - 0.02, c.z + qz],
		[c.x + qx, c1 + 0.08, c.z + qz],
		[a.x + px, a1 + 0.08, a.z + pz],
		cap,
	);
	quad(
		b,
		[c.x - qx, c1 - 0.02, c.z - qz],
		[a.x - px, a1 - 0.02, a.z - pz],
		[a.x - px, a1 + 0.08, a.z - pz],
		[c.x - qx, c1 + 0.08, c.z - qz],
		cap,
	);
}

/** How far a retaining wall's foot runs under its road, so it meets ground that falls away. */
const RETAINING_FOOT = 3.5;

/** The least height of a retaining wall's end that turns into its bank, and how far it runs in, in meters. */
const WING_LEAST = 1.5;
const WING = 4.4;

/** One unbroken run of retaining wall through its stations, with its face, its back and a stone cap. */
function retainingRun(
	b: Build,
	stations: readonly { x: number; y: number; z: number; high: number; wing?: boolean }[],
	color: Color,
): void {
	const cap: Color = [color[0] * 1.12, color[1] * 1.1, color[2] * 1.04];
	const across = stations.map((p, k) => {
		const a = stations[Math.max(0, k - 1)] ?? p;
		const c = stations[Math.min(stations.length - 1, k + 1)] ?? p;
		const length = hypot(c.x - a.x, c.z - a.z) || 1;
		return [(-(c.z - a.z) / length) * 0.3, ((c.x - a.x) / length) * 0.3] as const;
	});
	// An end that no wing holds slopes down into the ground, so the run starts and stops with no cut face.
	const last = stations.length - 1;
	const buried = (p: (typeof stations)[0], k: number) =>
		(k === 0 || k === last) && !p.wing ? { ...p, high: -0.1 } : p;
	for (let k = 0; k + 1 < stations.length; k++) {
		const [p, q] = [
			buried(stations[k] as (typeof stations)[0], k),
			buried(stations[k + 1] as (typeof stations)[0], k + 1),
		];
		const [[ax, az], [cx, cz]] = [across[k], across[k + 1]] as [
			readonly [number, number],
			readonly [number, number],
		];
		const [p1, q1] = [p.y + p.high, q.y + q.high];
		b.mapped = true;
		for (const s of [1, -1]) {
			const [from, to] = s > 0 ? [p, q] : [q, p];
			const [fx, fz, tx, tz] = s > 0 ? [ax, az, cx, cz] : [cx, cz, ax, az];
			quad(
				b,
				[from.x + fx * s, from.y - RETAINING_FOOT, from.z + fz * s],
				[to.x + tx * s, to.y - RETAINING_FOOT, to.z + tz * s],
				[to.x + tx * s, to.y + to.high, to.z + tz * s],
				[from.x + fx * s, from.y + from.high, from.z + fz * s],
				color,
			);
		}
		b.mapped = false;
		quad(
			b,
			[p.x + ax * 1.2, p1 + 0.07, p.z + az * 1.2],
			[q.x + cx * 1.2, q1 + 0.07, q.z + cz * 1.2],
			[q.x - cx * 1.2, q1 + 0.07, q.z - cz * 1.2],
			[p.x - ax * 1.2, p1 + 0.07, p.z - az * 1.2],
			cap,
		);
	}
}

/** The first stretches of a road at a mouth that are cut finer, and the parts that each is cut into. */
const MOUTH_CUTS = 3;
const MOUTH_PARTS = 3;
/** How near another road's end a road is cut finer too, in meters. */
const MOUTH_NEAR = 9;
/** The points across a road's flat shoulder, from one edge to the other, plain and in a mouth. */
const SHOULDER_ACROSS = [-1, 1] as const;
const MOUTH_ACROSS = [-1, -0.7, -0.35, 0, 0.35, 0.7, 1] as const;
/** How far a shoulder lies under the asphalt that crosses it, and how far round a point it looks, in meters. */
const SHOULDER_UNDER = 0.03;
const SHOULDER_LOOK = 0.35;

/**
 * A call that gives the lowest height of a mesh's faces at a point and `look` meters round it, or no
 * limit off them.
 */
export function lowestOver(b: Build, look: number): (x: number, z: number) => number {
	const cell = 4;
	const key = (i: number, j: number) => i * 65536 + j;
	const cells = new Map<number, number[]>();
	const { positions: at, indices } = b;
	const corner = (k: number) => (indices[k] as number) * 3;
	const [xOf, yOf, zOf] = [0, 1, 2].map((axis) => (v: number) => at[v + axis] as number) as [
		(v: number) => number,
		(v: number) => number,
		(v: number) => number,
	];
	for (let k = 0; k < indices.length; k += 3) {
		const [p, q, r] = [corner(k), corner(k + 1), corner(k + 2)];
		const [x0, x1] = [Math.min(xOf(p), xOf(q), xOf(r)), Math.max(xOf(p), xOf(q), xOf(r))];
		const [z0, z1] = [Math.min(zOf(p), zOf(q), zOf(r)), Math.max(zOf(p), zOf(q), zOf(r))];
		for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++)
			for (let j = Math.floor(z0 / cell); j <= Math.floor(z1 / cell); j++) {
				const list = cells.get(key(i, j));
				if (list) list.push(k);
				else cells.set(key(i, j), [k]);
			}
	}
	/** The top face's height at a point, which is the surface that a visitor sees there. */
	const topAt = (x: number, z: number): number => {
		let top = -Infinity;
		for (const k of cells.get(key(Math.floor(x / cell), Math.floor(z / cell))) ?? []) {
			const [p, q, r] = [corner(k), corner(k + 1), corner(k + 2)];
			const [ax, az] = [xOf(p) - xOf(r), zOf(p) - zOf(r)];
			const [cx, cz] = [xOf(q) - xOf(r), zOf(q) - zOf(r)];
			const area = ax * cz - az * cx;
			if (!area) continue;
			const [dx, dz] = [x - xOf(r), z - zOf(r)];
			const [u, v] = [(dx * cz - dz * cx) / area, (ax * dz - az * dx) / area];
			if (u < 0 || v < 0 || u + v > 1) continue;
			top = Math.max(top, u * yOf(p) + v * yOf(q) + (1 - u - v) * yOf(r));
		}
		return top === -Infinity ? Infinity : top;
	};
	return (x, z) => {
		let low = topAt(x, z);
		for (const [i, j] of [
			[1, 0],
			[-1, 0],
			[0, 1],
			[0, -1],
		] as const)
			low = Math.min(low, topAt(x + i * look, z + j * look));
		return low;
	};
}

/** The roads as one mesh, worn and warm with a pale edge, and each house's graded drive. */
export function roadMesh(): { tar: Build; kerbs: Build; verges: Build } {
	const tarmac = build();
	const kerbs = build();
	const verges = build();
	/**
	 * How a road's mouth tilts across its width to lie on the slope of the road it meets there, and that
	 * road's half width, over which the tilt holds.
	 */
	const mouthSlope = (road: Road, end: RoadPoint, next: RoadPoint): [number, number] => {
		let [parent, at, least] = [undefined as Road | undefined, 0, 2];
		for (const other of ROADS) {
			if (other === road) continue;
			other.points.forEach((p, k) => {
				const d = hypot(p.x - end.x, p.z - end.z);
				if (d < least) [parent, at, least] = [other, k, d];
			});
		}
		if (!parent) return [0, 0];
		const u = parent.points[Math.max(0, at - 1)] as RoadPoint;
		const v = parent.points[Math.min(parent.points.length - 1, at + 1)] as RoadPoint;
		const run = hypot(v.x - u.x, v.z - u.z) || 1;
		const [tx, tz] = [(v.x - u.x) / run, (v.z - u.z) / run];
		const length = hypot(next.x - end.x, next.z - end.z) || 1;
		const [nx, nz] = [-(next.z - end.z) / length, (next.x - end.x) / length];
		return [((v.y - u.y) / run) * (tx * nx + tz * nz), parent.half];
	};
	// All the asphalt comes first, so every shoulder can pass under it.
	const laid = ROADS.map((road) => {
		const { points, half, end } = road;
		const last = points.length - 1;
		// A hill road's edge is worn earth, and only the town's streets have a pale kerb.
		const paved = half >= MAIN && half < 2.8;
		const b = paved ? kerbs : verges;
		const dust: Color = paved ? [0.42, 0.36, 0.27] : VERGE_SOIL;
		const [startSlope, startWide] =
			end === 'loop' ? [0, 0] : mouthSlope(road, points[0] as RoadPoint, points[1] as RoadPoint);
		// A far end's stretch runs the other way along the road, so its normal is the other way round.
		const [endSlope, endWide] =
			end === 'junction'
				? mouthSlope(road, points[last] as RoadPoint, points[last - 1] as RoadPoint)
				: [0, 0];
		const tilt = (slope: number, past: number) =>
			slope * (1 - Math.min(1, Math.max(0, past) / MOUTH_RUN)) ** 2;
		const cross = (k: number) =>
			tilt(startSlope, k * 3 - startWide) - tilt(endSlope, (last - k) * 3 - endWide);
		// A road widens into a short flared mouth where it meets another, as junctions are built.
		const flare = (k: number) => {
			const fromStart = k * 3;
			const fromEnd = (points.length - 1 - k) * 3;
			const reach = Math.min(fromStart, end === 'junction' ? fromEnd : 99);
			return 1 + 0.8 * (1 - Math.min(1, reach / MOUTH_RUN)) ** 2;
		};
		// Inside the road that it meets, a road's surface lies under that road's, so one surface shows.
		const under = (k: number) => {
			const near = Math.min(end === 'loop' ? last : k, end === 'junction' ? last - k : last);
			const [a, b] = [Math.floor(near), Math.ceil(near)];
			const [from, to] = [MOUTH_UNDER[a] ?? 0, MOUTH_UNDER[b] ?? 0];
			return ROAD_LIFT - (from + (to - from) * (near - a));
		};
		// The surface goes a little lighter and darker along the way, as patched roads do. The main
		// road is the one strong line, and the lanes are paler and narrower.
		const tar = half >= CLIMB ? 0.1 : half >= LANE + 0.1 ? 0.12 : 0.13;
		// The asphalt carries a fine mottle of its own along the way, and its worn edges read paler
		// than its middle, so a road at eye level is not one flat colored strip.
		const tone = (k: number, t = 1): Color => {
			const p = points[k] as RoadPoint;
			const fine =
				1 +
				0.16 * noise.value2(p.x * 0.05, p.z * 0.05) +
				0.09 * noise.value2(p.x * 0.75 + 17, p.z * 0.75) +
				0.05 * noise.value2(p.x * 2.6 + 31, p.z * 2.6);
			const value = tar * Math.max(0.7, fine) * (Math.abs(t) < 0.5 ? 0.94 : 1.06);
			return [value * 1.08, value, value * 0.9];
		};
		crownStrip(tarmac, points, (k) => half * flare(k), tone, under, cross, paved ? 1 : 0);
		if (end === 'circle') {
			const tail = points[last] as RoadPoint;
			const flat = () => tail.y;
			patch(tarmac, tail.x, tail.z, () => circleRadius(half), tone(last), ROAD_LIFT + 0.01, flat);
		}
		return { road, b, dust, cross, flare, under };
	});
	const asphalt = lowestOver(tarmac, SHOULDER_LOOK);
	for (const { road, b, dust, cross, flare, under } of laid) {
		const { points, half, end } = road;
		const last = points.length - 1;
		// The shoulder is cut finer at a mouth, its own or another road's, where it passes under asphalt.
		const mouths = ROADS.flatMap((other) =>
			other === road
				? []
				: [other.points[0] as RoadPoint, other.points[other.points.length - 1] as RoadPoint],
		);
		const fineAt = (k: number) => {
			if (end !== 'loop' && k < MOUTH_CUTS) return true;
			if (end !== 'loop' && last - k <= MOUTH_CUTS) return true;
			const p = points[k] as RoadPoint;
			return mouths.some((m) => hypot(m.x - p.x, m.z - p.z) < MOUTH_NEAR);
		};
		const runs: { from: number; to: number; fine: boolean }[] = [];
		for (let k = 0; k < last; k++) {
			const [fine, run] = [fineAt(k) || fineAt(k + 1), runs[runs.length - 1]];
			if (run?.fine === fine) run.to = k + 1;
			else runs.push({ from: k, to: k + 1, fine });
		}
		const inner = (k: number) => (half + ROAD_VERGE) * flare(k);
		const flat = (k: number) => under(k) - VERGE_DROP;
		// The flat shoulder, and on each side the raised edge that slopes down to the ground.
		for (const { from: start, to: stop, fine } of runs) {
			const parts = fine ? MOUTH_PARTS : 1;
			const stations = Array.from(
				{ length: (stop - start) * parts + 1 },
				(_, i) => start + i / parts,
			);
			for (const across of [
				(k: number) =>
					(fine ? MOUTH_ACROSS : SHOULDER_ACROSS).map((t) => [t * inner(k), flat(k)] as const),
				(k: number) =>
					[
						[-inner(k) - ROAD_SKIRT, SKIRT_END],
						[-inner(k), flat(k)],
					] as const,
				(k: number) =>
					[
						[inner(k), flat(k)],
						[inner(k) + ROAD_SKIRT, SKIRT_END],
					] as const,
			]) {
				const first = b.positions.length / 3;
				let wide = 0;
				stations.forEach((k, row) => {
					const from = points[Math.floor(k)] as RoadPoint;
					const to = points[Math.min(last, Math.floor(k) + 1)] as RoadPoint;
					const t = k - Math.floor(k);
					const a = points[Math.max(0, Math.round(k) - 1)] as RoadPoint;
					const c = points[Math.min(last, Math.round(k) + 1)] as RoadPoint;
					const length = hypot(c.x - a.x, c.z - a.z) || 1;
					const [nx, nz] = [-(c.z - a.z) / length, (c.x - a.x) / length];
					const [px, pz] = [from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t];
					const py = from.y + (to.y - from.y) * t;
					const line = across(k);
					wide = line.length;
					for (const [off, lift] of line) {
						const [x, z] = [px + nx * off, pz + nz * off];
						b.positions.push(
							x,
							Math.min(
								py + lift + cross(k) * off,
								fine ? asphalt(x, z) - SHOULDER_UNDER : Infinity,
							),
							z,
						);
						b.colors.push(dust[0], dust[1], dust[2]);
						b.uvs.push(0, 0);
					}
					if (row + 1 === stations.length) return;
					for (let i = 0; i + 1 < wide; i++) {
						const at = first + row * wide + i;
						b.indices.push(at, at + 1, at + wide, at + 1, at + wide + 1, at + wide);
					}
				});
			}
		}
		if (end === 'circle') {
			const tail = points[last] as RoadPoint;
			patch(
				b,
				tail.x,
				tail.z,
				() => circleRadius(half) + ROAD_VERGE,
				dust,
				ROAD_LIFT - 0.04,
				() => tail.y,
			);
		}
	}
	// A house set back from its road has its own graded strip, from the road's edge to its front door.
	for (const lot of LOTS) {
		const way = wayOf(lot);
		if (way) layWay(kerbs, way);
	}
	return { tar: tarmac, kerbs, verges };
}

/** The color of a house's way, the sides of its squares in meters, and how far it lies over the ground. */
const WAY_COLOR: Color = [0.34, 0.3, 0.24];
const WAY_STEP = 0.9;
const WAY_LIFT = 0.03;
/** How near a road's edge a way keeps to its graded line, in meters. */
const WAY_ROAD = 1;
/** How far over a road's bed a way lies beneath its asphalt, in meters. */
const WAY_UNDER = 0.3;

/** Lays a house's way on its graded line, or on the ground's faces where they stand over that line. */
function layWay(b: Build, way: readonly { x: number; y: number; z: number }[]): void {
	const line = way.flatMap((p, k) => {
		const q = way[k + 1];
		if (!q) return [p];
		const count = Math.max(1, Math.ceil(hypot(q.x - p.x, q.z - p.z) / WAY_STEP));
		return Array.from({ length: count }, (_, i) => ({
			x: p.x + ((q.x - p.x) * i) / count,
			y: p.y + ((q.y - p.y) * i) / count,
			z: p.z + ((q.z - p.z) * i) / count,
		}));
	});
	const first = b.positions.length / 3;
	const wide = PATH_ACROSS.length;
	line.forEach((p, k) => {
		const a = line[Math.max(0, k - 1)] ?? p;
		const c = line[Math.min(line.length - 1, k + 1)] ?? p;
		const long = hypot(c.x - a.x, c.z - a.z) || 1;
		for (const t of PATH_ACROSS) {
			const x = p.x - ((c.z - a.z) / long) * t * WAY_HALF;
			const z = p.z + ((c.x - a.x) / long) * t * WAY_HALF;
			const edge = roadEdge(x, z);
			const graded = p.y + ROAD_LIFT - 0.02;
			// By a road the way keeps to its line, and beneath one it runs in under the asphalt.
			let y = graded;
			if (edge < 0) y = Math.min(graded, groundHeight(x, z) + WAY_UNDER);
			else if (edge > WAY_ROAD) y = Math.max(graded, facedGround(x, z) + WAY_LIFT);
			b.positions.push(x, y, z);
			b.colors.push(...WAY_COLOR);
			b.uvs.push(0, 0);
		}
		if (k + 1 === line.length) return;
		for (let i = 0; i + 1 < wide; i++) {
			const at = first + k * wide + i;
			b.indices.push(at, at + 1, at + wide, at + 1, at + wide + 1, at + wide);
		}
	});
}

/** The soil's color by a hill road, as the road's shoulder has it. */
const VERGE_SOIL: Color = [0.32, 0.26, 0.155];

/** The half width of a footpath's trodden earth, with the ragged edge that crumbles off it, in meters. */
const PATH_HALF = 0.95;
/** How far a footpath lies over the ground, and the steps along it and across it, in meters. */
const PATH_LIFT = 0.035;
/** How far a path may rise over the ground to clear the ground's straight faces, in meters. */
const PATH_MOST = 0.08;
const PATH_STEP = 0.4;
const PATH_ACROSS = [-1, -0.5, 0, 0.5, 1] as const;

/** The half width of the way round a house to its garden, in meters. */
const GARDEN_PATH_HALF = 0.55;

/**
 * The footpaths over the town's banks, and the ways round the houses to their gardens: trodden earth
 * that follows the ground, thinnest at its edges.
 */
function footpathMesh(): Build {
	const b = build();
	const paths = [
		...FOOTPATHS.map((path) => ({ path, wide: PATH_HALF, step: PATH_STEP })),
		...townGardens().map(({ path }) => ({ path, wide: GARDEN_PATH_HALF, step: 2 * PATH_STEP })),
	];
	for (const { path, wide: halfWidth, step } of paths) {
		const line = path.flatMap(([ax, az], k) => {
			const next = path[k + 1];
			if (!next) return [[ax, az] as const];
			const count = Math.ceil(hypot(next[0] - ax, next[1] - az) / step);
			return Array.from({ length: count }, (_, i) => {
				const t = i / count;
				return [ax + (next[0] - ax) * t, az + (next[1] - az) * t] as const;
			});
		});
		const first = b.positions.length / 3;
		const wide = PATH_ACROSS.length;
		line.forEach(([x, z], k) => {
			const [ax, az] = line[Math.max(0, k - 2)] as readonly [number, number];
			const [cx, cz] = line[Math.min(line.length - 1, k + 2)] as readonly [number, number];
			const long = hypot(cx - ax, cz - az) || 1;
			// The path swells and narrows as people step around each other.
			const half = halfWidth * (1 + 0.22 * noise.value2(x * 0.5, z * 0.5));
			const ends = Math.min(1, k / 2, (line.length - 1 - k) / 2);
			for (const t of PATH_ACROSS) {
				const [px, pz] = [x - ((cz - az) / long) * t * half, z + ((cx - ax) / long) * t * half];
				const edge = 1 - Math.abs(t);
				b.positions.push(
					px,
					Math.min(facedGround(px, pz), drawnGround(px, pz) + PATH_MOST) +
						PATH_LIFT * (0.35 + edge),
					pz,
				);
				const tone = 0.92 + 0.16 * noise.value2(px * 1.3 + 7, pz * 1.3) + 0.08 * edge;
				b.colors.push(0.58 * tone, 0.48 * tone, 0.35 * tone);
				b.uvs.push(edge * half * (0.4 + 0.6 * ends), 0);
			}
			if (k + 1 === line.length) return;
			for (let i = 0; i + 1 < wide; i++) {
				const at = first + k * wide + i;
				b.indices.push(at, at + wide, at + 1, at + 1, at + wide, at + wide + 1);
			}
		});
	}
	return b;
}

/** The distance between two places beside a road that may be trodden, in meters, and their share. */
const TRODDEN_STEP = 2.2;
const TRODDEN_SHARE = 0.6;
/** How far off a road's edge its trodden side reaches, in meters. */
const TRODDEN_REACH = 2.6;

/** How far past the town's edge the houses keep gardens, in meters. */
export const GARDEN_MARGIN = 70;
/** How far a garden's ground keeps from the road's edge, in meters. */
const GARDEN_ROAD = 0.9;
/** How far a garden keeps from every house, in meters: less than the room to walk round one. */
const GARDEN_HOUSE = 0.7;
let gardens: Garden[] | undefined;

/** The gardens of the town's houses, found once. */
export function townGardens(): readonly Garden[] {
	if (gardens) return gardens;
	const walled = onRetainingWall();
	const housed = insideHouses(LOTS, GARDEN_HOUSE);
	const floor = squareFloor();
	gardens = houseGardens(
		// The country's houses bring walled plots of their own.
		HOUSE_LOTS.filter(
			(lot) =>
				lot.garden < 0 && hypot(lot.x - TOWN.x, lot.z - TOWN.z) < TOWN.radius + GARDEN_MARGIN,
		),
		{
			height: drawnGround,
			free: (x, z) =>
				roadEdge(x, z) > GARDEN_ROAD &&
				!inWater(x, z) &&
				harbourShare(x, z) < 0.05 &&
				!housed(x, z) &&
				!walled(x, z) &&
				!underChurch(x, z) &&
				footpath(x, z) < 0.05 &&
				(Math.abs(x - floor.x) > floor.halfX + 1 || Math.abs(z - floor.z) > floor.halfZ + 1),
		},
	);
	return gardens;
}

/** The length of a stretch of a garden's wall, in meters, and the wall's height over the ground. */
const GARDEN_WALL_STEP = 2.6;
const GARDEN_WALL = 0.42;

/** Builds the low dry stone wall round each garden, as part of the town's stone. */
function buildGardenWalls(b: Build): Build {
	for (const garden of townGardens()) {
		const line = gardenWalls(garden, GARDEN_WALL_STEP);
		const last = line.length - 2;
		for (let k = 0; k <= last; k++) {
			const [ax, az] = line[k] as Place;
			const [cx, cz] = line[k + 1] as Place;
			// The wall sinks into the ground at both of its ends.
			wallStretch(
				b,
				{ x: ax, y: drawnGround(ax, az), z: az },
				{ x: cx, y: drawnGround(cx, cz), z: cz },
				k === 0 ? 0.08 : GARDEN_WALL,
				fieldStoneTone(ax, az),
				k === last ? 0.08 : GARDEN_WALL,
			);
		}
	}
	return b;
}

/** The dark earth along the town's walls, before its doors, beside its roads and in its gardens. */
function townDirt(): Build {
	const walled = onRetainingWall();
	const floor = squareFloor();
	const beside: [number, number][] = [];
	const reach = Math.ceil(TOWN.radius / TRODDEN_STEP);
	for (let i = -reach; i <= reach; i++)
		for (let j = -reach; j <= reach; j++) {
			const [cx, cz] = [TOWN.x + i * TRODDEN_STEP, TOWN.z + j * TRODDEN_STEP];
			if (placeShare(cx, cz, 111) > TRODDEN_SHARE) continue;
			const x = cx + (placeShare(cx, cz, 112) - 0.5) * TRODDEN_STEP;
			const z = cz + (placeShare(cx, cz, 113) - 0.5) * TRODDEN_STEP;
			const off = roadEdge(x, z);
			if (off > 0.7 && off < TRODDEN_REACH) beside.push([x, z]);
		}
	const lots = HOUSE_LOTS.filter((lot) => hypot(lot.x - TOWN.x, lot.z - TOWN.z) < TOWN.radius);
	const dirt = dirtMesh(
		lots,
		{
			height: drawnGround,
			free: (x, z) =>
				roadEdge(x, z) > 0.15 &&
				harbourShare(x, z) < 0.05 &&
				!walled(x, z) &&
				!underChurch(x, z) &&
				(Math.abs(x - floor.x) > floor.halfX || Math.abs(z - floor.z) > floor.halfZ),
		},
		beside,
	);
	addGardenSoil(dirt, townGardens(), facedGround);
	return dirt;
}

/** One straight piece of a house's way, widened a little on each side where a wall must leave a gap. */
interface WayPiece {
	ax: number;
	az: number;
	bx: number;
	bz: number;
}

/** The pieces of the houses' drawn ways, listed under each cell of a coarse grid that they touch. */
function waysByCell(): Map<number, WayPiece[]> {
	const cells = new Map<number, WayPiece[]>();
	const key = (x: number, z: number) => Math.round(x / 6) * 4096 + Math.round(z / 6);
	for (const lot of LOTS) {
		const way = wayOf(lot);
		if (!way) continue;
		const [from, to] = [way[0] as RoadPoint, way[way.length - 1] as RoadPoint];
		const piece = { ax: from.x, az: from.z, bx: to.x, bz: to.z };
		const length = hypot(to.x - from.x, to.z - from.z);
		const steps = Math.ceil(length / 3);
		for (let k = 0; k <= steps; k++) {
			const [x, z] = [
				from.x + ((to.x - from.x) * k) / steps,
				from.z + ((to.z - from.z) * k) / steps,
			];
			for (let i = -1; i <= 1; i++)
				for (let j = -1; j <= 1; j++) {
					const cell = key(x + i * 6, z + j * 6);
					const list = cells.get(cell);
					if (!list) cells.set(cell, [piece]);
					else if (!list.includes(piece)) list.push(piece);
				}
		}
	}
	return cells;
}

/** Whether a piece of wall comes within the strip's half width and a little of a way's piece. */
function segmentsMeet(ax: number, az: number, cx: number, cz: number, w: WayPiece): boolean {
	const steps = Math.max(1, Math.ceil(hypot(cx - ax, cz - az) / 0.5));
	for (let k = 0; k <= steps; k++) {
		const [x, z] = [ax + ((cx - ax) * k) / steps, az + ((cz - az) * k) / steps];
		const [dx, dz] = [w.bx - w.ax, w.bz - w.az];
		const t = Math.max(
			0,
			Math.min(1, ((x - w.ax) * dx + (z - w.az) * dz) / (dx * dx + dz * dz || 1)),
		);
		if (hypot(x - (w.ax + dx * t), z - (w.az + dz * t)) < WAY_CLEAR) return true;
	}
	return false;
}

/** The stone of a terrace's wall: gray and weathered, lighter and browner along its run. */
function fieldStoneTone(x: number, z: number): Color {
	const tone = 0.27 + 0.16 * noise.fbm2(x * 0.09 + 12, z * 0.09, 2);
	const warm = 0.03 + 0.05 * noise.fbm2(x * 0.03, z * 0.03 + 9, 2);
	return [tone + warm, tone * 0.95, tone * 0.82 - warm * 0.5];
}

/** One station of a retaining wall: its place, its height, its run, and the way that leads off its road. */
interface RetainingPost {
	x: number;
	z: number;
	high: number;
	top: number;
	run: number;
	out: Place;
	/** Whether the wall stands at its full height here, and does not slope into the ground. */
	held: boolean;
	/** Whether the wall turns into its bank here, so its level cap runs along the soil's edge. */
	turns: boolean;
}

/** The pale rubble of the walls that hold the banks, and the mortar between their loose stones. */
const RETAINING_STONE: Color = [0.72, 0.66, 0.56];
const MORTAR: Color = [0.42, 0.33, 0.22];

/** The dry stone walls: one side of a whole run along each lane, and each terrace of the worked slopes. */
export function stoneWalls(): {
	mesh: Build;
	stretches: { x: number; z: number }[][];
	retaining: RetainingPost[];
	/** The tops of the runs of retaining wall, with the ends that turn into the bank. */
	tops: WallTop[][];
} {
	const b = build();
	const stretches: { x: number; z: number }[][] = [];
	const tops: WallTop[][] = [];
	const stone: Color = [0.6, 0.54, 0.44];
	const key = (x: number, z: number) => Math.round(x / 6) * 4096 + Math.round(z / 6);
	const gaps = new Set<number>();
	const ways = waysByCell();
	const crossesWay = (ax: number, az: number, cx: number, cz: number) =>
		[key(ax, az), key(cx, cz)].some((cell) =>
			ways.get(cell)?.some((w) => segmentsMeet(ax, az, cx, cz, w)),
		);
	const clear = (x: number, z: number, reach: number) => {
		for (let i = -reach; i <= reach; i++)
			for (let j = -reach; j <= reach; j++) gaps.add(key(x + i * 3, z + j * 3));
	};
	for (const lot of LOTS) clear(lot.gate.x, lot.gate.z, 1);
	// A wall stops short of every road end, so it never crosses a road's mouth.
	for (const { points, end } of ROADS) {
		if (end === 'loop') continue;
		const first = points[0] as RoadPoint;
		const last = points[points.length - 1] as RoadPoint;
		clear(first.x, first.z, 4);
		if (end === 'junction') clear(last.x, last.z, 4);
	}
	for (const { points, half } of ROADS) {
		if ((half < LANE && half !== MAIN) || half === STREET + 0.5) continue;
		// The wall stands on the road's downhill side, chosen once for each run of road.
		let run: { a: WallPoint; c: WallPoint }[] = [];
		const flush = () => {
			if (run.length * 6 >= 18) {
				// Each length keeps its own way out from the road, so two that meet share the middle of their ends.
				const line = [...run.map(({ a }) => a), (run[run.length - 1] as { c: WallPoint }).c].map(
					(p, k, all): WallPoint => {
						const end = k > 0 && k + 1 < all.length ? (run[k - 1] as { c: WallPoint }).c : p;
						return { x: (p.x + end.x) / 2, y: p.y, z: (p.z + end.z) / 2 };
					},
				);
				const last = line.length - 1;
				const at = (k: number) => line[Math.max(0, Math.min(last, k))] as WallPoint;
				// The wall's ends slope down into the ground.
				const top = (k: number) => (k === 0 || k === last ? -0.1 : 0.62);
				for (let k = 0; k < last; k++)
					wallStretch(b, at(k), at(k + 1), top(k), stone, top(k + 1), at(k - 1), at(k + 2));
				stretches.push(line.slice(1).flatMap((c, k) => [at(k), c]));
			}
			run = [];
		};
		let side = 0;
		for (let k = 4; k + 6 < points.length; k += 2) {
			const p = points[k] as RoadPoint;
			const q = points[k + 2] as RoadPoint;
			const length = hypot(q.x - p.x, q.z - p.z) || 1;
			const [nx, nz] = [-(q.z - p.z) / length, (q.x - p.x) / length];
			if (run.length === 0) side = groundHeight(p.x + nx * 8, p.z + nz * 8) < p.y ? 1 : -1;
			const off = half + 1.05;
			const [ax, az] = [p.x + nx * off * side, p.z + nz * off * side];
			const [cx, cz] = [q.x + nx * off * side, q.z + nz * off * side];
			if (
				gaps.has(key(p.x, p.z)) ||
				inland(ax, az) < 2 ||
				townShare(p.x, p.z) > 0.4 ||
				roadEdge(ax, az) < 0.2 ||
				roadEdge(cx, cz) < 0.2 ||
				crossesWay(ax, az, cx, cz)
			) {
				flush();
				continue;
			}
			run.push({
				a: { x: ax, y: p.y + ROAD_LIFT, z: az },
				c: { x: cx, y: q.y + ROAD_LIFT, z: cz },
			});
		}
		flush();
	}
	// A stone retaining wall stands where a road lies in a cut and the ground behind it stands higher than
	// a low step. Its top follows that ground, and it runs on without a break. A short run stands for nothing.
	const retaining: RetainingPost[] = [];
	let run = 0;
	for (const { points, half } of ROADS) {
		if (half < SIDE_LANE || half === STREET + 0.5) continue;
		for (const side of [1, -1]) {
			let stations: { x: number; y: number; z: number; high: number; out: Place }[] = [];
			const flushWall = () => {
				if ((stations.length - 1) * 6 >= SHORTEST_RETAINING) {
					run++;
					// The top changes by little from one stretch to the next.
					for (let pass = 0; pass < 2; pass++) {
						const order = pass === 0 ? stations : [...stations].reverse();
						for (let k = 1; k < order.length; k++) {
							const [p, q] = [order[k] as (typeof order)[0], order[k - 1] as (typeof order)[0]];
							p.high = Math.min(p.high, q.high + WALL_STEP);
						}
					}
					// Where a run must stop beside a high bank, it turns into the bank at its full height.
					const wing = (end: (typeof stations)[0] | undefined) =>
						end && end.high > WING_LEAST
							? [{ ...end, x: end.x + end.out[0] * WING, z: end.z + end.out[1] * WING, wing: true }]
							: [];
					const [before, after] = [wing(stations[0]), wing(stations[stations.length - 1])];
					const posts = [...before, ...stations, ...after];
					retainingRun(b, posts, RETAINING_STONE);
					tops.push(posts);
					stations.forEach((w, k) => {
						const end = [k === 0 && before, k + 1 === stations.length && after].filter(
							(turned) => turned !== false,
						);
						const held = end.every((turned) => turned.length > 0);
						retaining.push({
							x: w.x,
							z: w.z,
							high: w.high,
							top: w.y + w.high,
							run,
							out: w.out,
							held,
							turns: held && end.length > 0,
						});
					});
				}
				stations = [];
			};
			for (let k = 2; k + 2 < points.length; k += 2) {
				const p = points[k] as RoadPoint;
				const a = points[k - 1] as RoadPoint;
				const c = points[k + 1] as RoadPoint;
				const length = hypot(c.x - a.x, c.z - a.z) || 1;
				const [nx, nz] = [(-(c.z - a.z) / length) * side, ((c.x - a.x) / length) * side];
				const off = half + WALL_EDGE + 0.2;
				const [x, z] = [p.x + nx * off, p.z + nz * off];
				const high = groundHeight(x + nx * WALL_BEHIND, z + nz * WALL_BEHIND) - p.y;
				if (
					high < RETAINING_LEAST ||
					(gaps.has(key(p.x, p.z)) && formHeight(p.x, p.z) - p.y <= DEEP_ROAD) ||
					roadEdge(x, z) < 0.2 ||
					(stations.length > 0 &&
						crossesWay(
							(stations[stations.length - 1] as { x: number }).x,
							(stations[stations.length - 1] as { z: number }).z,
							x,
							z,
						))
				) {
					flushWall();
					continue;
				}
				stations.push({ x, y: p.y, z, high: Math.min(MOST_RETAINING, high), out: [nx, nz] });
			}
			flushWall();
		}
	}
	// A terrace's chain of walls slopes down into the ground at each end, with no cut face. None crosses
	// a park, whose lawn lies level.
	const inPark = (x: number, z: number) =>
		PARKS.some(([px, pz, radius]) => hypot(x - px, z - pz) < radius);
	const terraces = terraceWalls().filter(
		({ ax, az, bx, bz }) => !inPark(ax, az) && !inPark(bx, bz) && !crossesWay(ax, az, bx, bz),
	);
	// The far end of the length that joins one at a point, or nothing where the chain ends.
	const beyond = (x: number, z: number, self: TerraceWall): WallPoint | undefined => {
		for (const t of terraces) {
			if (t === self) continue;
			if (hypot(t.ax - x, t.az - z) < 0.5) return { x: t.bx, y: t.by, z: t.bz };
			if (hypot(t.bx - x, t.bz - z) < 0.5) return { x: t.ax, y: t.ay, z: t.az };
		}
		return undefined;
	};
	for (const terrace of terraces) {
		const { ax, ay, az, bx, by, bz } = terrace;
		const [a, c] = [
			{ x: ax, y: ay, z: az },
			{ x: bx, y: by, z: bz },
		];
		const [before, after] = [beyond(ax, az, terrace), beyond(bx, bz, terrace)];
		const tone = fieldStoneTone(ax, az);
		wallStretch(b, a, c, before ? 0.5 : -0.1, tone, after ? 0.5 : -0.1, before, after);
	}
	return { mesh: b, stretches, retaining, tops };
}

/** The cells of the ground that some lines pass through, each line drawn between its two places. */
function cellsAlong(
	lines: readonly (readonly [Place, Place])[],
): (x: number, z: number) => boolean {
	const cells = new Set<number>();
	const key = (x: number, z: number) =>
		Math.round(x / WALL_CELL) * 8192 + Math.round(z / WALL_CELL);
	for (const [[ax, az], [bx, bz]] of lines) {
		const steps = Math.ceil(hypot(bx - ax, bz - az) / (WALL_CELL / 2));
		for (let t = 0; t <= steps; t++)
			cells.add(key(ax + ((bx - ax) * t) / steps, az + ((bz - az) * t) / steps));
	}
	return (x, z) => cells.has(key(x, z));
}

/** The lengths of retaining wall, each between two stations of one run. */
const retainingLengths = (): (readonly [RetainingPost, RetainingPost])[] => {
	const { retaining } = stoneWalls();
	return retaining.flatMap((a, k) => {
		const c = retaining[k + 1];
		return c && c.run === a.run ? [[a, c] as const] : [];
	});
};

/** How far before a retaining wall its soil must lie level, in meters, and how high a face may stand there. */
const CLEAR_BEFORE = [0.35, 0.8, 1.3] as const;
const CLEAR_RISE = 0.05;

/**
 * The height that the ground is drawn from. It is the ground's own, but for the corners of the few
 * squares whose faces would stand out through the front of a retaining wall: those lie level with the
 * road, and the soil behind the wall covers them.
 */
export function wallClearGround(): (x: number, z: number) => number {
	const side = GROUND / NEAR_GRID;
	const lowered = new Map<number, number>();
	const at = (i: number, k: number) => k * (NEAR_GRID + 1) + i;
	const grid = (v: number) => Math.round((v + GROUND / 2) / side);
	const height = (x: number, z: number) =>
		Math.min(groundHeight(x, z), lowered.get(at(grid(x), grid(z))) ?? Number.POSITIVE_INFINITY);
	for (const [a, c] of retainingLengths()) {
		const steps = Math.ceil(hypot(c.x - a.x, c.z - a.z) / (side / 2));
		for (let k = 0; k <= steps; k++) {
			const t = k / steps;
			const road = (a.top - a.high) * (1 - t) + (c.top - c.high) * t;
			for (const before of CLEAR_BEFORE) {
				const x = a.x + (c.x - a.x) * t - a.out[0] * before;
				const z = a.z + (c.z - a.z) * t - a.out[1] * before;
				if (faceHeight(x, z, NEAR_GRID, height) <= road + CLEAR_RISE) continue;
				const [i, j] = [Math.floor((x + GROUND / 2) / side), Math.floor((z + GROUND / 2) / side)];
				for (const corner of [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)])
					lowered.set(corner, Math.min(lowered.get(corner) ?? Number.POSITIVE_INFINITY, road));
			}
		}
	}
	return height;
}

/** Whether a place stands within a reach in meters of a retaining wall. */
export function onRetainingWall(): (x: number, z: number, reach?: number) => boolean {
	const near = cellsAlong(
		retainingLengths().map(([a, c]) => [
			[a.x, a.z],
			[c.x, c.z],
		]),
	);
	return (x, z, reach = 0) => within(near, x, z, reach);
}

/** Whether any cell of a reach in meters round a place is marked. */
function within(
	marked: (x: number, z: number) => boolean,
	x: number,
	z: number,
	reach: number,
): boolean {
	for (let dx = -reach; dx <= reach; dx += WALL_CELL)
		for (let dz = -reach; dz <= reach; dz += WALL_CELL) if (marked(x + dx, z + dz)) return true;
	return false;
}

/**
 * The soil that fills in behind a retaining wall: how far it runs from the wall, how much it rises on
 * the way, how far under the wall's cap it starts, and how far under the road it ends at a wall's ends,
 * in meters.
 */
const BACKFILL = 6;
const BACKFILL_RISE = 0.22;
const BACKFILL_UNDER = 0.1;
const BACKFILL_END = 0.6;
/** The sides of the squares of the soil's mesh, along its wall and away from it, in meters. */
const BACKFILL_ALONG = 1.5;
const BACKFILL_ACROSS = 1;

/** The soil's height behind a length of retaining wall, `t` along it and `d` meters away from it. */
function backfillHeight(
	[a, c]: readonly [RetainingPost, RetainingPost],
	t: number,
	d: number,
): number {
	const [from, to] = [a, c].map((post) =>
		post.held ? post.top - BACKFILL_UNDER : post.top - post.high - BACKFILL_END,
	) as [number, number];
	const [x, z] = [a.x + (c.x - a.x) * t + a.out[0] * d, a.z + (c.z - a.z) * t + a.out[1] * d];
	// The soil lies level against a wall that turns into the bank, so it never stands over the cap.
	const free = (a.turns ? 0 : 1 - t) + (c.turns ? 0 : t);
	return (
		from + (to - from) * t + free * BACKFILL_RISE * d + 0.16 * noise.value2(x * 0.4, z * 0.4) - 0.08
	);
}

/** How far past a wall's end its scrub grows, and how far into the bank, in meters. */
const END_ALONG = [0.9, 1.9, 3.1, 4.5] as const;
const END_BACK = [0.3, 1.4, 2.7, 4.1] as const;
/** The least fall of the ground that the scrub at a wall's end covers, and its room to the road, in meters. */
const END_SLOPE = 0.35;
const END_ROOM = 1.4;

/** The scrub that grows over the bank where a retaining wall ends, which hides the bank's cut slope. */
export function wallEndScrub(): ShrubSpot[] {
	const near = onRetainingWall();
	return retainingLengths().flatMap(([a, c]) =>
		[
			[a, c],
			[c, a],
		].flatMap(([end, from]) => {
			if (!end?.turns || !from) return [];
			const length = hypot(end.x - from.x, end.z - from.z) || 1;
			const [ux, uz] = [(end.x - from.x) / length, (end.z - from.z) / length];
			return END_ALONG.flatMap((along) =>
				END_BACK.flatMap((back): ShrubSpot[] => {
					const at = [end.x + ux * along, end.z + uz * along] as const;
					const share = (salt: number) => placeShare(at[0] + back * 3.7, at[1], salt);
					const [x, z] = [
						at[0] + end.out[0] * back + 0.9 * (share(161) - 0.5),
						at[1] + end.out[1] * back + 0.9 * (share(162) - 0.5),
					];
					if (slopeAt(x, z) < END_SLOPE || roadEdge(x, z) < END_ROOM || near(x, z)) return [];
					return [{ x, y: groundHeight(x, z), z, scale: 0.6 + 0.6 * share(163), wild: true }];
				}),
			);
		}),
	);
}

/** The distance between the places behind a wall that may bear scrub, and the share that do. */
const SHELF_STEP = 1.6;
const SHELF_SHARE = 0.5;
/** How far the soil must stand over the ground for scrub to grow on it, in meters. */
const SHELF_SOIL = 0.1;

/** The scrub on the level soil behind the retaining walls, thickest toward the foot of the bank. */
export function shelfScrub(): ShrubSpot[] {
	return retainingLengths().flatMap(([a, c]) => {
		const spots: ShrubSpot[] = [];
		const length = hypot(c.x - a.x, c.z - a.z);
		for (let along = SHELF_STEP / 2; along < length; along += SHELF_STEP)
			for (let back = 1; back < BACKFILL; back += SHELF_STEP) {
				const share = (salt: number) => placeShare(a.x + along * 3.1, a.z + back, salt);
				const t = Math.min(1, along / length + (0.8 * (share(211) - 0.5)) / length);
				const d = back + 0.9 * (share(212) - 0.5);
				const x = a.x + (c.x - a.x) * t + a.out[0] * d;
				const z = a.z + (c.z - a.z) * t + a.out[1] * d;
				const y = backfillHeight([a, c], t, d);
				const over = y - groundHeight(x, z);
				// The soil ends where the bank's rock comes out of it, and there most seeds gather.
				if (over < SHELF_SOIL || share(213) > SHELF_SHARE / (0.6 + over)) continue;
				spots.push({ x, y, z, scale: 0.25 + 0.4 * share(214), wild: true });
			}
		return spots;
	});
}

/** How far the ground lies under a garden's floor where scrub grows at its wall's foot, in meters. */
const FOOT_FACE = 0.7;
/** The distance between the places that may bear it, how many do, and how far out they stand, in meters. */
const FOOT_STEP = 1.9;
const FOOT_SHARE = 0.45;
const FOOT_OUT = 0.55;

/** The scrub at the foot of the gardens' walls where the ground falls away under them. */
export function gardenFootScrub(): ShrubSpot[] {
	const spots: ShrubSpot[] = [];
	const near = onRetainingWall();
	for (const lot of LOTS) {
		if (lot.garden < 0) continue;
		const [w, back, front] = (GARDEN_KINDS[lot.garden] as (typeof GARDEN_KINDS)[number]).plot;
		const [sin, cos] = [Math.sin(lot.yaw), Math.cos(lot.yaw)];
		const place = (u: number, v: number) => {
			const [x, z] = [lot.x + u * cos + v * sin, lot.z - u * sin + v * cos];
			const share = (salt: number) => placeShare(x, z, salt);
			const y = groundHeight(x, z);
			if (share(171) > FOOT_SHARE || lot.y - y < FOOT_FACE) return;
			if (roadEdge(x, z) < END_ROOM || near(x, z)) return;
			spots.push({ x, y, z, scale: 0.35 + 0.45 * share(172), wild: true });
		};
		for (let u = -w; u <= w; u += FOOT_STEP) place(u, -back - FOOT_OUT);
		for (let v = -back; v <= front; v += FOOT_STEP)
			for (const side of [-1, 1]) place(side * (w + FOOT_OUT), v);
	}
	return spots;
}

/** Adds the soil that fills in behind the retaining walls and runs out into the hillside. */
function addBackfill(b: Build): Build {
	for (const length of retainingLengths()) {
		const [a, c] = length;
		const along = Math.max(1, Math.round(hypot(c.x - a.x, c.z - a.z) / BACKFILL_ALONG));
		const across = Math.round(BACKFILL / BACKFILL_ACROSS);
		const first = b.positions.length / 3;
		for (let i = 0; i <= along; i++)
			for (let k = 0; k <= across; k++) {
				const [t, d] = [i / along, k * BACKFILL_ACROSS];
				const [ox, oz] = [0, 1].map(
					(axis) => (a.out[axis] as number) * (1 - t) + (c.out[axis] as number) * t,
				) as [number, number];
				const [x, z] = [a.x + (c.x - a.x) * t + ox * d, a.z + (c.z - a.z) * t + oz * d];
				b.positions.push(x, backfillHeight(length, t, d), z);
				const tone = 0.86 + 0.28 * noise.value2(x * 0.8, z * 0.8);
				b.colors.push(VERGE_SOIL[0] * tone, VERGE_SOIL[1] * tone, VERGE_SOIL[2] * tone);
				b.uvs.push(0, 0);
			}
		// The faces look up on whichever side of the wall the soil lies.
		const turned = (c.x - a.x) * a.out[1] - (c.z - a.z) * a.out[0] > 0;
		for (let i = 0; i < along; i++)
			for (let k = 0; k < across; k++) {
				const at = first + i * (across + 1) + k;
				const [p, q] = turned ? [at + 1, at + across + 1] : [at + across + 1, at + 1];
				b.indices.push(at, p, q, p, at + across + 2, q);
			}
	}
	return b;
}

/** A place beside a retaining wall: `d` meters behind its middle, or before it below 0, and `t` along it. */
interface BesideWall {
	readonly length: readonly [RetainingPost, RetainingPost];
	readonly t: number;
	readonly d: number;
}

/** The lengths of retaining wall that a place lies beside, as near as the soil behind them reaches. */
function wallsBeside(): (x: number, z: number) => BesideWall[] {
	const side = BACKFILL * 2;
	const key = (x: number, z: number) => Math.floor(x / side) * 8192 + Math.floor(z / side);
	const cells = new Map<number, ReturnType<typeof retainingLengths>>();
	for (const length of retainingLengths()) {
		const keys = new Set<number>();
		for (const { x, z } of length)
			for (const dx of [-BACKFILL, 0, BACKFILL])
				for (const dz of [-BACKFILL, 0, BACKFILL]) keys.add(key(x + dx, z + dz));
		for (const cell of keys) cells.set(cell, [...(cells.get(cell) ?? []), length]);
	}
	return (x, z) =>
		(cells.get(key(x, z)) ?? []).flatMap((length) => {
			const [a, c] = length;
			const [dx, dz] = [c.x - a.x, c.z - a.z];
			const t = ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1);
			const d = (x - a.x - dx * t) * a.out[0] + (z - a.z - dz * t) * a.out[1];
			return t < 0 || t > 1 || Math.abs(d) > BACKFILL ? [] : [{ length, t, d }];
		});
}

/** The height that a plant stands at: the ground's, or that of the soil behind a retaining wall. */
export function plantedGround(): (x: number, z: number, ground: number) => number {
	const beside = wallsBeside();
	return (x, z, ground) =>
		beside(x, z).reduce(
			(high, { length, t, d }) => (d < 0 ? high : Math.max(high, backfillHeight(length, t, d))),
			ground,
		);
}

/** How far a plant's foot sinks into the ground, in meters for each meter of its reach. */
const FOOT_SUNK = 0.08;

/**
 * The height at which a plant stands: the lowest of the drawn ground's faces under its foot, whose
 * radius is `reach` in meters, so no side of it hangs over a slope. Behind a retaining wall it is the
 * soil's own height.
 */
export function plantFoot(): (x: number, z: number, reach: number) => number {
	const held = plantedGround();
	const drawn = wallClearGround();
	const low = (x: number, z: number) => faceSpan(x, z, NEAR_GRID, drawn)[0];
	return (x, z, reach) => {
		const ground = groundHeight(x, z);
		const soil = held(x, z, ground);
		const foot =
			soil > ground
				? soil
				: Math.min(
						low(x, z),
						low(x - reach, z),
						low(x + reach, z),
						low(x, z - reach),
						low(x, z + reach),
					);
		return foot - reach * FOOT_SUNK;
	};
}

/** The room that a trunk with its roots leaves to a retaining wall's middle, in meters. */
const TRUNK_ROOM = 2.2;

/**
 * Moves the trees that stand in a retaining wall, or close behind it, back into the soil, so no root
 * breaks through the wall. The few that stand before a wall, or that no single step clears, are left out.
 */
export function clearOfWalls(): <T extends { x: number; z: number }>(spots: readonly T[]) => T[] {
	const beside = wallsBeside();
	const near = onRetainingWall();
	return (spots) =>
		spots.flatMap((spot) => {
			const tight = beside(spot.x, spot.z).find(({ d }) => Math.abs(d) < TRUNK_ROOM);
			if (!tight) return near(spot.x, spot.z) ? [] : [spot];
			if (tight.d < -0.5) return [];
			const [ox, oz] = tight.length[0].out;
			const back = TRUNK_ROOM - tight.d;
			const [x, z] = [spot.x + ox * back, spot.z + oz * back];
			const still = beside(x, z).some(({ d }) => Math.abs(d) < TRUNK_ROOM - 0.3);
			return still ? [] : [{ ...spot, x, z }];
		});
}

/** Whether a plant of a reach in meters would grow through the low wall along a road at a place. */
export function besideRoadWall(): (x: number, z: number, reach: number) => boolean {
	const near = cellsAlong(
		stoneWalls().stretches.flatMap((run) =>
			run.slice(1).map((c, k): [Place, Place] => {
				const a = run[k] as { x: number; z: number };
				return [
					[a.x, a.z],
					[c.x, c.z],
				];
			}),
		),
	);
	return (x, z, reach) => within(near, x, z, reach);
}

/** The length of each run of retaining wall, in meters, from the walls' list. */
export function retainingRuns(retaining: readonly { run: number }[]): number[] {
	const runs = new Map<number, number>();
	for (const { run } of retaining) runs.set(run, (runs.get(run) ?? 0) + 6);
	return [...runs.values()];
}

/** The steepest ground that holds the golf course's turf, as a rise over a run. */
const GOLF_BANK = 0.3;
/** The width of a mown stripe on the golf turf, in meters, and the bands across a fairway's width. */
const MOW_STRIPE = 4.4;
const MOW_BANDS = 10;
/** How far from the sea the turf stays, where the shore's bare rock ends, and the reach of a green, in meters. */
const GOLF_SHORE = 36;
const GREEN_REACH = 17;
/** The fewest points of a fairway's line in a run of its turf. */
const SHORTEST_FAIRWAY = 12;
/** The points of a fairway's line over which its end rounds off. */
const FAIRWAY_ROUND = 5;
/** How far a wall keeps from the middle of a house's way, in meters. */
const WAY_CLEAR = 1.6;
/** The side in meters of the grid that says whether a tree stands on a wall. */
const WALL_CELL = 1;
/** How far a parasol stands from a road's edge, in meters. */
const PARASOL_FROM_ROAD = 2;

/** The stone stairs from the villages up to their towers: a tread and a riser for each step. */
function stairsMesh(): Build {
	const b = build();
	const stone: Color = [0.68, 0.63, 0.54];
	const riser: Color = [0.56, 0.52, 0.45];
	for (const stair of STAIRS) {
		const treads = stairTreads(stair);
		const last = stair[stair.length - 1] as { x: number; y: number; z: number };
		treads.forEach((t, k) => {
			const next = treads[k + 1];
			const end = next ?? last;
			const [ux, uz] = [Math.cos(t.heading), Math.sin(t.heading)];
			const [nx, nz] = [-uz * STAIR_HALF, ux * STAIR_HALF];
			const half = t.run / 2 + 0.03;
			// A tread reaches from its own point to the next one, so the flight tiles its whole line.
			const [cx, cz] = [t.x + ux * (t.run / 2), t.z + uz * (t.run / 2)];
			quad(
				b,
				[cx - ux * half - nx, t.y, cz - uz * half - nz],
				[cx - ux * half + nx, t.y, cz - uz * half + nz],
				[cx + ux * half + nx, t.y, cz + uz * half + nz],
				[cx + ux * half - nx, t.y, cz + uz * half - nz],
				stone,
			);
			// The riser stands at the tread's far edge, up to the next tread or the door's threshold.
			quad(
				b,
				[end.x - nx, t.y - 0.3, end.z - nz],
				[end.x + nx, t.y - 0.3, end.z + nz],
				[end.x + nx, end.y, end.z + nz],
				[end.x - nx, end.y, end.z - nz],
				riser,
			);
		});
	}
	// The apron from each flight's foot to its street.
	for (const apron of STAIR_APRONS)
		if (apron.length > 1) strip(b, apron, COURT_WALK_HALF, stone, 0);
	return b;
}

/**
 * The court walks that carry each flight round its court to the door: the mapped stone tops, the
 * face that holds them above the bank, and the coping where the two meet. The paving and the coping
 * are one mesh and the face another, as they take different stone.
 */
function courtWalkMeshes(): { paving: Build; face: Build } {
	const paved = build();
	const walls = build();
	paved.mapped = true;
	walls.mapped = true;
	const top: Color = [0.86, 0.81, 0.71];
	const face: Color = [0.6, 0.47, 0.29];
	const coping: Color = [0.93, 0.9, 0.82];
	STAIR_WALKS.forEach((walk, k) => {
		const [kx, kz] = KEEPS[k] as readonly [number, number, number];
		/**
		 * Each segment's outward normal, across the walk and away from the keep's middle, so the
		 * band keeps its width whichever way its line runs.
		 */
		const normals = walk.slice(0, -1).map((p, n) => {
			const q = walk[n + 1] as { x: number; z: number };
			const length = hypot(q.x - p.x, q.z - p.z) || 1;
			const [nx, nz] = [-(q.z - p.z) / length, (q.x - p.x) / length];
			const out = (p.x + q.x - 2 * kx) * nx + (p.z + q.z - 2 * kz) * nz >= 0 ? 1 : -1;
			return [nx * out, nz * out] as const;
		});
		/**
		 * A station's outward direction across the walk, its outer edge, and the ground below that
		 * edge. A bend takes its segments' mitre, so the band keeps its width round the court; a
		 * turn too sharp for a mitre keeps the incoming segment's own normal.
		 */
		const station = (m: number) => {
			const p = walk[m] as { x: number; y: number; z: number };
			const before = normals[m - 1];
			const after = normals[m];
			let [ux, uz, reach] = [0, 0, 1];
			const [sx, sz] = before && after ? [before[0] + after[0], before[1] + after[1]] : [0, 0];
			const length = hypot(sx, sz);
			const cos = before && length > 0 ? (sx * before[0] + sz * before[1]) / length : 0;
			if (before && after && cos > 1 / COURT_WALK_MITER) {
				[ux, uz, reach] = [sx / length, sz / length, 1 / cos];
			} else [ux, uz] = (after ?? before) as readonly [number, number];
			const [ox, oz] = [p.x + ux * COURT_WALK_HALF * reach, p.z + uz * COURT_WALK_HALF * reach];
			return {
				x: p.x,
				y: p.y,
				z: p.z,
				ux,
				uz,
				reach,
				ox,
				oz,
				ground: Math.min(p.y - 0.05, groundHeight(ox, oz) - 0.1),
			};
		};
		// The stair's landing meets the walk within a band's own width, so the band starts at the
		// first station clear of it: paving over that lead would fold across the turn.
		let first = 0;
		while (first + 1 < walk.length) {
			const [a, c] = [
				walk[first] as { x: number; z: number },
				walk[first + 1] as { x: number; z: number },
			];
			if (hypot(c.x - a.x, c.z - a.z) >= COURT_WALK_HALF) break;
			first++;
		}
		for (let n = first; n + 1 < walk.length; n++) {
			const [p, q] = [station(n), station(n + 1)];
			const [ipx, ipz] = [
				p.x - p.ux * COURT_WALK_HALF * p.reach,
				p.z - p.uz * COURT_WALK_HALF * p.reach,
			];
			const [iqx, iqz] = [
				q.x - q.ux * COURT_WALK_HALF * q.reach,
				q.z - q.uz * COURT_WALK_HALF * q.reach,
			];
			const py = p.y + COURT_WALK_LIFT;
			const qy = q.y + COURT_WALK_LIFT;
			// The stone top, in quads that take the map, held a little above the court's own floor so
			// the paving shows where the two share a level. A stretch that climbs splits at its middle,
			// so the paving cannot fold across a rise.
			const paving = (
				a: readonly number[],
				o: readonly number[],
				oq: readonly number[],
				iq: readonly number[],
			) => facing(paved, a, o, oq, iq, [0, 1, 0], top);
			if (Math.abs(p.y - q.y) > 0.2) {
				const mid = (p.y + q.y) / 2 + COURT_WALK_LIFT;
				paving(
					[ipx, py, ipz],
					[p.ox, py, p.oz],
					[(p.ox + q.ox) / 2, mid, (p.oz + q.oz) / 2],
					[(ipx + iqx) / 2, mid, (ipz + iqz) / 2],
				);
				paving(
					[(ipx + iqx) / 2, mid, (ipz + iqz) / 2],
					[(p.ox + q.ox) / 2, mid, (p.oz + q.oz) / 2],
					[q.ox, qy, q.oz],
					[iqx, qy, iqz],
				);
			} else paving([ipx, py, ipz], [p.ox, py, p.oz], [q.ox, qy, q.oz], [iqx, qy, iqz]);
			// Outside the court, the face that holds the walk above the bank, with its coping. Inside
			// the court, the paving's edges drop to the floor, so they read as laid stone.
			if (p.y - Math.min(groundHeight(p.ox, p.oz), groundHeight(q.ox, q.oz)) < 0.12) {
				facing(
					paved,
					[ipx, py, ipz],
					[iqx, qy, iqz],
					[iqx, q.y - 0.02, iqz],
					[ipx, p.y - 0.02, ipz],
					[-p.ux, 0, -p.uz],
					top,
				);
				facing(
					paved,
					[p.ox, py, p.oz],
					[q.ox, qy, q.oz],
					[q.ox, q.y - 0.02, q.oz],
					[p.ox, p.y - 0.02, p.oz],
					[p.ux, 0, p.uz],
					top,
				);
				continue;
			}
			const front = [normals[n]?.[0] ?? p.ux, 0, normals[n]?.[1] ?? p.uz] as const;
			facing(
				walls,
				[p.ox, py, p.oz],
				[q.ox, qy, q.oz],
				[q.ox, q.ground, q.oz],
				[p.ox, p.ground, p.oz],
				front,
				face,
			);
			// The coping: a flat band along the walk's outer edge, with a small upstand.
			const [cpx, cpz] = [
				p.x + p.ux * (COURT_WALK_HALF - 0.35) * p.reach,
				p.z + p.uz * (COURT_WALK_HALF - 0.35) * p.reach,
			];
			const [cqx, cqz] = [
				q.x + q.ux * (COURT_WALK_HALF - 0.35) * q.reach,
				q.z + q.uz * (COURT_WALK_HALF - 0.35) * q.reach,
			];
			facing(
				paved,
				[cpx, py + 0.09, cpz],
				[p.ox, py + 0.09, p.oz],
				[q.ox, qy + 0.09, q.oz],
				[cqx, qy + 0.09, cqz],
				[0, 1, 0],
				coping,
			);
			facing(
				paved,
				[p.ox, py - 0.02, p.oz],
				[q.ox, qy - 0.02, q.oz],
				[q.ox, qy + 0.09, q.oz],
				[p.ox, py + 0.09, p.oz],
				front,
				coping,
			);
		}
	});
	return { paving: paved, face: walls };
}

/** The half width of a court walk, in meters: its inner edge meets the court wall's face. */
const COURT_WALK_HALF = 1.3;
/**
 * How far the drawn court walk stands above the court's floor, in meters, so its paving shows over
 * the ground that shares its level.
 */
const COURT_WALK_LIFT = 0.06;
/**
 * The longest mitre that bends a walk's outer edge, as the ratio of its reach to the walk's half
 * width. A sharper turn keeps the segment's own normal so the edge cannot run away.
 */
const COURT_WALK_MITER = 1.6;

/** The meters that one copy of the road's grain and of the turf's grain covers. */
const ROAD_GRAIN_TILE = 5;
const TURF_GRAIN_TILE = 9;

/** Gives a mesh texture coordinates from its place on the ground, so a grain map lies level across it. */
function onGroundUvs(b: Build, tile: number): Build {
	b.uvs.length = 0;
	for (let at = 0; at < b.positions.length; at += 3)
		b.uvs.push((b.positions[at] as number) / tile, (b.positions[at + 2] as number) / tile);
	return b;
}

/** A grain of soft mottle over fine speckle, white at its brightest and `darkest` at its darkest. */
function grainMap({ textures }: SketchContext, seed: number, darkest: number) {
	const size = 512;
	const noise = new Noise(seed);
	const data = new Uint8Array(size * size * 4);
	for (let j = 0; j < size; j++)
		for (let i = 0; i < size; i++) {
			const [u, v] = [i / size, j / size];
			const mix =
				0.5 + 0.35 * noise.fbm2(u * 6, v * 6, 3, 6) + 0.4 * noise.fbm2(u * 48, v * 48, 2, 48);
			const tone = darkest + (255 - darkest) * Math.min(1, Math.max(0, mix));
			const at = (j * size + i) * 4;
			data[at] = tone;
			data[at + 1] = tone;
			data[at + 2] = tone;
			data[at + 3] = 255;
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
	});
}

/**
 * Asphalt's grain: tar patches at a road's scale, and a fine aggregate that reads when a camera
 * stands at its closest range, over a tile of a few meters.
 */
function roadGrainMap({ textures }: SketchContext) {
	const size = 512;
	const noise = new Noise(53);
	const data = new Uint8Array(size * size * 4);
	for (let j = 0; j < size; j++)
		for (let i = 0; i < size; i++) {
			const [u, v] = [i / size, j / size];
			const mix =
				0.8 +
				0.2 * noise.fbm2(u * 4, v * 4, 3, 4) +
				0.16 * noise.fbm2(u * 36, v * 36, 2, 36) +
				0.12 * noise.fbm2(u * 170, v * 170, 1, 170);
			const tone = Math.min(255, Math.max(60, 255 * mix));
			const at = (j * size + i) * 4;
			data[at] = tone;
			data[at + 1] = tone;
			data[at + 2] = tone;
			data[at + 3] = 255;
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
	});
}

/** How a form of one copy draws, and where it stands. */
interface OnceOptions extends FormOptions {
	readonly position?: readonly [number, number, number];
}

/** The town's kit in the making: the painted surfaces that its forms wear, and the ways to add one. */
interface Surfaces {
	plaster: () => Material;
	rubble: () => Material;
	ashlar: () => Material;
	tile: () => Material;
	/** Plans a form of the town's kit over `count` copies, whose rows the caller then writes. */
	readonly stand: (mesh: BuildArrays, count: number, options: FormOptions) => Form;
	/** Plans a form of one copy, at its place. */
	readonly once: (mesh: BuildArrays, options: OnceOptions) => Form;
	/**
	 * Dresses a form in one of the town's scanned surfaces once the scans land. Its vertex colors go
	 * on setting its tone.
	 */
	readonly later: (dressed: Form, name: ScanName, look?: TownSurface) => void;
}

/** The rubble of the town's field walls, steps and terraces, whose own colors set its tone. */
const WALL_STONE: TownSurface = { color: '#f0f0f0', hue: 0.6, drift: 0.4, climb: 0.12 };

/**
 * The error at which a house switches to its plain far mesh, which has no shutters or trim: past about
 * 460 meters on a 1080p screen, and half that in the shadow maps. Closer, the plain walls show.
 */
const FAR_HOUSE_ERROR = 0.35;

/** The three places along the harbour's head that stand a waterfront house, by x. */
const WATERFRONT_AT = [-205, -100, -25] as const;

/**
 * The three front-row lots along the harbour's head that carry the waterfront houses: the lot
 * nearest each place, between four and eighteen meters inland of the quay street. The other houses
 * of those rows keep their kit meshes.
 */
export function waterfrontLots(): Lot[] {
	const chosen: Lot[] = [];
	for (const x of WATERFRONT_AT) {
		let best: Lot | undefined;
		let nearest = Number.POSITIVE_INFINITY;
		for (const lot of LOTS) {
			if (chosen.includes(lot)) continue;
			const inlandOf = lot.z - (quayWallZ(lot.x) - 8);
			if (inlandOf < -18 || inlandOf > -4) continue;
			const distance = Math.abs(lot.x - x);
			if (distance < nearest) [best, nearest] = [lot, distance];
		}
		if (best) chosen.push(best);
	}
	return chosen;
}

/** The lots that the waterfront houses stand on. */
const WATERFRONT_LOTS = waterfrontLots();
/** The lots whose houses come from the common forms, which is every one behind the harbour's front. */
export const HOUSE_LOTS: readonly Lot[] = LOTS.filter((lot) => !WATERFRONT_LOTS.includes(lot));

/** Stands one kind's walls and roofs over the lots given, and returns their two batches. */
function standKitHouses(
	surfaces: Surfaces,
	kind: (typeof HOUSE_KINDS)[number],
	lots: readonly Lot[],
): Form[] {
	if (lots.length === 0) return [];
	const w = surfaces.stand(() => finish(kind.walls), lots.length, {
		far: { mesh: () => finish(kind.farWalls), error: FAR_HOUSE_ERROR },
		material: kind.stone ? surfaces.rubble : surfaces.plaster,
		castShadows: true,
		receiveShadows: true,
	});
	const r = surfaces.stand(() => finish(kind.roof), lots.length, {
		far: { mesh: () => finish(kind.farRoof), error: FAR_HOUSE_ERROR },
		material: surfaces.tile,
		castShadows: true,
		receiveShadows: true,
	});
	lots.forEach((lot, i) => {
		const tone = lot.tone * 420;
		const walls = kind.stone ? STONES : WALLS;
		row(w, i, lot.x, lot.y, lot.z, lot.yaw, walls[Math.floor(tone) % walls.length]);
		row(r, i, lot.x, lot.y, lot.z, lot.yaw, ROOFS[Math.floor(tone * 3) % ROOFS.length]);
	});
	return [w, r];
}

/** The code-built houses: each kind's batches, and the three harbour-front lots' batches apart. */
interface KitHouses {
	readonly byKind: readonly (readonly Form[])[];
	readonly waterfront: readonly Form[];
}

function createHouses(surfaces: Surfaces): KitHouses {
	const byKind: Form[][] = [];
	const waterfront: Form[] = [];
	HOUSE_KINDS.forEach((kind, k) => {
		const lots = LOTS.filter((lot) => lot.kind === k);
		if (lots.length === 0) {
			byKind.push([]);
			return;
		}
		byKind.push(
			standKitHouses(
				surfaces,
				kind,
				lots.filter((lot) => !WATERFRONT_LOTS.includes(lot)),
			),
		);
		waterfront.push(
			...standKitHouses(
				surfaces,
				kind,
				lots.filter((lot) => WATERFRONT_LOTS.includes(lot)),
			),
		);
	});
	GARDEN_KINDS.forEach((kind, k) => {
		const lots = LOTS.filter((lot) => lot.garden === k);
		if (lots.length === 0) return;
		const stand = (mesh: Build): Form => {
			const form = surfaces.stand(() => finish(mesh), lots.length, {
				material: surfaces.rubble,
				castShadows: true,
				receiveShadows: true,
			});
			lots.forEach((lot, i) => {
				row(form, i, lot.x, lot.y, lot.z, lot.yaw);
			});
			return form;
		};
		stand(kind.mesh);
		surfaces.later(stand(kind.walls), 'rubble', WALL_STONE);
	});
	return { byKind, waterfront };
}

/** The square: stone laid in fans around a stepped fountain, plane trees' beds, cafes and flowers. */
/**
 * The ground's variation under a square prop's footprint at a place, in meters. A place whose
 * footprint spans more than a few centimeters of ground stands on a bank rather than a floor.
 */
function groundSpread(px: number, pz: number, reach: number): number {
	let [low, high] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
	for (const u of [-reach, 0, reach])
		for (const v of [-reach, 0, reach]) {
			const ground = groundHeight(px + u, pz + v);
			low = Math.min(low, ground);
			high = Math.max(high, ground);
		}
	return high - low;
}

/**
 * A cafe place moved inward until the ground under its own footprint is level, so its table or pot
 * stands flat on the piazza rather than across the bank at a building's front.
 */
function settleOnPiazza(px: number, pz: number, reach: number): [number, number] {
	let [atX, atZ] = [px, pz];
	for (let step = 0; step < 12 && groundSpread(atX, atZ, reach) > 0.05; step++) {
		const [dx, dz] = [SQUARE.x - atX, SQUARE.z - atZ];
		const d = hypot(dx, dz) || 1;
		atX += (dx / d) * 0.5;
		atZ += (dz / d) * 0.5;
	}
	return [Math.round(atX * 100) / 100, Math.round(atZ * 100) / 100];
}

/** The table and pot footprints' reach, and the half sizes of a level place on the piazza, in meters. */
const TABLE_REACH = 1.17;
const POT_REACH = 0.95;

/**
 * The places of the square's cafe tables, its pots and its awnings, as the square draws them. Each
 * is given in the world's x and z, and the awnings carry their turn.
 */
export function squarePropPlaces(): {
	covered: [number, number][];
	open: [number, number][];
	/** The open tables before the church, which are laid with a cloth. */
	clothed: [number, number][];
	pots: [number, number][];
	awnings: { x: number; z: number; yaw: number }[];
} {
	const { x, z, hx, hz } = SQUARE;
	// The cafe tables stand along the square's fringes, under canvas in some places and open in others.
	const covered: [number, number][] = [];
	const open: [number, number][] = [];
	for (const side of [-1, 1])
		for (let i = 0; i < 5; i++) {
			const px = x + side * (hx - 1 + (i % 2) * 2.6);
			const pz = z - hz + 5 + i * 5.6;
			// A covered table keeps its chairs on the paving, under the awning that shelters it.
			if (i % 3 === 0) covered.push([px, pz]);
			else open.push([px, pz]);
		}
	for (let i = 0; i < 10; i++) {
		const px = x - hx + 3 + i * 4.6;
		if (Math.abs(px - x) < 5) continue;
		open.push([px, z + hz - 2 - (i % 2) * 2.4]);
		if (i % 4 === 1) covered.push([px, z + hz + 1.8]);
	}
	// A row of laid tables stands before the church's steps and leaves the way to its door free. A second
	// row on each side makes the cafes' fronts full.
	const clothed: [number, number][] = [];
	for (const side of [-1, 1]) {
		clothed.push(
			[x + side * 4.6, z - hz + 2.6],
			[x + side * 7.9, z - hz + 1],
			[x + side * 11.2, z - hz + 2.6],
		);
		for (const [out, along] of [
			[18, -1.2],
			[18.4, 2.2],
			[18, 5.6],
		] as const)
			(along > 2 && along < 3 ? covered : open).push([x + side * out, z + along]);
	}
	// Flowering pots gather by the fountain, the trees and the church's steps.
	const pots: [number, number][] = [];
	for (let k = 0; k < 8; k++) {
		const a = (k / 8) * Math.PI * 2 + 0.3;
		pots.push([x + Math.cos(a) * 7.4, z + Math.sin(a) * 7.4]);
	}
	for (const px of [-12, -8, 8, 12]) pots.push([x + px, z - hz - 3.5]);
	for (const [ox, oz] of [
		[-16.5, -3],
		[10, -8.5],
		[-11, 14],
		[17, 9],
	] as const)
		pots.push([x + ox, z + oz]);
	// Every table and pot comes to rest on the piazza's own level floor, and clear of the fountain's water.
	const settled = (places: [number, number][], reach: number): [number, number][] =>
		places.map(([px, pz]) => settleOnPiazza(px, pz, reach)).filter(([px, pz]) => !inWater(px, pz));
	const awnings = [
		{ x: x - hx - 2, z: z + 4, yaw: Math.PI / 2 },
		{ x: x + hx + 2, z: z + 4, yaw: -Math.PI / 2 },
		{ x: x - hx - 2, z: z - 10, yaw: Math.PI / 2 },
		{ x: x + hx + 2, z: z - 10, yaw: -Math.PI / 2 },
	];
	return {
		covered: settled(covered, TABLE_REACH),
		open: settled(open, TABLE_REACH),
		clothed: settled(clothed, TABLE_REACH),
		pots: settled(pots, POT_REACH),
		awnings,
	};
}

/** The height of the square's paved floor at a place, which follows the ground that it meets. */
export function squarePavingHeight(x: number, z: number): number {
	return groundHeight(x, z) + DRAPE;
}

/** How much farther the paving runs toward the church, up to the foot of its steps, in meters. */
const TO_STEPS = 1.2;

/** The height of the square's level piazza and the half sizes of the ground that it covers. */
export function squareFloor(): { x: number; z: number; halfX: number; halfZ: number; top: number } {
	const { x, z, hx, hz } = SQUARE;
	return {
		x,
		z: z - TO_STEPS / 2,
		halfX: hx + 3,
		halfZ: hz + 6 + TO_STEPS / 2,
		top: squarePavingHeight(x, z),
	};
}

/** The width of the square's outer rows of stones, whose ends are uneven, and the step along them. */
const RAGGED_EDGE = 0.6;
const RAGGED_STEP = 0.1;

/** How far the soil lies over the stones' outer ends, and how far from its middle the church's steps reach, in meters. */
const SOIL_OVER = 0.03;
const STEPS_REACH = 16;

/** True where a street or the church's steps meet the square's paving, so its edge stays level. */
const meetsStone = (px: number, pz: number): boolean =>
	roadEdge(px, pz) < 0.8 || (pz < SQUARE.z && Math.abs(px - SQUARE.x) < STEPS_REACH);

/**
 * How far the square's outer row of stones reaches at a place on its side, in meters. The row ends
 * unevenly, where tongues of soil lie over it.
 */
function outerStones(px: number, pz: number): number {
	if (meetsStone(px, pz)) return RAGGED_EDGE;
	const broad = Math.min(1, Math.max(0, 0.5 + 1.6 * noise.fbm2(px * 0.9, pz * 0.9, 2)));
	const fine = Math.max(0, noise.fbm2(px * 3.4 + 40, pz * 3.4, 2));
	return RAGGED_EDGE - 0.18 * broad * broad - 0.3 * fine - 0.07 * placeShare(px, pz, 311);
}

/** The height of the square's stones at a place. The outer rows sink from the paving into the soil. */
export function squareStoneHeight(px: number, pz: number): number {
	const { x, z, halfX, halfZ } = squareFloor();
	const paving = squarePavingHeight(px, pz);
	const inside = Math.min(halfX - Math.abs(px - x), halfZ - Math.abs(pz - z));
	if (inside >= RAGGED_EDGE || meetsStone(px, pz)) return paving;
	const out = Math.min(1, (RAGGED_EDGE - inside) / outerStones(px, pz));
	return paving + (drawnGround(px, pz) - SOIL_OVER - paving) * out;
}

/** The sides of the square's turned stone, enough that its rims read round at two meters. */
const TURNED_SIDES = 72;
/** The sides of the fountain's bowl, enough around each stream to carry its stain. */
const BOWL_SIDES = STREAMS * 12;
/** The beds of the square's shade trees: each one's offset from the square's middle, and their radius. */
export const SQUARE_BEDS = [
	[-13, -5],
	[13, -6],
	[-14, 11],
	[14, 11],
] as const;
export const BED_RADIUS = 2.6;
/** The fountain's round steps, each one's radius and its height over the paving, and the basin wall's radius. */
const FOUNTAIN_STEPS = [
	[6.4, 0.22],
	[5.4, 0.44],
] as const;
const FOUNTAIN_WALL = 4.2;

/**
 * The height of what a leaf lies on in the square: the paving, the fountain's steps, or a tree bed's
 * curb and heaped soil. The fountain's basin has none.
 */
export function squareSurface(x: number, z: number): number {
	const paving = squarePavingHeight(x, z);
	const out = hypot(x - SQUARE.x, z - SQUARE.z);
	if (out < FOUNTAIN_WALL) return Number.NaN;
	for (const [radius, height] of FOUNTAIN_STEPS.toReversed())
		if (out < radius) return paving + height;
	for (const [ox, oz] of SQUARE_BEDS) {
		const from = hypot(x - SQUARE.x - ox, z - SQUARE.z - oz);
		if (from < BED_RADIUS - 0.34) return paving + 0.56 - 0.13 * (from / BED_RADIUS);
		if (from < BED_RADIUS) return paving + 0.52;
	}
	return paving;
}

function createSquare(
	ctx: SketchContext,
	surfaces: Surfaces,
): {
	church: Form[];
	churchY: number;
	furniture: Form[];
	fountain: ReturnType<typeof createFountain>;
} {
	const { materials } = ctx;
	const { x, z } = SQUARE;
	const y = groundHeight(x, z);
	const top = y + DRAPE;
	// The fans of small stones cover the square's whole floor, out to the streets on its sides. They lie in
	// a map, whose finer levels fade with distance, so they never shimmer into rings.
	// The paved floor runs past the cafe tables at the square's fringes, and follows the ground that
	// it meets, so its flags never hang over a bank and every table stands on its surface.
	const { x: midX, z: midZ, halfX, halfZ } = squareFloor();
	const [wide, deep] = [halfX - RAGGED_EDGE, halfZ - RAGGED_EDGE];
	const FLOOR_CELL = 2;
	const cols = Math.ceil((wide * 2) / FLOOR_CELL);
	const rows = Math.ceil((deep * 2) / FLOOR_CELL);
	const floor = { positions: [] as number[], uvs: [] as number[], indices: [] as number[] };
	for (let j = 0; j <= rows; j++)
		for (let i = 0; i <= cols; i++) {
			const px = midX - wide + (i / cols) * wide * 2;
			const pz = midZ - deep + (j / rows) * deep * 2;
			floor.positions.push(px, squarePavingHeight(px, pz), pz);
			floor.uvs.push((px - x) / FAN_PERIOD, (pz - z) / FAN_PERIOD);
		}
	for (let j = 0; j < rows; j++)
		for (let i = 0; i < cols; i++) {
			const at = j * (cols + 1) + i;
			floor.indices.push(at, at + cols + 1, at + 1, at + 1, at + cols + 1, at + cols + 2);
		}
	// The outer rows of stones sink into the soil beside them, and end unevenly.
	const border = (from: number, step: number, count: number, nx: number, nz: number) => {
		const cells = Math.round(FLOOR_CELL / RAGGED_STEP);
		const corner = (k: number, axis: number) =>
			floor.positions[(from + k * step) * 3 + axis] as number;
		let before = -1;
		for (let k = 0; k <= count * cells; k++) {
			const cell = Math.min(count - 1, Math.floor(k / cells));
			const t = k / cells - cell;
			const [ax, ay, az] = [0, 1, 2].map(
				(axis) => corner(cell, axis) + (corner(cell + 1, axis) - corner(cell, axis)) * t,
			) as [number, number, number];
			const reach = outerStones(ax, az);
			// The sides meet at the corners, so each one's ends run out to both sides there.
			const end = (k === 0 ? -1 : k === count * cells ? 1 : 0) * reach * 0.9;
			const [bx, bz] = [ax + nx * reach + Math.abs(nz) * end, az + nz * reach + Math.abs(nx) * end];
			const at = floor.positions.length / 3;
			const low = meetsStone(ax, az) ? squarePavingHeight(bx, bz) : drawnGround(bx, bz) - SOIL_OVER;
			floor.positions.push(ax, ay, az, bx, low, bz);
			for (const [px, pz] of [
				[ax, az],
				[bx, bz],
			] as const)
				floor.uvs.push((px - x) / FAN_PERIOD, (pz - z) / FAN_PERIOD);
			if (before >= 0) {
				const [p, q, r, u] =
					nx - nz > 0 ? [before, before + 1, at, at + 1] : [at, at + 1, before, before + 1];
				floor.indices.push(p, r, q, q, r, u);
			}
			before = at;
		}
	};
	border(0, 1, cols, 0, -1);
	border(rows * (cols + 1), 1, cols, 0, 1);
	border(0, cols + 1, rows, -1, 0);
	border(cols, cols + 1, rows, 1, 0);
	surfaces.later(
		surfaces.once(
			() => ({
				...floor,
				// White, so the paving shares its shader's builds with the colored parts.
				colors: floor.positions.map(() => 1),
				computeNormals: true,
			}),
			{
				// The fan is the paving motif, so its map stays on the plaza's grid without hex tiling.
				material: () => materials.standard({ map: fanMap(ctx), roughness: 0.82, metalness: 0 }),
				castShadows: false,
				receiveShadows: true,
			},
		),
		'cobble',
		{
			color: '#ae9f88',
			unwrapped: FAN_PERIOD,
			drift: 0.9,
			hue: 1,
			relief: 1.4,
		},
	);
	// The fountain: two round steps, a basin with a rounded lip, and a column that bears a smaller bowl.
	const stone: Color = [0.62, 0.54, 0.42];
	const masonry = build();
	const { basin, bowl, basinAbove } = FOUNTAIN_WATER;
	const steps = FOUNTAIN_STEPS;
	const wall = FOUNTAIN_WALL;
	for (const [k, [radius, height]] of steps.entries()) {
		const foot = k === 0 ? -0.1 : (steps[k - 1] as readonly [number, number])[1];
		const inner = steps[k + 1]?.[0] ?? wall;
		turned(
			masonry,
			x,
			z,
			[
				[radius - 0.05, top + foot],
				[radius - 0.05, top + height - 0.08],
				[radius, top + height - 0.06],
				[radius + 0.01, top + height - 0.025],
				[radius - 0.025, top + height],
				[inner - 0.1, top + height],
			],
			TURNED_SIDES,
			stone,
		);
	}
	turned(
		masonry,
		x,
		z,
		[
			[wall + 0.08, top + 0.44],
			[wall + 0.08, top + 0.52],
			[wall, top + 0.56],
			[wall, top + 0.9],
			[wall + 0.12, top + 0.97],
			[wall + 0.14, top + 1.03],
			[wall + 0.08, top + 1.08],
			[basin + 0.06, top + 1.08],
			[basin, top + 1.04],
			[basin, top + 1.02],
		],
		TURNED_SIDES,
		stone,
	);
	// The splashes keep the wall damp over the water, and algae darken it green at the waterline.
	for (const [from, to, tone] of [
		[1.02, 0.98, [0.42, 0.37, 0.28]],
		[0.98, 0.94, [0.27, 0.26, 0.17]],
		[0.94, 0.9, [0.15, 0.17, 0.09]],
		[0.9, basinAbove - 0.05, [0.07, 0.1, 0.045]],
	] as const)
		turned(
			masonry,
			x,
			z,
			[
				[basin, top + from],
				[basin, top + to],
			],
			TURNED_SIDES,
			[...tone],
		);
	turned(
		masonry,
		x,
		z,
		[
			[0.62, top + 0.5],
			[0.62, top + 1.1],
			[0.5, top + 1.18],
			[0.34, top + 1.3],
			[0.28, top + 1.7],
			[0.32, top + 2.2],
			[0.44, top + 2.34],
			[0.44, top + 2.42],
			[0.9, top + 2.56],
			[bowl + 0.1, top + 2.78],
			[bowl + 0.16, top + 2.94],
			[bowl + 0.1, top + 3],
			[bowl, top + 2.98],
			[bowl * 0.8, top + 2.7],
			[0.2, top + 2.66],
			[0.2, top + 3.1],
			[0.12, top + 3.6],
			[0.24, top + 3.78],
			[0.26, top + 3.92],
			[0.14, top + 4.08],
			[0, top + 4.16],
		],
		BOWL_SIDES,
		stone,
	);
	stainStreams(
		masonry,
		(radius, height) => radius > 0.85 && radius < 1.6 && height > top + 2.5 && height < top + 2.95,
	);
	// The beds of the shade trees, each a low curb around soil.
	const beds = build();
	for (const [ox, oz] of SQUARE_BEDS) {
		turned(
			masonry,
			x + ox,
			z + oz,
			[
				[BED_RADIUS, top - 0.1],
				[BED_RADIUS, top + 0.38],
				[BED_RADIUS + 0.05, top + 0.42],
				[BED_RADIUS + 0.05, top + 0.48],
				[BED_RADIUS + 0.01, top + 0.52],
				[BED_RADIUS - 0.3, top + 0.52],
				[BED_RADIUS - 0.34, top + 0.48],
				[BED_RADIUS - 0.34, top + 0.3],
			],
			TURNED_SIDES,
			stone,
		);
		// The soil heaps up a little toward the trunk.
		turned(
			beds,
			x + ox,
			z + oz,
			[
				[BED_RADIUS - 0.3, top + 0.42],
				[BED_RADIUS * 0.55, top + 0.5],
				[0, top + 0.56],
			],
			TURNED_SIDES,
			[0.17, 0.14, 0.08],
		);
	}
	for (const [mesh, name, look] of [
		[masonry, 'limestone', { unwrapped: 1, hue: 0.5, drift: 0.6 }],
		[beds, 'soil', { unwrapped: 1, hue: 0.12, drift: 0.6 }],
	] as const)
		surfaces.later(
			surfaces.once(() => finish(mesh), {
				material: () => materials.standard({ vertexColors: true, roughness: 0.85 }),
				receiveShadows: true,
				castShadows: true,
			}),
			name,
			look,
		);
	const fountain = createFountain(ctx, top, TURNED_SIDES);
	const hall = church();
	const place = [CHURCH_AT.x, y - 0.1, CHURCH_AT.z] as [number, number, number];
	const hallStone = surfaces.once(() => finish(hall.stone), {
		material: surfaces.ashlar,
		position: place,
		castShadows: true,
		receiveShadows: true,
	});
	const hallRoof = surfaces.once(() => finish(hall.roof), {
		material: surfaces.tile,
		position: place,
		castShadows: true,
		receiveShadows: true,
	});
	// The cafe tables stand along the square's fringes, under canvas in some places and open in others.
	const places = squarePropPlaces();
	const put = (arrays: Build, spots: readonly (readonly [number, number])[]): Form => {
		const batch = surfaces.stand(() => finish(arrays), spots.length, {
			material: () =>
				materials.standard({ vertexColors: true, roughness: 0.85, doubleSided: true }),
			castShadows: true,
			receiveShadows: true,
		});
		spots.forEach(([px, pz], k) => {
			// Each table or pot stands on the paved floor at its own place.
			row(batch, k, px, squarePavingHeight(px, pz), pz, k * 0.37);
		});
		return batch;
	};
	const furniture = [
		put(cafeTable(), places.covered),
		put(bareTable(), [...places.open, ...places.clothed]),
		put(planter(), places.pots),
	];
	// Canvas awnings hang from the fronts of the houses at the square's southern corners.
	const shades = surfaces.stand(() => finish(awning()), 4, {
		material: () => materials.standard({ vertexColors: true, roughness: 0.9, doubleSided: true }),
		castShadows: true,
		receiveShadows: true,
	});
	places.awnings.forEach((awning, k) => {
		row(shades, k, awning.x, top, awning.z, awning.yaw);
	});
	return { church: [hallStone, hallRoof], churchY: place[1], furniture, fountain };
}

/** A rock that darkens where the sea wets it, so the pale stone under the water reads as one with the deep. */
function wetRock({ materials }: SketchContext) {
	return materials.shader({
		wgsl: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The sea's level is 0, in the island's plan.
    let wet = 1.0 - smoothstep(-0.6, 0.25, input.worldPosition.y);
    s.baseColor *= mix(1.0, 0.16, wet);
    // No stone stands under the surface, where its underside would show through thin water as a bright ring.
    s.alpha = step(-0.3, input.worldPosition.y);
    return s;
}
`,
		vertexColors: true,
		roughness: 1,
		alphaMode: 'mask',
		alphaCutoff: 0.5,
	});
}

/**
 * Stone that draws the painted stone, cracks and grain of the model file's own stone material,
 * and darkens where the sea wets it. Its vertex colors carry the tone that the file's material
 * multiplies into the map.
 */
const WET_STONE = /* wgsl */ `
#import examples::map_frame::{map_frame, map_normal}
#import null3d::noise::{fbm3, value2}
var colorMap: texture_2d<f32>;
var normalMap: texture_2d<f32>;
var ormMap: texture_2d<f32>;
var scanColor: texture_2d_array<f32>;
var scanNormal: texture_2d_array<f32>;
var scanRough: texture_2d_array<f32>;

struct Uniforms {
    // The lowest height at which the stone draws, in meters.
    lowest: f32,
    // The height of the bed for a row's alpha of 0, and how much more it is at 1, in meters.
    bed: vec2f,
    // The layer of the scanned rock, and its mean light.
    rock: vec2f,
}

/// The bright net that the waves throw on what lies under them, from 0 to 1.
fn light_net(p: vec2f, time: f32) -> f32 {
    let bend = vec2f(value2(p * 0.9 + time * 0.2), value2(p * 0.9 + 17.0 - time * 0.17));
    let q = p * 1.5 + bend * 1.6;
    let a = 1.0 - abs(2.0 * value2(q + vec2f(time * 0.25, 0.0)) - 1.0);
    let b = 1.0 - abs(2.0 * value2(q * 1.3 + vec2f(9.0, -time * 0.22)) - 1.0);
    return pow(a * b, 4.0);
}

/// How many repeats of the scanned rock a meter of a near stone holds.
const ROCK_REPEATS: f32 = 0.62;

/// What broken rock adds to a stone near the eye: how it leans in xyz, and its light and dark in w.
fn broken(p: vec3f, dp1: vec3f, dp2: vec3f, n: vec3f) -> vec4f {
    let layer = i32(material.rock.x + 0.5);
    var weight = pow(abs(n), vec3f(4.0));
    weight /= weight.x + weight.y + weight.z;
    var sum = vec4f(0.0);
    for (var k = 0; k < 3; k++) {
        if (weight[k] < 0.03) {
            continue;
        }
        // Each side takes the scan along the other two axes.
        let u = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), k == 0);
        let v = select(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), k == 1);
        let at = vec2f(dot(p, u), -dot(p, v)) * ROCK_REPEATS + 0.31 * f32(k);
        let dx = vec2f(dot(dp1, u), -dot(dp1, v)) * ROCK_REPEATS;
        let dy = vec2f(dot(dp2, u), -dot(dp2, v)) * ROCK_REPEATS;
        let color = textureSampleGrad(scanColor, scanColorSampler, at, layer, dx, dy).rgb;
        let lie = textureSampleGrad(scanNormal, scanNormalSampler, at, layer, dx, dy).ga * 2.0 - 1.0;
        let shade = textureSampleGrad(scanRough, scanRoughSampler, at, layer, dx, dy).a;
        sum += weight[k] * vec4f(u * lie.x + v * lie.y, shade * dot(color, vec3f(0.3, 0.59, 0.11)) / material.rock.y);
    }
    return sum;
}

/// How rough the film of water on a stone is, and the weed that grows on it.
const FILM_ROUGH: f32 = 0.35;
const WEED_ROUGH: f32 = 0.72;
/// The grains of the weed's cushions in a meter, for the larger of their two sizes.
const WEED_GRAINS: f32 = 31.0;

/// How much of a grain shows: all of it over several pixels, and none before it is as small as two.
fn grain_shown(grains: f32, pixel: f32) -> f32 {
    return 1.0 - smoothstep(0.2, 0.5, pixel * grains);
}

/// A normal bent by a height in meters, from how the height changes over the screen.
fn embossed(n: vec3f, place: vec3f, height: f32) -> vec3f {
    let right = dpdx(place);
    let up = dpdy(place);
    let r1 = cross(up, n);
    let r2 = cross(n, right);
    let det = dot(right, r1);
    let rise = sign(det) * (dpdx(height) * r1 + dpdy(height) * r2);
    return normalize(max(abs(det), 1e-12) * n - rise);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let texel = textureSample(colorMap, colorMapSampler, input.uv);
    // The same maps, repeated finer, give the stone a grain that holds up from a step away.
    let grain = textureSample(colorMap, colorMapSampler, input.uv * 4.3).g / 0.18;
    let speckle = textureSample(colorMap, colorMapSampler, input.uv * 11.0).g / 0.18;
    s.baseColor *= texel.rgb * mix(1.0, clamp(grain, 0.4, 1.9), 0.65) * mix(1.0, clamp(speckle, 0.4, 1.9), 0.4);
    let broad = textureSample(normalMap, normalMapSampler, input.uv).xyz * 2.0 - 1.0;
    let fine = textureSample(normalMap, normalMapSampler, input.uv * 4.3).xyz * 2.0 - 1.0;
    let pits = textureSample(normalMap, normalMapSampler, input.uv * 11.0).xyz * 2.0 - 1.0;
    let bent = vec3f(broad.xy * 1.4 + fine.xy * 1.1 + pits.xy * 0.8, broad.z);
    let orm = textureSample(ormMap, ormMapSampler, input.uv).rgb;
    s.occlusion *= orm.r;
    s.occlusionDirect = 1.0;
    s.roughness *= orm.g;
    s.metalness *= orm.b;
    // The mesh carries no tangents, so the frame across the stone comes from how its position and
    // its texture coordinates change over the screen.
    let dp1 = dpdx(input.relativePosition);
    let dp2 = dpdy(input.relativePosition);
    let duv1 = dpdx(input.uv);
    let duv2 = dpdy(input.uv);
    let n = s.normal;
    var mapped = map_normal(n, bent, map_frame(n, input.frontFacing, dp1, dp2, duv1, duv2));
    // The sea's level is 0, in the island's plan. The swell keeps a ragged band dark and wet over it.
    let at = input.worldPosition;
    // A few steps away the finest relief is too small to see, so only near stone pays for it.
    let near = 1.0 - smoothstep(6.0, 16.0, length(input.relativePosition));
    if (near > 0.0) {
        let rock = broken(at, dp1, dp2, n);
        mapped = normalize(mapped + rock.xyz * 1.1 * near);
        s.baseColor *= mix(1.0, clamp(rock.w, 0.3, 1.7), 0.8 * near);
    }
    let ragged = at.y + 0.12 * sin(at.x * 3.1 + sin(at.z * 2.3) * 1.7) * sin(at.z * 2.7 + at.x);
    let wet = 1.0 - smoothstep(0.0, 0.2, ragged);
    // Under the surface the water itself darkens the stone, so only the wet band above it turns dark.
    let band = wet * smoothstep(-0.35, 0.0, at.y);
    s.baseColor *= mix(mix(1.0, 0.8, wet), 0.42, band);
    // Dry stone has no sheen: only the wet band shines.
    let pixel = max(length(dp1), length(dp2));
    let film = FILM_ROUGH + 0.25 * smoothstep(0.003, 0.012, pixel);
    s.roughness = mix(max(s.roughness, 0.92), film, wet * smoothstep(-0.1, 0.05, at.y));
    // Weed grows in tufts from the waterline down, thickest on what faces up, and thins in the deep.
    let tufts = smoothstep(-0.25, 0.5, sin(at.x * 5.3 + at.y * 4.1) * sin(at.z * 4.7 - at.y * 3.3)
        + 0.6 * sin(at.x * 13.1) * sin(at.z * 11.7 + at.y * 9.0) + 0.5 * mapped.y);
    // Its cushions stand up from the stone with a soft edge.
    let weed = (1.0 - smoothstep(-0.12, 0.12, ragged)) * smoothstep(-1.6, -0.2, at.y) * tufts;
    s.baseColor = mix(s.baseColor, vec3f(0.045, 0.065, 0.022) * (0.6 + texel.g), 0.85 * weed);
    let coarse = grain_shown(WEED_GRAINS, pixel);
    let fringe = grain_shown(WEED_GRAINS * 2.0, pixel);
    var cushions = 0.0;
    if (coarse > 0.0) {
        cushions = 0.67 * coarse * fbm3(at * WEED_GRAINS, 1u) + 0.33 * fringe * fbm3(at * WEED_GRAINS * 2.0, 1u);
    }
    let relief = weed * (0.03 + 0.012 * near * cushions);
    // What no longer shows as a bump spreads the light instead.
    let lost = 1.0 - 0.67 * coarse - 0.33 * fringe;
    s.roughness = max(s.roughness, mix(0.0, WEED_ROUGH + 0.16 * lost, weed));
    mapped = embossed(mapped, input.relativePosition, relief);
    s.normal = mapped;
    s.diffuseNormal = mapped;
    s.ambientNormal = mapped;
    // Sand lies against the stone's foot, and ends in a ragged line a hand's breadth above the bed.
    let above = at.y - (material.bed.x + material.bed.y * input.vertexColor.a);
    let drift = 0.09 * value2(at.xz * 2.6) + 0.05 * value2(at.xz * 9.0) + 0.04 * mapped.y;
    let foot = 1.0 - smoothstep(drift, drift + 0.07, above);
    // It settles thinly in patches on what faces up below the waves' reach too.
    let settled = smoothstep(0.62, 0.9, mapped.y + 0.35 * (value2(at.xz * 3.7) - 0.5))
        * smoothstep(-0.7, -1.4, at.y) * 0.6 * step(-50.0, material.bed.x);
    let sand = max(foot, settled);
    s.baseColor = mix(s.baseColor, vec3f(0.6, 0.49, 0.34) * (0.55 + 0.45 * smoothstep(0.0, 0.1, above))
        * (0.75 + 0.5 * value2(at.xz * 38.0)), sand);
    // The net falls from above, so a stone's sides keep little of it, and the deep blurs it away.
    let sunk = smoothstep(-0.1, -0.6, at.y) * smoothstep(-9.0, -1.5, at.y);
    s.baseColor *= 1.0 + sunk * max(mapped.y, 0.0) * 2.4 * light_net(at.xz, frame.time);
    s.alpha = step(material.lowest, at.y);
    return s;
}
`;

/**
 * The options of the plain material that the tier draws a stone with: its own color and colors, and
 * no alpha mask. The masked shader cuts the harbor rubble at the waterline by a per-copy alpha, and
 * the plain material would cut whole stones by it instead.
 */
export function plainWetStoneOptions(part: Pick<Part, 'maps'>) {
	return {
		vertexColors: true as const,
		roughness: 1,
		...(part.maps.map !== undefined && { map: part.maps.map }),
	};
}

/**
 * A stone material of the model's own maps, with the sea's wet band and the weed under it. What lies
 * under the lowest height, in meters, does not draw.
 */
function wetStone(
	{ materials, textures }: SketchContext,
	part: Part,
	lowest: number,
	scans: TownScans,
) {
	// The tier's coast stones draw with the engine's plain lit material over their own maps and
	// colors, without the sea's wet band and weed shader.
	if (scans.plain) return materials.standard(plainWetStoneOptions(part));
	const white = () => textures.fromData({ width: 1, height: 1, data: new Uint8Array(4).fill(255) });
	return materials.shader({
		wgsl: WET_STONE,
		vertexColors: true,
		roughness: 1,
		alphaMode: 'mask',
		alphaCutoff: 0.5,
		// A coast stone's rows carry no bed, so the sand's height for them lies far under every stone.
		uniforms: {
			lowest,
			bed: lowest === RUBBLE_LOWEST ? BED_CODE : [-100, 0],
			rock: [
				SCANS.cliff.layer,
				SCANS.cliff.mean.reduce((sum, part, k) => sum + part * ([0.3, 0.59, 0.11][k] ?? 0), 0),
			],
		},
		textures: {
			colorMap: part.maps.map ?? white(),
			normalMap:
				part.maps.normalMap ??
				textures.fromData({
					width: 1,
					height: 1,
					colorSpace: 'linear',
					data: new Uint8Array([128, 128, 255, 255]),
				}),
			// The file packs the occlusion with the metalness and the roughness, in one texture.
			ormMap: part.maps.metalnessRoughnessMap ?? white(),
			scanColor: scans.color,
			scanNormal: scans.normal,
			scanRough: scans.rough,
		},
	});
}

/** The bed's height that an alpha of 0 stands for in a stone's row, and the span up to 1, in meters. */
const BED_CODE = [-14, 16] as const;
/** The lowest height that the coast's stones draw at, and that of the stones on the harbor's bed, in meters. */
const COAST_LOWEST = -0.3;
const RUBBLE_LOWEST = -30;

/** How deep a wall's foot goes into the sea's bed, in meters. */
const FOOT_DEEP = 0.8;

/** The height of a sea wall's foot between two places: under the lowest bed that lies along it. */
function wallFootOver([ax, az]: Place, [bx, bz]: Place): number {
	const steps = Math.max(1, Math.ceil(hypot(bx - ax, bz - az) / 3));
	let low = Number.POSITIVE_INFINITY;
	for (let k = 0; k <= steps; k++) {
		const t = k / steps;
		low = Math.min(low, groundHeight(ax + (bx - ax) * t, az + (bz - az) * t));
	}
	return Math.min(low, SEA_LEVEL) - FOOT_DEEP;
}

/** The distance between the stones that lie at a sea wall's foot, in meters, and their sizes. */
const RUBBLE_STEP = 0.65;
const RUBBLE_SIZES = [0.22, 1.05] as const;
/** The share of the places along a wall whose stone is missing, so the sand shows between the rest. */
const RUBBLE_GAPS = 0.32;
/** One stone at a sea wall's foot: the place of its middle, and its scales along its axes. */
interface RubbleStone {
	readonly at: readonly [number, number, number];
	readonly scales: readonly [number, number, number];
	/** Its turn about +y, which lays its long side roughly along the wall. */
	readonly turn: number;
}

/** The field that says where stones are heaped up to the surface, and the value that a heap starts at. */
const HEAP_GRAIN = 0.11;
const HEAP_FROM = 0.02;
/** The distance between a heap's columns of stones, in steps, and the rise from a stone to the next, in meters. */
const HEAP_EVERY = 2;
const HEAP_RISE = 0.85;
/** The room that a heap leaves to the middle of a moored boat's hull, in meters. */
const HEAP_ROOM = 3.4;

/** Whether a heap may stand at a place of a sea wall: in the heaps' own patches, clear of every boat. */
function heapsAt(x: number, z: number): boolean {
	if (noise.fbm2(x * HEAP_GRAIN + 71, z * HEAP_GRAIN, 2) < HEAP_FROM) return false;
	return mooringSpots().every(([bx, bz, yaw]) => {
		const [ux, uz] = [Math.sin(yaw), Math.cos(yaw)];
		const along = math.clamp((x - bx) * ux + (z - bz) * uz, -HULL_HALF[1], HULL_HALF[1]);
		return hypot(x - bx - ux * along, z - bz - uz * along) > HEAP_ROOM;
	});
}

/** Heaps loose stones on the bed along a sea wall's foot, which break the line where the two meet. */
function footRubble(
	stones: RubbleStone[],
	[ax, az]: Place,
	[bx, bz]: Place,
	[nx, nz]: readonly [number, number],
): void {
	const count = Math.max(1, Math.round(hypot(bx - ax, bz - az) / RUBBLE_STEP));
	const along = Math.atan2(az - bz, bx - ax);
	for (let k = 0; k < count; k++) {
		const t = (k + 0.5) / count;
		const [mx, mz] = [ax + (bx - ax) * t, az + (bz - az) * t];
		// The ground that stays dry has no fallen stones on it.
		if (groundHeight(mx + nx, mz + nz) > SEA_LEVEL - 0.8) continue;
		const share = (salt: number) => placeShare(mx, mz, salt);
		const size = RUBBLE_SIZES[0] + (RUBBLE_SIZES[1] - RUBBLE_SIZES[0]) * share(143) ** 2;
		// In places the heap climbs the wall, and its last stones stand half out of the water.
		if (k % HEAP_EVERY === 0 && heapsAt(mx, mz)) {
			const bed = groundHeight(mx + nx, mz + nz);
			const top = SEA_LEVEL - 0.3 + 0.45 * share(151);
			for (let y = bed + 0.3, layer = 0; y < top + HEAP_RISE; y += HEAP_RISE, layer++) {
				const pick = (salt: number) => placeShare(mx + layer * 7.3, mz, salt);
				const high = Math.min(y, top);
				const wide = 0.75 + 0.35 * pick(152);
				const off = 0.35 + 0.28 * (top - high) + 0.4 * pick(153);
				stones.push({
					at: [mx + nx * off, high, mz + nz * off],
					scales: [wide * (1 + 0.35 * pick(154)), wide * 0.8, wide * (0.75 + 0.2 * pick(155))],
					turn: along + (pick(158) - 0.5),
				});
			}
		}
		if (share(149) < RUBBLE_GAPS) continue;
		// Near the wall the stones lie on one another, and farther out one by one on the bed.
		const far = share(144) ** 1.6;
		const out = size * 0.25 + 1.7 * far;
		const lift = size * 0.12 + 1.1 * share(146) * (1 - far) ** 3;
		const [x, z] = [mx + nx * out, mz + nz * out];
		// Each stone lies flat and lengthwise along the wall, stretched its own way, and a low one lies half sunk.
		stones.push({
			at: [x, groundHeight(x, z) + lift, z],
			scales: [
				size * (1.05 + 0.5 * share(145)),
				size * (0.5 + 0.3 * share(147)),
				size * (0.65 + 0.25 * share(148)),
			],
			turn: along + Math.PI * Math.round(share(158)) + 0.9 * (share(159) - 0.5),
		});
	}
}

/** The harbour: a vertical stone quay, stone moles, pontoons, a paved breakwater and moored boats. */
/** The quay's wall along the harbour's head, west to east, with each point's way out over the water. */
function quayLine(): { x: number; y: number; z: number; nx: number; nz: number; wide: number }[] {
	const line: { x: number; y: number; z: number; nx: number; nz: number; wide: number }[] = [];
	for (let x = QUAY_FROM; x <= QUAY_TO; x += 3) {
		const z = quayWallZ(x);
		const slope = (quayWallZ(x + 1.5) - quayWallZ(x - 1.5)) / 3;
		const length = hypot(1, slope);
		line.push({ x, y: 2.1, z, nx: -slope / length, nz: 1 / length, wide: 8 });
	}
	return line;
}

/** How far a quay's edge stones stand over its paving, out over the water, and in, in meters. */
const COPING_RISE = 0.11;
const COPING_OUT = 0.07;
const COPING_IN = 0.5;
const COPING_DEEP = 0.24;

/** One stretch of a quay's edge stones, from `p` to `q`, over water that lies the way `[nx, nz]`. */
function coping(
	b: Build,
	p: readonly [number, number, number],
	q: readonly [number, number, number],
	[nx, nz]: readonly [number, number],
	color: Color,
): void {
	const at = ([x, y, z]: readonly [number, number, number], out: number, up: number) =>
		[x + nx * out, y + up, z + nz * out] as const;
	// The outline runs from the inner foot over the top to the outer foot, with a worn front corner.
	const outline = [
		[-COPING_IN, 0],
		[-COPING_IN, COPING_RISE],
		[COPING_OUT - 0.03, COPING_RISE],
		[COPING_OUT, COPING_RISE - 0.03],
		[COPING_OUT, COPING_RISE - COPING_DEEP],
		[-0.05, COPING_RISE - COPING_DEEP],
	] as const;
	// The ends come in either order, so the faces turn to look out.
	const turn = (q[0] - p[0]) * nz - (q[2] - p[2]) * nx > 0;
	const [from, to] = turn ? [p, q] : [q, p];
	for (let k = 0; k + 1 < outline.length; k++) {
		const [a, c] = [outline[k], outline[k + 1]] as [
			readonly [number, number],
			readonly [number, number],
		];
		quad(
			b,
			at(from, a[0], a[1]),
			at(from, c[0], c[1]),
			at(to, c[0], c[1]),
			at(to, a[0], a[1]),
			color,
		);
	}
}

/** Where the long street's middle line runs at a place along the harbour's head, by z. */
function quayStreetZ(x: number, road: Road): number {
	let [best, z] = [Number.POSITIVE_INFINITY, 0];
	for (const p of road.points) {
		const d = Math.abs(p.x - x);
		if (d < best && p.z > 200) [best, z] = [d, p.z];
	}
	return z;
}

/** The nearest point of a road's middle line to a place. */
function nearestRoadPoint(road: Road, x: number, z: number): RoadPoint {
	let best = road.points[0] as RoadPoint;
	let least = Number.POSITIVE_INFINITY;
	for (const p of road.points) {
		const d = hypot(p.x - x, p.z - z);
		if (d < least) [least, best] = [d, p];
	}
	return best;
}

let harbourPath: readonly { x: number; y: number; z: number }[] | undefined;

/** The paved way from the square's north edge down the bank to the harbour street. */
export const squareHarbourPath = (): readonly { x: number; y: number; z: number }[] =>
	(harbourPath ??= layHarbourPath());

/** Lays the paved way on the ground as the plan bakes it. */
function layHarbourPath(): { x: number; y: number; z: number }[] {
	const quay = ROADS.find((road) => road.half === STREET + 0.5) as Road;
	const x = -94.2;
	const from = SQUARE.z + SQUARE.hz;
	const to = nearestRoadPoint(quay, x, from + 30);
	const end = to.z - quay.half;
	const steps = Math.max(2, Math.ceil((end - from) / 2));
	const path: { x: number; y: number; z: number }[] = [];
	for (let k = 0; k <= steps; k++) {
		const t = k / steps;
		const z = from + (end - from) * t;
		// It leaves the flagstones and lies on the bank, then rises to the street's shoulder.
		const y = k === 0 ? squarePavingHeight(x, from) : groundHeight(x, z) + 0.12;
		path.push({ x, y, z });
	}
	(path[path.length - 1] as { y: number }).y = to.y + ROAD_LIFT;
	return path;
}

/** The stone flight from the harbour street's shoulder down to the quay apron, west of the harbour's head. */
export const HARBOUR_STAIR: readonly { x: number; y: number; z: number }[] = (() => {
	const quay = ROADS.find((road) => road.half === STREET + 0.5) as Road;
	const top = nearestRoadPoint(quay, -216, 306);
	const foot = { x: -203, y: 2.1, z: quayWallZ(-203) - 1.5 };
	return [{ x: -216, y: top.y + ROAD_LIFT, z: top.z + quay.half }, foot];
})();

/** The half beam and half length of the largest yacht's hull, in meters. */
export const HULL_HALF = [2.3, 7] as const;
/** The water that a hull keeps under it, in meters, and the steps of 2 m that a boat may stand off. */
export const HULL_WATER = 2;
const HULL_STEPS = 12;

/** The least water under a yacht's hull at a place and a heading, from its corners and its sides. */
export function hullDepth(x: number, z: number, yaw: number): number {
	const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
	let least = Number.POSITIVE_INFINITY;
	for (const u of [-1, 0, 1])
		for (const v of [-1, -0.5, 0, 0.5, 1]) {
			const [across, along] = [u * HULL_HALF[0], v * HULL_HALF[1]];
			least = Math.min(
				least,
				-groundHeight(x + across * c + along * s, z - across * s + along * c),
			);
		}
	return least;
}

/** Whether two hulls' footprints meet, as two boxes turned about their own middles, in meters. */
function hullsMeet(
	a: readonly [number, number, number],
	b: readonly [number, number, number],
	gap = 0.2,
): boolean {
	const corners = (m: readonly [number, number, number]): [number, number][] => {
		const [c, s] = [Math.cos(m[2]), Math.sin(m[2])];
		const out: [number, number][] = [];
		for (const across of [-HULL_HALF[0], HULL_HALF[0]])
			for (const along of [-HULL_HALF[1], HULL_HALF[1]])
				out.push([m[0] + across * c + along * s, m[1] - across * s + along * c]);
		return out;
	};
	const [pa, pb] = [corners(a), corners(b)];
	// Two boxes stand apart when a face axis of either finds a gap between them.
	for (const m of [a, b]) {
		const [c, s] = [Math.cos(m[2]), Math.sin(m[2])];
		for (const [ax, az] of [
			[c, -s],
			[s, c],
		] as const) {
			const [amin, amax] = [
				Math.min(...pa.map(([x, z]) => x * ax + z * az)),
				Math.max(...pa.map(([x, z]) => x * ax + z * az)),
			];
			const [bmin, bmax] = [
				Math.min(...pb.map(([x, z]) => x * ax + z * az)),
				Math.max(...pb.map(([x, z]) => x * ax + z * az)),
			];
			if (amax + gap <= bmin || bmax + gap <= amin) return false;
		}
	}
	return true;
}

let moored: readonly (readonly [number, number, number])[] | undefined;

/** Where the boats lie: stern-to along the quay and both sides of the moles, with a few out at anchor. */
export const mooringSpots = (): readonly (readonly [number, number, number])[] =>
	(moored ??= placeMoorings());

/** Places the boats, each stood off into water deep enough for its hull. */
function placeMoorings(): [number, number, number][] {
	const next = random(907);
	const moorings: [number, number, number][] = [];
	const clearOfMole = (x: number) => Math.abs(x + 92) > 12 && Math.abs(x - 10) > 22;
	quayLine().forEach((p, k) => {
		if (k % 4 === 2 && clearOfMole(p.x))
			moorings.push([
				p.x + p.nx * 7,
				p.z + p.nz * 7,
				Math.atan2(p.nx, p.nz) + (next() - 0.5) * 0.12,
			]);
	});
	for (const side of [-1, 1])
		for (let d = 0; d < 5; d++)
			moorings.push([
				-92 + side * 7.5,
				292 + d * 6.6,
				(side * Math.PI) / 2 + (next() - 0.5) * 0.12,
			]);
	for (let k = 0; k < 6; k++) {
		const [ax, az] = [52 + (8 - 52) * ((k + 0.5) / 6), 334 + (372 - 334) * ((k + 0.5) / 6)];
		moorings.push([ax - 6, az - 6.5, Math.atan2(-0.66, -0.75) + (next() - 0.5) * 0.14]);
	}
	for (const [x, z] of [
		[-150, 352],
		[-44, 345],
		[150, 490],
	] as const)
		moorings.push([x, z, next() * 6.3]);
	// A boat with land under its hull stands off toward deeper water.
	const adjusted = moorings.map(([x, z, yaw]) => {
		let [at, depth] = [[x, z] as const, hullDepth(x, z, yaw)];
		for (let step = 0; depth < HULL_WATER && step < HULL_STEPS; step++) {
			for (let k = 0; k < 8; k++) {
				const a = (k * Math.PI) / 4;
				const moved = [at[0] + Math.cos(a) * 2, at[1] + Math.sin(a) * 2] as const;
				const deeper = hullDepth(moved[0], moved[1], yaw);
				if (deeper > depth) [at, depth] = [moved, deeper];
			}
		}
		return [at[0], at[1], yaw] as [number, number, number];
	});
	// A boat that would meet a hull already placed stays out of the harbour, so no two cross.
	const placed: [number, number, number][] = [];
	for (const mooring of adjusted)
		if (!placed.some((other) => hullsMeet(mooring, other))) placed.push(mooring);
	return placed;
}

/** The height of the moles' paving, in meters. */
const PIER_TOP = 1.9;
/** Half the width of the breakwater's paved top, in meters. */
const CREST_HALF = 3;
/** The way that a floor's face looks. */
const UPWARD = [0, 1, 0] as const;
/** The breakwater's two ends, by x and z, from its root to its tip. */
const BREAKWATER = [
	[-250, 392],
	[-82, 424],
] as const;

/** A place on the middle line of the breakwater's paved top, from its root at 0 to its tip at 1. */
function breakwater(t: number): { x: number; y: number; z: number } {
	const [[startX, startZ], [tipX, tipZ]] = BREAKWATER;
	const bend = Math.sin(t * Math.PI) * 20;
	return { x: startX + (tipX - startX) * t, y: PIER_TOP, z: startZ + (tipZ - startZ) * t + bend };
}

/** The harbour's stone work: its paving and edge stones, its rubble walls, and the stones at their feet. */
export function harbourStone(): { paving: Build; walls: Build; rubble: RubbleStone[] } {
	const b = build();
	const wallStone = build();
	const rubble: RubbleStone[] = [];
	const paving: Color = [0.62, 0.57, 0.47];
	const edge: Color = [0.86, 0.82, 0.74];
	// The quay's stone wall runs along the harbour's head, where the bed drops away, and paving runs from
	// its top to the kerb of the long street.
	const quayRoad = ROADS.find((road) => road.half === STREET + 0.5) as Road;
	const line = quayLine();
	for (let k = 0; k + 1 < line.length; k++) {
		const [p, q] = [line[k], line[k + 1]] as [(typeof line)[0], (typeof line)[0]];
		const reach = (t: (typeof line)[0]) =>
			[t.x, t.y, quayStreetZ(t.x, quayRoad) + quayRoad.half + 0.2] as const;
		facing(b, [p.x, p.y, p.z], [q.x, q.y, q.z], reach(q), reach(p), UPWARD, paving);
		wallStone.mapped = true;
		const foot = wallFootOver([p.x + p.nx, p.z + p.nz], [q.x + q.nx, q.z + q.nz]);
		facing(
			wallStone,
			[p.x, foot, p.z],
			[q.x, foot, q.z],
			[q.x, q.y, q.z],
			[p.x, p.y, p.z],
			[p.nx, 0, p.nz],
			edge,
		);
		footRubble(rubble, [p.x, p.z], [q.x, q.z], [p.nx, p.nz]);
		wallStone.mapped = false;
		coping(b, [p.x, p.y, p.z], [q.x, q.y, q.z], [p.nx, p.nz], edge);
	}
	// The stone moles stand out from the shore: to the east, from the quay's head, and out to the breakwater.
	for (const {
		a: [ax, az],
		b: [bx, bz],
		half,
	} of MOLES) {
		const length = hypot(bx - ax, bz - az);
		const [nx, nz] = [(-(bz - az) / length) * half, ((bx - ax) / length) * half];
		for (const side of [1, -1])
			coping(
				b,
				[ax + nx * side, PIER_TOP, az + nz * side],
				[bx + nx * side, PIER_TOP, bz + nz * side],
				[(nx / half) * side, (nz / half) * side],
				edge,
			);
		coping(
			b,
			[bx + nx, PIER_TOP, bz + nz],
			[bx - nx, PIER_TOP, bz - nz],
			[(bx - ax) / length, (bz - az) / length],
			edge,
		);
		facing(
			b,
			[ax - nx, PIER_TOP, az - nz],
			[bx - nx, PIER_TOP, bz - nz],
			[bx + nx, PIER_TOP, bz + nz],
			[ax + nx, PIER_TOP, az + nz],
			UPWARD,
			paving,
		);
		wallStone.mapped = true;
		for (const side of [1, -1]) {
			const [ox, oz] = [nx * side, nz * side];
			const foot = wallFootOver([ax + ox * 1.3, az + oz * 1.3], [bx + ox * 1.3, bz + oz * 1.3]);
			facing(
				wallStone,
				[ax + ox, foot, az + oz],
				[bx + ox, foot, bz + oz],
				[bx + ox, PIER_TOP, bz + oz],
				[ax + ox, PIER_TOP, az + oz],
				[ox, 0, oz],
				edge,
			);
		}
		const foot = wallFootOver([bx - nx, bz - nz], [bx + nx, bz + nz]);
		facing(
			wallStone,
			[bx - nx, foot, bz - nz],
			[bx + nx, foot, bz + nz],
			[bx + nx, PIER_TOP, bz + nz],
			[bx - nx, PIER_TOP, bz - nz],
			[bx - ax, 0, bz - az],
			edge,
		);
		for (const side of [1, -1])
			footRubble(
				rubble,
				[ax + nx * side, az + nz * side],
				[bx + nx * side, bz + nz * side],
				[(nx / half) * side, (nz / half) * side],
			);
		footRubble(
			rubble,
			[bx + nx, bz + nz],
			[bx - nx, bz - nz],
			[(bx - ax) / length, (bz - az) / length],
		);
		wallStone.mapped = false;
	}
	// The stone flight down from the street to the apron at the quay's west end.
	const stair = HARBOUR_STAIR;
	const [top, foot] = [
		stair[0] as { x: number; y: number; z: number },
		stair[1] as { x: number; y: number; z: number },
	];
	const run = hypot(foot.x - top.x, foot.z - top.z) || 1;
	const [sx, sz] = [(foot.x - top.x) / run, (foot.z - top.z) / run];
	const [nx, nz] = [-sz, sx];
	const steps = Math.max(2, Math.ceil((top.y - foot.y) / 0.18));
	for (let k = 0; k < steps; k++) {
		const t = (k + 0.5) / steps;
		const [x, z] = [top.x + (foot.x - top.x) * t, top.z + (foot.z - top.z) * t];
		const y = top.y - (top.y - foot.y) * (k / steps);
		const half = run / steps / 2 + 0.03;
		quad(
			b,
			[x - sx * half - nx * 0.9, y, z - sz * half - nz * 0.9],
			[x - sx * half + nx * 0.9, y, z - sz * half + nz * 0.9],
			[x + sx * half + nx * 0.9, y, z + sz * half + nz * 0.9],
			[x + sx * half - nx * 0.9, y, z + sz * half - nz * 0.9],
			paving,
		);
		const below = top.y - (top.y - foot.y) * ((k + 1) / steps);
		quad(
			b,
			[x + sx * half - nx * 0.9, below - 0.3, z + sz * half - nz * 0.9],
			[x + sx * half + nx * 0.9, below - 0.3, z + sz * half + nz * 0.9],
			[x + sx * half + nx * 0.9, below, z + sz * half + nz * 0.9],
			[x + sx * half - nx * 0.9, below, z + sz * half - nz * 0.9],
			edge,
		);
	}
	strip(b, squareHarbourPath(), 0.8, paving, 0);
	// The breakwater's paved top, with a low wall along its sea side.
	const crest: { x: number; y: number; z: number }[] = [];
	for (let t = 0; t <= 1.0001; t += 0.04) crest.push(breakwater(t));
	strip(b, crest, CREST_HALF, paving, 0);
	// Rubble walls close both of its sides and its two ends, down into the seabed.
	const rims = crest.map((p, k) => {
		const [a, c] = [crest[Math.max(0, k - 1)] ?? p, crest[k + 1] ?? p];
		const length = hypot(c.x - a.x, c.z - a.z);
		const [nx, nz] = [-(c.z - a.z) / length, (c.x - a.x) / length].map((n) => n * CREST_HALF) as [
			number,
			number,
		];
		return [-1, 1].map((side) => [p.x + nx * side, p.z + nz * side] as const);
	}) as [Place, Place][];
	wallStone.mapped = true;
	const sideWall = (from: Place, to: Place, front: Place) => {
		const foot = wallFootOver(from, to);
		facing(
			wallStone,
			[from[0], foot, from[1]],
			[to[0], foot, to[1]],
			[to[0], PIER_TOP, to[1]],
			[from[0], PIER_TOP, from[1]],
			[front[0], 0, front[1]],
			edge,
		);
	};
	for (let k = 0; k + 1 < rims.length; k++) {
		const [[left, right], [nextLeft, nextRight]] = [rims[k], rims[k + 1]] as [
			[Place, Place],
			[Place, Place],
		];
		const across: Place = [right[0] - left[0], right[1] - left[1]];
		sideWall(left, nextLeft, [-across[0], -across[1]]);
		sideWall(right, nextRight, across);
	}
	const [root, tip] = [rims[0], rims[rims.length - 1]] as [[Place, Place], [Place, Place]];
	sideWall(...root, [-1, 0]);
	sideWall(...tip, [1, 0]);
	wallStone.mapped = false;
	/** A corner of the low wall: its place along the crest, its landward or seaward side, and its height. */
	const corner = (k: number, sea: boolean, y: number) => {
		const p = crest[k] as (typeof crest)[0];
		return [p.x, y, p.z + (sea ? 3 : 2.4)] as const;
	};
	const [low, high] = [PIER_TOP, 3];
	for (let k = 0; k + 1 < crest.length; k++) {
		const n = k + 1;
		facing(
			b,
			corner(k, false, high),
			corner(n, false, high),
			corner(n, true, high),
			corner(k, true, high),
			UPWARD,
			edge,
		);
		for (const sea of [false, true])
			facing(
				b,
				corner(k, sea, low),
				corner(n, sea, low),
				corner(n, sea, high),
				corner(k, sea, high),
				[0, 0, sea ? 1 : -1],
				edge,
			);
	}
	for (const [k, out] of [
		[0, -1],
		[crest.length - 1, 1],
	] as const)
		facing(
			b,
			corner(k, false, low),
			corner(k, true, low),
			corner(k, true, high),
			corner(k, false, high),
			[out, 0, 0],
			edge,
		);
	return { paving: b, walls: wallStone, rubble };
}

/** The hemp of the mooring ropes. */
const ROPE_COLOR = '#ad9d80';
/** A yacht's steel stays: their radius in meters, as the model builds them, and their color. */
const STAY = { radius: 0.012, color: '#9fa3a8' } as const;

function createHarbour(
	ctx: SketchContext,
	surfaces: Surfaces,
): {
	lighthouse: Form[];
	at: [number, number, number];
	sailboats: Form;
	skiffs: Form;
	stones: Form;
	rubble: Form;
} {
	const { materials } = ctx;
	const { paving, walls, rubble } = harbourStone();
	const line = quayLine();
	const landward = (k: number) => {
		const p = line[k] as (typeof line)[0];
		return [-p.nx, -p.nz] as const;
	};
	const paved = line.map((p, k) => {
		const [nx, nz] = landward(k);
		return { x: p.x + nx * 3, y: p.y, z: p.z + nz * 3 };
	});
	surfaces.later(
		surfaces.once(() => finish(paving), {
			material: () => materials.standard({ vertexColors: true, roughness: 0.9 }),
			receiveShadows: true,
			castShadows: true,
		}),
		'limestone',
		{ courses: 0.62, hue: 0.5, drift: 0.7 },
	);
	surfaces.later(
		surfaces.once(() => finish(walls), {
			material: surfaces.rubble,
			receiveShadows: true,
			castShadows: true,
		}),
		'rubble',
		{ ...WALL_STONE, tide: true, climb: 0, deep: true },
	);

	// The breakwater's rocks: angular, in mixed sizes, heaped on both sides of its top.
	const next = random(907);
	const material = shared(() => wetRock(ctx));
	const rocks = 360;
	// The rocks cast no shadow: through the clear water theirs read as dark scraps on the harbour's floor.
	const heap = surfaces.stand(() => finish(boulder()), rocks, {
		material,
		layers: INTERIOR_LAYER,
		castShadows: false,
		receiveShadows: true,
	});
	for (let k = 0; k < rocks; k++) {
		const t = next();
		const p = breakwater(t);
		const side = k % 3 === 0 ? -1 : 1;
		const off = (3.6 + next() * 5) * side;
		const size = 0.9 + next() ** 2 * 2.6;
		row(
			heap,
			k,
			p.x + (next() - 0.5) * 2,
			-0.3 - next() * 0.8,
			p.z + off,
			next() * 6.3,
			undefined,
			size,
		);
	}
	const footStones = surfaces.stand(() => finish(boulder()), rubble.length, {
		material,
		layers: INTERIOR_LAYER,
		castShadows: true,
		receiveShadows: true,
	});
	rubble.forEach(({ at: [x, y, z], scales, turn }, k) => {
		const bed = Math.min(1, Math.max(0, (groundHeight(x, z) - BED_CODE[0]) / BED_CODE[1]));
		// From pale limestone to gray and to rusty brown.
		const [pale, warm] = [0.75 + 1.15 * placeShare(x, z, 156), placeShare(x, z, 157) - 0.35];
		const tint = [pale * (1 + 0.2 * warm), pale, pale * (1 - 0.3 * warm), bed];
		row(footStones, k, x, y, z, turn, tint, 1);
		footStones.scales.set(scales, k * 3);
	});
	const end = breakwater(1);
	const light = surfaces.once(() => finish(lighthouse()), {
		material: () => materials.standard({ vertexColors: true, roughness: 0.7 }),
		position: [end.x, 1.9, end.z],
		castShadows: true,
		receiveShadows: true,
	});

	const moorings = mooringSpots();
	// The boats cast no shadow: through the clear water theirs read as hard dark blobs on the harbour's floor.
	const yachts = surfaces.stand(() => finish(sailboat()), moorings.length, {
		material: () => materials.standard({ vertexColors: true, roughness: 0.55, doubleSided: true }),
		castShadows: false,
		receiveShadows: true,
	});
	const boats = moorings.map(([x, z, yaw]) => ({ x, z, yaw, size: 0.85 + next() * 0.45 }));
	boats.forEach(({ x, z, yaw, size }, k) => {
		row(yachts, k, x, 0.05, z, yaw, undefined, size);
	});
	// The stone that a boat may tie to: the moles' tops, and the quay behind its wall.
	const stoneAt = (x: number, z: number): number | undefined => {
		for (const { a, b: to, half } of MOLES) {
			const [dx, dz] = [to[0] - a[0], to[1] - a[1]];
			const t = ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz);
			if (t < 0 || t > 1) continue;
			if (hypot(x - a[0] - dx * t, z - a[1] - dz * t) < half) return PIER_TOP + COPING_RISE;
		}
		const onQuay = x > QUAY_FROM && x < QUAY_TO && z < quayWallZ(x) && z > quayWallZ(x) - 8;
		return onQuay ? (line[0] as (typeof line)[0]).y + COPING_RISE : undefined;
	};
	const [ties, ropes] = [build(), build()];
	tieBoats(ties, ropes, boats, stoneAt);
	surfaces.once(() => finish(ties), {
		material: () => materials.standard({ vertexColors: true, roughness: 0.75 }),
		castShadows: true,
		receiveShadows: true,
	});
	surfaces.once(() => finish(ropes), {
		material: () => ropeSkin(ctx, ROPE_RADIUS, ROPE_COLOR),
		castShadows: false,
		receiveShadows: false,
	});
	const COLORS = [
		[0.6, 0.08, 0.06, 1],
		[0.06, 0.2, 0.42, 1],
		[0.85, 0.82, 0.74, 1],
		[0.08, 0.34, 0.26, 1],
	] as const;
	const small = surfaces.stand(() => finish(fishingBoat()), 18, {
		material: () => materials.standard({ vertexColors: true, roughness: 0.7 }),
		castShadows: false,
		receiveShadows: true,
	});
	for (let k = 0; k < 18; k++) {
		const at = Math.floor(((k + 0.5) / 18) * (line.length - 1));
		const p = line[at] as { x: number; z: number };
		const [nx, nz] = landward(at);
		// A small boat lies off the sterns of the yachts, its bow along the quay.
		row(
			small,
			k,
			p.x - nx * 15,
			0.05,
			p.z - nz * 15,
			Math.atan2(-nz, nx),
			COLORS[k % COLORS.length],
		);
	}
	// Palms line the promenade, off the roads.
	const palms = paved.filter(
		(p, k) =>
			k % 11 === 5 &&
			(line[k] as (typeof line)[0]).wide > 8 &&
			roadEdge(p.x, p.z) >= PALM_ROAD_CLEAR,
	);
	standPalms(
		ctx,
		surfaces,
		palms.map(({ x, y, z }) => ({ x, y, z, yaw: next() * 6.3, scale: 0.8 + next() * 0.35 })),
	);
	return {
		lighthouse: [light],
		at: [end.x, 1.9, end.z],
		// The model boats and stones replace these once their file lands.
		sailboats: yachts,
		skiffs: small,
		stones: heap,
		rubble: footStones,
	};
}

/** One parasol's place on the sand, its canvas's tint and its turn. */
export interface ParasolSpot {
	readonly x: number;
	readonly z: number;
	readonly color: readonly number[];
	readonly yaw: number;
}

/** How far a palm's trunk stands from every road's edge, in meters. */
const PALM_ROAD_CLEAR = 1.5;

/** The error in meters at which a palm drops the bases of its old leaves and takes broader leaflets. */
const FAR_PALM_ERROR = 0.04;

/** The bark of a palm: the fine grain of old wood, which reads as the trunk's dry fibers. */
const PALM_FIBERS: TownSurface = {
	unwrapped: 1,
	planks: 12,
	tile: 1,
	hue: 0.4,
	relief: 3,
	drift: 0.8,
};

/** Stands palms at their places: the trunks in their bark, and the crowns of fronds on them. */
function standPalms(
	{ materials }: SketchContext,
	surfaces: Surfaces,
	places: readonly { x: number; y: number; z: number; yaw: number; scale: number }[],
): void {
	const trunks = surfaces.stand(() => finish(palmTrunk()), places.length, {
		far: { mesh: () => finish(palmTrunkFar()), error: FAR_PALM_ERROR },
		material: surfaces.rubble,
		castShadows: true,
		receiveShadows: true,
	});
	surfaces.later(trunks, 'boards', PALM_FIBERS);
	const crowns = surfaces.stand(() => finish(palmCrown()), places.length, {
		far: { mesh: () => finish(palmCrownFar()), error: FAR_PALM_ERROR },
		material: () => materials.standard({ vertexColors: true, roughness: 0.9, doubleSided: true }),
		castShadows: true,
		receiveShadows: true,
	});
	for (const form of [trunks, crowns]) {
		places.forEach(({ x, y, z, yaw, scale }, k) => {
			row(form, k, x, y, z, yaw, undefined, scale);
		});
		markPlant(form);
	}
}

/** The beach: tight rows of parasols from the back of the sand, in clubs with palms right behind. */
/** The parasols' places on the sand: in clubs, off the houses and the roads. */
export function parasolSpots(): ParasolSpot[] {
	const next = random(419);
	const spots: ParasolSpot[] = [];
	const COLORS = [
		[0.86, 0.78, 0.6, 1],
		[0.72, 0.6, 0.4, 1],
		[0.88, 0.84, 0.74, 1],
		[0.86, 0.78, 0.6, 1],
		[0.2, 0.36, 0.56, 1],
	] as const;
	const steps = 120;
	for (let k = 2; k < steps - 2; k++) {
		const t = k / steps;
		// Parasols gather in clubs along the sand, with open stretches between them.
		const club = Math.floor(t * 8);
		if (t * 8 - club > 0.72) continue;
		const a = BAY.from + BAY.sweep * t;
		const edge = BAY.radius;
		const width = sandWidth(BAY.x + Math.cos(a) * (edge + 20), BAY.z + Math.sin(a) * (edge + 20));
		for (let line = 0; line * 5.4 < width - 12; line++) {
			// Parasols stand loosely, some close and some with a gap, not in ruled rows.
			const r = edge + width - 3 - line * 5.4 + (next() - 0.5) * 2.2;
			const turn = a + ((next() - 0.5) * 2.6) / r;
			const x = BAY.x + Math.cos(turn) * r;
			const z = BAY.z + Math.sin(turn) * r;
			if (inland(x, z) < 8 || next() < 0.08 || inWater(x, z)) continue;
			if (LOTS.some((lot) => hypot(lot.x - x, lot.z - z) < lot.reach + 4)) continue;
			if (roadEdge(x, z) < PARASOL_FROM_ROAD) continue;
			spots.push({
				x,
				z,
				color: COLORS[club % COLORS.length] as readonly number[],
				yaw: a + Math.PI / 2,
			});
		}
	}
	return spots;
}

/** The diameter of a parasol's canvas, with a little clearance, in meters. */
const PARASOL_SPAN = 3.05;

/** The parasol places, with no two canvases overlapping. */
export function parasolClubs(): ParasolSpot[] {
	const kept: ParasolSpot[] = [];
	for (const spot of parasolSpots())
		if (kept.every((other) => hypot(other.x - spot.x, other.z - spot.z) >= PARASOL_SPAN))
			kept.push(spot);
	return kept;
}

/** The steps between the walks down to the water, in radians, and how near a parasol one must start. */
const WALK_TURN = 0.11;
const WALK_FROM = 24;
/** How far apart the rows of parasols lie that have a walk of their own, in meters. */
const WALK_ROW = 5.4;

/** The room that a walk leaves to a parasol's pole, past its loungers' sides, in meters. */
const WALK_CLEAR = 2;
/** The longest step of one walk, past which a new one starts, in meters. */
const WALK_BREAK = 3;
/** The size of the squares that the parasols are looked up in, in meters. */
const SPOT_CELL = 4;
/** How far a parasol's loungers reach from its pole, with some room for a walk's step, in meters. */
const BEDS_REACH = 1.8;
/** The length over which a walk's marks fade out toward the loungers, in meters. */
const BEDS_FADE = 0.7;
/** How far on the water's side of a row of parasols its walk runs, in meters. */
const WALK_BEFORE = 2.3;
/** How far past the sand's back a walk may start, where the road runs behind it, in meters. */
const WALK_FROM_ROAD = 9;

/** A lookup of the parasols around a place, by squares wider than a walk's room beside one. */
function spotsNear(spots: readonly ParasolSpot[]): (x: number, z: number) => ParasolSpot[] {
	const cell = (v: number) => Math.floor(v / SPOT_CELL);
	const squares = new Map<string, ParasolSpot[]>();
	for (const spot of spots)
		for (const i of [-1, 0, 1])
			for (const j of [-1, 0, 1]) {
				const key = `${cell(spot.x) + i},${cell(spot.z) + j}`;
				const list = squares.get(key);
				if (list) list.push(spot);
				else squares.set(key, [spot]);
			}
	return (x, z) => squares.get(`${cell(x)},${cell(z)}`) ?? [];
}

/**
 * How much of a walk's marks shows at a place, from 0 to 1. The marks lie a little over the sand, so
 * they end before they reach a parasol's loungers, whose feet they would cover.
 */
export function walksShow(spots: readonly ParasolSpot[]): (x: number, z: number) => number {
	const near = spotsNear(spots);
	return (x, z) => {
		let shown = 1;
		for (const spot of near(x, z))
			shown = Math.min(shown, (hypot(x - spot.x, z - spot.z) - BEDS_REACH) / BEDS_FADE);
		return Math.max(0, shown);
	};
}

/**
 * The lines that people tread on the sand: from the road through the parasols to the water, along
 * the shore, and from each way down along the rows to the last lounger that it serves.
 */
export function beachWalks(spots: readonly ParasolSpot[]): [number, number][][] {
	const walks: [number, number][][] = [];
	const from = Math.min(BAY.from, BAY.from + BAY.sweep);
	const at = (angle: number, off: number): [number, number] => [
		BAY.x + Math.cos(angle) * (BAY.radius + off),
		BAY.z + Math.sin(angle) * (BAY.radius + off),
	];
	const sandy = ([x, z]: readonly [number, number]) =>
		sandAt(x, z) > 0.55 && inland(x, z) > 1 && !inWater(x, z) && roadEdge(x, z) > 0;
	const near = spotsNear(spots);
	/** Moves a point of a walk off the parasol that it would run through. */
	const beside = ([x, z]: readonly [number, number]): [number, number] => {
		for (const spot of near(x, z)) {
			const [dx, dz] = [x - spot.x, z - spot.z];
			const d = hypot(dx, dz);
			if (d < WALK_CLEAR)
				return d < 0.01
					? [x + WALK_CLEAR, z]
					: [spot.x + (dx / d) * WALK_CLEAR, spot.z + (dz / d) * WALK_CLEAR];
		}
		return [x, z];
	};
	const tread = (line: readonly [number, number][]) => {
		let walk: [number, number][] = [];
		const end = () => {
			if (walk.length > 2) walks.push(walk);
			walk = [];
		};
		for (const point of line) {
			const next = beside(point);
			if (!sandy(next)) {
				end();
				continue;
			}
			const last = walk.at(-1);
			if (last && hypot(next[0] - last[0], next[1] - last[1]) > WALK_BREAK) end();
			walk.push(next);
		}
		end();
	};
	const turns = Math.floor(Math.abs(BAY.sweep) / WALK_TURN);
	const ways: number[] = [];
	for (let k = 1; k < turns; k++) {
		const angle = from + k * WALK_TURN + 0.03 * Math.sin(k * 7.3);
		const width = sandWidth(...at(angle, 20));
		const head = at(angle, width - 4);
		if (!spots.some((spot) => hypot(spot.x - head[0], spot.z - head[1]) < WALK_FROM)) continue;
		ways.push(angle);
		let back = width - 4;
		while (back < width + WALK_FROM_ROAD && roadEdge(...at(angle, back)) > 0.4) back += 0.8;
		tread(trackLine(at(angle, back), at(angle + 0.05 * Math.sin(k * 3.1), 3)));
		// The walks along the shore pass just above the wet sand, in pieces between the ways down. One
		// swings nearer to the water than the other, so the two cross.
		tread(trackLine(at(angle - 0.02, 7), at(angle + WALK_TURN + 0.02, 7)));
		const shore = (step: number) => 6.2 + 2.6 * Math.sin((k + step) * 2.4);
		tread(trackLine(at(angle, shore(0)), at(angle + WALK_TURN, shore(1))));
		// Some people cut across from the shore to the beds beside the next way.
		tread(trackLine(at(angle + 0.01, 5), at(angle + WALK_TURN * 0.8, Math.min(width - 6, 22))));
	}
	/** The farthest parasol of each row to each side of each way down, as the row's distance and angle. */
	const rows = new Map<string, { off: number; way: number; to: number }>();
	for (const spot of spots) {
		const off = hypot(spot.x - BAY.x, spot.z - BAY.z) - BAY.radius;
		const bearing = Math.atan2(spot.z - BAY.z, spot.x - BAY.x);
		const angle = bearing - Math.PI * 2 * Math.ceil((bearing - from - Math.PI * 2) / (Math.PI * 2));
		let way = ways[0];
		if (way === undefined) break;
		for (const other of ways) if (Math.abs(other - angle) < Math.abs(way - angle)) way = other;
		const key = `${way},${angle > way},${Math.round(off / WALK_ROW)}`;
		const row = rows.get(key);
		if (!row || Math.abs(row.to - way) < Math.abs(angle - way))
			rows.set(key, { off: off - WALK_BEFORE, way, to: angle });
	}
	// Around each pair of beds the sand is trodden most, on the sides where people get up.
	spots.forEach((spot, k) => {
		const [start, sweep] = [k * 2.399963, 3.2 + 1.9 * Math.abs(Math.sin(k * 5.1))];
		tread(
			Array.from({ length: 13 }, (_, n): [number, number] => {
				const a = start + (sweep * n) / 12;
				const r = WALK_CLEAR + 0.15 + 0.35 * Math.sin(n * 0.9 + k);
				return [spot.x + Math.cos(a) * r, spot.z + Math.sin(a) * r];
			}),
		);
	});
	for (const { off, way, to } of rows.values()) {
		const count = Math.max(2, Math.ceil((Math.abs(to - way) * (BAY.radius + off)) / 1.2));
		tread(
			Array.from({ length: count + 1 }, (_, k) => {
				const t = k / count;
				return at(way + (to - way) * t, off + 0.5 * Math.sin(t * 5 + way * 9));
			}),
		);
	}
	return walks;
}

function createBeach(ctx: SketchContext, surfaces: Surfaces): Form {
	const next = random(421);
	const { scene, geometry, materials } = ctx;
	const spots = parasolClubs();
	const canvas = shared(() =>
		materials.standard({ vertexColors: true, roughness: 0.8, doubleSided: true }),
	);
	const set = surfaces.stand(() => finish(parasol()), spots.length, {
		material: canvas,
		castShadows: true,
		receiveShadows: true,
	});
	spots.forEach((spot, k) => {
		row(set, k, spot.x, groundHeight(spot.x, spot.z), spot.z, spot.yaw, spot.color);
	});
	const walks = scene.createMesh({
		mesh: geometry.fromArrays(finish(trackMesh(beachWalks(spots), drawnGround, walksShow(spots)))),
		material: footprints(ctx),
		castShadows: false,
		receiveShadows: true,
	});
	// The film of the wet sand darkens the footprints that it covers, so they draw before it.
	walks.setRenderOrder(-2);
	// Palms stand along the back of the sand, off the coast road that runs behind it.
	const palms: [number, number][] = [];
	for (let k = 0; k < 60; k++) {
		const a = BAY.from + BAY.sweep * (k / 59);
		const [ex, ez] = [
			BAY.x + Math.cos(a) * (BAY.radius + 20),
			BAY.z + Math.sin(a) * (BAY.radius + 20),
		];
		const r = BAY.radius + sandWidth(ex, ez) + 4 + next() * 10;
		const [x, z] = [BAY.x + Math.cos(a) * r, BAY.z + Math.sin(a) * r];
		if (inland(x, z) > 20 && !inWater(x, z) && roadEdge(x, z) >= PALM_ROAD_CLEAR)
			palms.push([x, z]);
	}
	standPalms(
		ctx,
		surfaces,
		palms.map(([x, z]) => ({
			x,
			y: groundHeight(x, z),
			z,
			yaw: next() * 6.3,
			scale: 0.8 + next() * 0.45,
		})),
	);
	return set;
}

/** Whether a point lies off the golf course's top: on its steep bank, or down in the shore's bare rock. */
function offTop(x: number, z: number): boolean {
	return slopeAt(x, z) > GOLF_BANK || inland(x, z) < GOLF_SHORE;
}

/** Whether a hole's green lies whole on the course's top. */
export function holeOnTop(stations: readonly (readonly [number, number, number])[]): boolean {
	const end = stations[stations.length - 1] as readonly [number, number, number];
	const [gx, gz] = [GOLF.x + end[0], GOLF.z + end[1]];
	for (let a = 0; a < 6.28; a += 0.5)
		if (offTop(gx + Math.cos(a) * GREEN_REACH, gz + Math.sin(a) * GREEN_REACH)) return false;
	return !offTop(gx, gz);
}

/**
 * Keeps a tiled standard material's hex tiling on by default and turns it off at the lowest quality
 * tier or while the frame-budget governor has entered its lowest tier. The material must already
 * ask for hex tiling; this only relays quality changes. With `wanted` false it stays off.
 */
export function hexByQuality(
	ctx: Pick<SketchContext, 'quality'>,
	material: Material<StandardValues>,
	wanted = true,
): Material<StandardValues> {
	const apply = (preset: string, lowest: boolean) =>
		material.set({ hexTiling: wanted && preset !== 'low' && !lowest });
	apply(ctx.quality.preset, ctx.quality.governor.lowest);
	ctx.quality.onChange((now) => apply(now.preset, now.governor.lowest));
	return material;
}

/**
 * The golf course. Dark rough lies on the ground, with the land's own trees in belts on it, and over it
 * each fairway winds as a ribbon with crisp edges and mown bands, ending at a round green with its
 * flag. Kidney bunkers with raised grass lips lie along the fairways and around the greens.
 */
function createGolf(ctx: SketchContext, surfaces: Surfaces, hexTiled: boolean): void {
	const { materials } = ctx;
	const b = build();
	const flags = build();
	const rough: Color = [0.095, 0.125, 0.05];
	patch(
		b,
		GOLF.x,
		GOLF.z,
		(a) => {
			const [rx, rz] = [GOLF.radius * 1.2, GOLF.radius * 0.8];
			let r = 1 / hypot(Math.cos(a) / rx, Math.sin(a) / rz);
			for (let t = r; t > 20; t -= 4) {
				const [px, pz] = [GOLF.x + Math.cos(a) * t, GOLF.z + Math.sin(a) * t];
				if (inland(px, pz) > 14 && slopeAt(px, pz) < GOLF_BANK) break;
				r = t;
			}
			return r;
		},
		rough,
		0.3,
		groundHeight,
		// Fine enough to lie over the ground's own rolls, which would show through as dark spots.
		160,
		24,
	);
	const kidney = (r: number, turn: number) => (a: number) =>
		r * (1 + 0.32 * Math.cos((a - turn) * 2) + 0.14 * Math.sin((a - turn) * 3));
	for (const stations of HOLES) {
		// A hole whose green would sit on the coast's bank does not stand: its turf belongs on the top.
		if (!holeOnTop(stations)) continue;
		const line: { x: number; z: number; half: number }[] = [];
		for (let k = 0; k + 1 < stations.length; k++) {
			const a = stations[Math.max(0, k - 1)] as readonly [number, number, number];
			const p = stations[k] as readonly [number, number, number];
			const q = stations[k + 1] as readonly [number, number, number];
			const d = stations[Math.min(stations.length - 1, k + 2)] as readonly [number, number, number];
			for (let s = 0; s < 10; s++) {
				const t = s / 10;
				const [t2, t3] = [t * t, t * t * t];
				const cr = (i: 0 | 1 | 2) =>
					0.5 *
					(2 * p[i] +
						(q[i] - a[i]) * t +
						(2 * a[i] - 5 * p[i] + 4 * q[i] - d[i]) * t2 +
						(3 * p[i] - a[i] - 3 * q[i] + d[i]) * t3);
				line.push({ x: GOLF.x + cr(0), z: GOLF.z + cr(1), half: cr(2) });
			}
		}
		const end = stations[stations.length - 1] as readonly [number, number, number];
		const first = stations[0] as readonly [number, number, number];
		const [gx, gz] = [GOLF.x + end[0], GOLF.z + end[1]];
		line.push({ x: gx, z: gz, half: end[2] * 0.6 });
		// A fairway narrows where its edge would run onto the steep bank, so its turf stays on the top.
		const narrowTo = (k: number) => {
			const p = line[k] as { x: number; z: number; half: number };
			let half = p.half;
			const a = line[Math.max(0, k - 1)] as { x: number; z: number };
			const c = line[Math.min(line.length - 1, k + 1)] as { x: number; z: number };
			const length = hypot(c.x - a.x, c.z - a.z) || 1;
			const [ox, oz] = [-(c.z - a.z) / length, (c.x - a.x) / length];
			while (
				half > 0.2 &&
				(slopeAt(p.x + ox * half, p.z + oz * half) > GOLF_BANK ||
					slopeAt(p.x - ox * half, p.z - oz * half) > GOLF_BANK)
			)
				half -= 1;
			// A sliver of turf reads as a stray patch, so a fairway too narrow to stand ends there.
			return half < 4 ? 0 : half;
		};
		// A short piece of fairway reads as a stray patch on the bank, so only the long runs stand.
		const widths = line.map((_, k) => narrowTo(k));
		for (let k = 0; k < widths.length; ) {
			let end = k;
			while (end < widths.length && (widths[end] as number) > 0) end++;
			if (end - k < SHORTEST_FAIRWAY) widths.fill(0, k, end);
			k = Math.max(end, k + 1);
		}
		// A run's ends round off over some meters, as a fairway's do, in place of a wedge in one step.
		const rounded = widths.map((width, k) => {
			let toEnd = 0;
			while (
				toEnd < FAIRWAY_ROUND &&
				(widths[k - toEnd - 1] ?? 0) > 0 &&
				(widths[k + toEnd + 1] ?? 0) > 0
			)
				toEnd++;
			return width * Math.sqrt(Math.min(1, (toEnd + 0.3) / FAIRWAY_ROUND));
		});
		const onTop = (k: number) => rounded[k] as number;
		// A mower runs a stripe the length of the hole, so its light alternates across the turf, a
		// band's edge following the hole's own line. The collar's stripes are the same, softer.
		const mown = (base: Color, off: number, swing: number): Color => {
			const band = Math.floor(off / MOW_STRIPE) % 2 === 0 ? 1 + swing : 1 - swing;
			return [base[0] * band, base[1] * band, base[2] * band];
		};
		const turf: Color = [0.13, 0.19, 0.065];
		const collar: Color = [0.105, 0.16, 0.055];
		ribbon(
			b,
			line,
			(k) => onTop(k) + 3.2 * Math.min(1, onTop(k) / 4),
			(k, t) => mown(collar, t * (onTop(k) + 3.2 * Math.min(1, onTop(k) / 4)), 0.08),
			0.42,
			MOW_BANDS,
		);
		ribbon(b, line, onTop, (k, t) => mown(turf, t * onTop(k), 0.13), 0.5, MOW_BANDS);
		// The green's mowing runs along the fairway's last stretch, so its stripes cross the green
		// the way the hole plays.
		const [tail, before] = [
			line[line.length - 1] as { x: number; z: number },
			line[line.length - 2] as { x: number; z: number },
		];
		const run = hypot(tail.x - before.x, tail.z - before.z) || 1;
		const [ux, uz] = [(tail.x - before.x) / run, (tail.z - before.z) / run];
		const greenBand = (x: number, z: number, base: Color, swing: number): Color =>
			mown(base, ((x - gx) * ux + (z - gz) * uz) * 0.5, swing);
		patch(
			b,
			gx,
			gz,
			(a) => 15 + 2.4 * Math.sin(a * 3),
			(x, z) => greenBand(x, z, [0.15, 0.3, 0.08], 0.06),
			0.54,
			groundHeight,
			48,
			12,
		);
		patch(
			b,
			gx,
			gz,
			(a) => 12 + 2.2 * Math.sin(a * 3),
			(x, z) => greenBand(x, z, [0.26, 0.45, 0.15], 0.13),
			0.58,
			groundHeight,
			48,
			12,
		);
		const spots = bunkerSpots(stations);
		for (const [sx, sz, r, turn] of spots) {
			// No bunker lies on the bank, or runs off the course's top.
			if ([0, 1.57, 3.14, 4.71].some((a) => offTop(sx + Math.cos(a) * r, sz + Math.sin(a) * r)))
				continue;
			const shape = kidney(r, turn);
			patch(b, sx, sz, (a) => shape(a) + 1.8, [0.12, 0.25, 0.07], 0.6);
			patch(b, sx, sz, shape, [0.82, 0.74, 0.56], 0.64);
		}
		const [tx, tz] = [GOLF.x + first[0], GOLF.z + first[1]];
		patch(b, tx, tz, () => 3.6, [0.23, 0.42, 0.13], 0.6);
		const y = groundHeight(gx, gz) + 0.24;
		box(flags, gx - 0.03, y, gz - 0.03, gx + 0.03, y + 2.6, gz + 0.03, [0.9, 0.9, 0.88]);
		quad(
			flags,
			[gx, y + 2.1, gz],
			[gx + 0.8, y + 2.1, gz],
			[gx + 0.8, y + 2.6, gz],
			[gx, y + 2.6, gz],
			[0.75, 0.08, 0.05],
		);
		quad(
			flags,
			[gx + 0.8, y + 2.1, gz],
			[gx, y + 2.1, gz],
			[gx, y + 2.6, gz],
			[gx + 0.8, y + 2.6, gz],
			[0.75, 0.08, 0.05],
		);
	}
	const material = shared(() => materials.standard({ vertexColors: true, roughness: 0.95 }));
	const grain = shared(() =>
		hexByQuality(
			ctx,
			materials.standard({
				map: grainMap(ctx, 61, 190),
				vertexColors: true,
				roughness: 0.95,
				hexTiling: true,
			}),
			hexTiled,
		),
	);
	surfaces.once(() => finish(onGroundUvs(b, TURF_GRAIN_TILE)), {
		material: grain,
		receiveShadows: true,
	});
	surfaces.once(() => finish(flags), { material, castShadows: true });
}

/** A point of a park's drawn ground: its place and the height that it lies at. */
export interface ParkPoint {
	x: number;
	y: number;
	z: number;
}

/** A bench of a park, with its turn about +y. */
export interface ParkSeat extends ParkPoint {
	yaw: number;
}

/** A shrub of a park's beds, with its size, its turn, how wide it grows for its height and its lean. */
export interface ParkHedge extends ParkPoint {
	scale: number;
	yaw: number;
	width: number;
	lean: number;
	/** Whether its flowers are pale and not pink. */
	pale: boolean;
}

/** One stretch of a park's lookout wall. */
export interface ParkWall {
	a: ParkPoint;
	b: ParkPoint;
}

/** Everything that a park places, as the code draws it. */
export interface ParkPlan {
	x: number;
	z: number;
	radius: number;
	/** The park's own level, at its middle. */
	y: number;
	/** The lawn's radius before its variation at each bearing. */
	r: number;
	shape: (a: number) => number;
	walk: ParkPoint[];
	branch: ParkPoint[];
	spur: ParkPoint[];
	gazebo: ParkPoint;
	seats: ParkSeat[];
	lamps: ParkPoint[];
	hedges: ParkHedge[];
	wall: ParkWall[];
}

/** The outline of a park's lawn, as its radius at each bearing. */
function parkShape(x: number, z: number, r: number) {
	return (a: number) => r * (1 + 0.14 * Math.sin(a * 2 + x) + 0.09 * Math.sin(a * 5 + z));
}

/** A park's gravel walk, which winds around its lawn and follows the ground that it crosses. */
function parkWalk(x: number, z: number, shape: (a: number) => number) {
	const walk: ParkPoint[] = [];
	for (let t = 0; t <= 1.001; t += 0.018) {
		const a = t * Math.PI * 2 * 0.86 + 2.2;
		const rr = shape(a) * (0.72 + 0.1 * Math.sin(t * 19));
		const px = x + Math.cos(a) * rr;
		const pz = z + Math.sin(a) * rr;
		walk.push({ x: px, y: groundHeight(px, pz), z: pz });
	}
	return walk;
}

/** The gravel spur from a park's walk to the nearest street, over the ground that it crosses. */
function parkSpur(walk: readonly ParkPoint[]): ParkPoint[] {
	// The walk point nearest a street.
	let best: ParkPoint | undefined;
	let edge = Number.POSITIVE_INFINITY;
	for (let k = 2; k < walk.length - 2; k += 2) {
		const p = walk[k] as ParkPoint;
		const at = roadEdge(p.x, p.z);
		if (at < edge) [edge, best] = [at, p];
	}
	if (!best || edge <= 0) return [];
	// The nearest street point, and the spur's end at that street's edge.
	let [target, gap, half] = [best, Number.POSITIVE_INFINITY, 0];
	for (const road of ROADS)
		for (const p of road.points) {
			const d = hypot(p.x - best.x, p.z - best.z) - road.half;
			if (d < gap) [target, gap, half] = [p, d, road.half];
		}
	if (!Number.isFinite(gap) || gap <= 0) return [];
	const length = hypot(target.x - best.x, target.z - best.z) || 1;
	const reach = Math.max(0, length - half);
	const [ux, uz] = [(target.x - best.x) / length, (target.z - best.z) / length];
	const spur: ParkPoint[] = [];
	const steps = Math.max(2, Math.ceil(reach / 1.5));
	for (let k = 0; k <= steps; k++) {
		const t = k / steps;
		const px = best.x + ux * reach * t;
		const pz = best.z + uz * reach * t;
		spur.push({ x: px, y: groundHeight(px, pz), z: pz });
	}
	return spur;
}

/** The branch of a park's walk that leads to its gazebo, over the ground that it crosses. */
function parkBranch(x: number, z: number, walk: readonly { x: number; z: number }[]) {
	const [gx, gz] = [x + 3, z + 2];
	const branch: ParkPoint[] = [];
	const from = walk[Math.floor(walk.length * 0.72)] as { x: number; z: number };
	for (let t = 0; t <= 1.001; t += 0.1) {
		const px = from.x + (gx - from.x) * t + Math.sin(t * 3.14) * 2;
		const pz = from.z + (gz - from.z) * t;
		branch.push({ x: px, y: groundHeight(px, pz), z: pz });
	}
	return branch;
}

/**
 * The base that every drawn park surface lies over the ground, and the lift of each. The lifts
 * exceed the ground's own sampling error on a bank, so the terrain never rises through turf that
 * follows it.
 */
const PARK_BASE = 0.02;
const LAWN_LIFT = 0.3;
/** How deep a lawn's hollows are, in meters: less than its lift over the apron. */
const LAWN_DIP = 0.028;
const APRON_LIFT = 0.26;
const WALK_LIFT = 0.318;
const BRANCH_LIFT = 0.326;
/** How far the apron reaches past the lawn, and the half width of the walk and the branch, in meters. */
const APRON_REACH = 3;
const WALK_STRIP = 1.5;
const BRANCH_STRIP = 1.2;
const SPUR_STRIP = 1.2;
/** The radius of a gazebo's lowest step, and how far a bench reaches around its own middle, in meters. */
const GAZEBO_STEP = 4.7;
const BENCH_REACH = 1;
/** The beds of shrubs around a park's lawn, and the meters between two shrubs of one bed. */
const HEDGE_BEDS = 21;
const HEDGE_STEP = 1.05;
/** How far a lamp's foot reaches around its own post, in meters. */
const LAMP_REACH = 0.3;
/** The half length and half depth of a bench's footprint, in meters. */
const BENCH_HALF = { along: 0.9, across: 0.27 } as const;

/** How far a point stands from a line of points on the ground, in meters. */
function gapToLine(line: readonly { x: number; z: number }[], x: number, z: number): number {
	let least = Number.POSITIVE_INFINITY;
	for (let k = 0; k + 1 < line.length; k++) {
		const a = line[k] as { x: number; z: number };
		const b = line[k + 1] as { x: number; z: number };
		const dx = b.x - a.x;
		const dz = b.z - a.z;
		const length2 = dx * dx + dz * dz || 1;
		const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / length2));
		least = Math.min(least, hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
	}
	return least;
}

/**
 * The height of the surface that a park draws at a place: its gravel walk or branch, its lawn, the
 * apron past the lawn, or the open ground off the park. Every surface follows the ground that it
 * crosses, lifted only by its own layer.
 */
export function parkSurface(plan: ParkPlan, x: number, z: number): number {
	const [dx, dz] = [x - plan.x, z - plan.z];
	const d = hypot(dx, dz);
	const edge = plan.shape(Math.atan2(dz, dx));
	const ground = groundHeight(x, z);
	let height = Number.NEGATIVE_INFINITY;
	if (gapToLine(plan.walk, x, z) <= WALK_STRIP) height = ground + PARK_BASE + WALK_LIFT;
	if (gapToLine(plan.branch, x, z) <= BRANCH_STRIP)
		height = Math.max(height, ground + PARK_BASE + BRANCH_LIFT);
	if (gapToLine(plan.spur, x, z) <= SPUR_STRIP)
		height = Math.max(height, ground + PARK_BASE + WALK_LIFT);
	if (d <= edge) height = Math.max(height, lawnHeight(x, z));
	else if (d <= edge + APRON_REACH) height = Math.max(height, ground + PARK_BASE + APRON_LIFT);
	return height > Number.NEGATIVE_INFINITY ? height : ground;
}

/** The height of a lawn's turf at a place, whose mown ground dips a little here and there. */
const lawnHeight = (x: number, z: number): number =>
	groundHeight(x, z) +
	PARK_BASE +
	LAWN_LIFT -
	LAWN_DIP * math.clamp(0.5 + noise.fbm2(x * 0.7 + 5, z * 0.7 + 41, 2), 0, 1);

/** The highest surface under a bench's footprint, so that the bench rests on it. */
function seatHeight(plan: ParkPlan, x: number, z: number, yaw: number): number {
	const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
	const us = [-BENCH_HALF.along, 0, BENCH_HALF.along];
	const vs = [-BENCH_HALF.across, 0, BENCH_HALF.across];
	let highest = Number.NEGATIVE_INFINITY;
	for (const u of us)
		for (const v of vs)
			highest = Math.max(highest, parkSurface(plan, x + u * c + v * s, z - u * s + v * c));
	return highest;
}

/**
 * Every park's drawn ground and the objects on it. A bench stands clear of the gazebo's stepped
 * base and on the surface under its footprint, and a lamp stands on the surface under its base.
 */
export function parkPlans(): ParkPlan[] {
	return PARKS.map(([x, z, radius]) => {
		const y = groundHeight(x, z);
		const r = radius * 0.72;
		const shape = parkShape(x, z, r);
		const walk = parkWalk(x, z, shape);
		const branch = parkBranch(x, z, walk);
		const spur = parkSpur(walk);
		const gate =
			spur.length > 1
				? Math.atan2(
						(spur[spur.length - 1] as ParkPoint).z - z,
						(spur[spur.length - 1] as ParkPoint).x - x,
					)
				: NaN;
		const [gx, gz] = [x + 3, z + 2];
		const plan: ParkPlan = {
			x,
			z,
			radius,
			y,
			r,
			shape,
			walk,
			branch,
			spur,
			gazebo: { x: gx, y: groundHeight(gx, gz) + PARK_BASE + LAWN_LIFT, z: gz },
			seats: [],
			lamps: [],
			hedges: [],
			wall: [],
		};
		walk.forEach((p, k) => {
			if (k % 8 !== 2) return;
			const q = walk[Math.min(walk.length - 1, k + 1)] as ParkPoint;
			const along = Math.atan2(q.z - p.z, q.x - p.x);
			// A bench stands on the walk's near side, or on the far side where the near side would
			// stand in the gazebo's steps or block the branch to the gazebo.
			for (const side of [1, -1]) {
				const at = {
					x: p.x - side * Math.sin(along) * 2.2,
					z: p.z + side * Math.cos(along) * 2.2,
				};
				if (hypot(at.x - gx, at.z - gz) < GAZEBO_STEP + BENCH_REACH) continue;
				if (gapToLine(branch, at.x, at.z) < BRANCH_STRIP + BENCH_HALF.across) continue;
				const yaw = side > 0 ? -along : Math.PI - along;
				plan.seats.push({ ...at, y: seatHeight(plan, at.x, at.z, yaw), yaw });
				break;
			}
		});
		// A lamp stands beside the walk, clear of every bench, the branch and the gazebo's steps, and on the
		// surface below it.
		walk.forEach((p, k) => {
			if (k % 13 !== 6) return;
			const q = walk[Math.min(walk.length - 1, k + 1)] as ParkPoint;
			const along = Math.atan2(q.z - p.z, q.x - p.x);
			for (const side of [1, -1]) {
				const x = p.x - side * Math.sin(along) * 2;
				const z = p.z + side * Math.cos(along) * 2;
				if (hypot(x - gx, z - gz) < GAZEBO_STEP + LAMP_REACH) continue;
				if (gapToLine(branch, x, z) < BRANCH_STRIP + LAMP_REACH) continue;
				if (plan.seats.some((seat) => hypot(seat.x - x, seat.z - z) < BENCH_REACH + LAMP_REACH))
					continue;
				plan.lamps.push({ x, y: parkSurface(plan, x, z), z });
				break;
			}
		});
		// Beds of flowering shrubs lie along the lawn's edge and around the gazebo. Two or three stand
		// close and grow into each other as a hedge, then a gap follows. Each shrub has a height, a
		// width and a lean of its own.
		const grow = (
			hx: number,
			hz: number,
			lift: number,
			out: number,
			size: number,
			pale: boolean,
		): void => {
			const own = (channel: number) => placeShare(hx, hz, channel);
			plan.hedges.push({
				x: hx,
				y: groundHeight(hx, hz) + PARK_BASE + lift,
				z: hz,
				scale: size * (0.72 + 0.62 * own(201)),
				width: 0.85 + 0.5 * own(202),
				// A shrub leans out of its bed, away from the shade that its neighbors cast.
				yaw: Math.PI / 2 - out + (own(203) - 0.5) * 2.4,
				lean: 0.02 + 0.2 * own(204),
				pale,
			});
		};
		for (let bed = 0; bed < HEDGE_BEDS; bed++) {
			const middle = ((bed + 0.35 * placeShare(bed, r, 205)) / HEDGE_BEDS) * Math.PI * 2;
			const [count, out] = [bed % 3 === 1 ? 2 : 3, 1.2 + 1.6 * placeShare(bed, r, 206)];
			for (let k = 0; k < count; k++) {
				const a = middle + ((k - (count - 1) / 2) * HEDGE_STEP) / shape(middle);
				if (Math.abs(Math.atan2(Math.sin(a - gate), Math.cos(a - gate))) < 0.22) continue;
				const rr = shape(a) + out + 0.5 * placeShare(k, bed, 207);
				grow(x + Math.cos(a) * rr, z + Math.sin(a) * rr, APRON_LIFT, a, 0.8, bed % 9 === 4);
			}
		}
		for (let bed = 0; bed < 6; bed++)
			for (let k = 0; k < 2 + (bed % 2); k++) {
				const a = (bed / 6) * Math.PI * 2 + k * 0.17 + 0.2 * placeShare(bed, r, 208);
				const rr = 6.3 + 0.5 * placeShare(k, bed, 209);
				grow(gx + Math.cos(a) * rr, gz + Math.sin(a) * rr, LAWN_LIFT, a, 0.52, bed === 2);
			}
		// A low stone wall stands at the lookout, on the park's downhill side, and follows the ground.
		for (let a = 1; a < 2.4; a += 0.08) {
			const [ra, rb] = [shape(a) + 5, shape(a + 0.08) + 5];
			const [ax, az] = [x + Math.cos(a) * ra, z + Math.sin(a) * ra];
			const [bx, bz] = [x + Math.cos(a + 0.08) * rb, z + Math.sin(a + 0.08) * rb];
			// No wall crosses a street that passes the park.
			if (Math.min(roadEdge(ax, az), roadEdge(bx, bz)) < 1) continue;
			plan.wall.push({
				a: { x: ax, y: groundHeight(ax, az), z: az },
				b: { x: bx, y: groundHeight(bx, bz), z: bz },
			});
		}
		return plan;
	});
}

/** The lawns of the parks, for grass: each one's square, the ground that it follows, and where it lies. */
export function parkLawns() {
	return parkPlans().map((plan) => {
		const { x, z, r, shape, walk } = plan;
		const paths = [
			...walk.map((p) => ({ ...p, clear: WALK_STRIP - BLADES_OVER_WALK })),
			...plan.branch.map((p) => ({ ...p, clear: BRANCH_STRIP - BLADES_OVER_WALK })),
			...plan.spur.map((p) => ({ ...p, clear: SPUR_STRIP - BLADES_OVER_WALK })),
		];
		return {
			x,
			z,
			size: r * 2.6,
			height: lawnHeight,
			color: (px: number, pz: number) => lawnColor(plan, px, pz),
			where: (px: number, pz: number) => {
				const [dx, dz] = [px - x, pz - z];
				const inside = shape(Math.atan2(dz, dx)) - 0.3 - hypot(dx, dz);
				if (inside <= 0) return false;
				// The grass thins to nothing over the lawn's last half metre, so its outline reads as
				// a fading cover rather than a line.
				if (inside < LAWN_EDGE_FADE && edgeHash(px, pz) > inside / LAWN_EDGE_FADE) return false;
				if (hypot(px - (x + 3), pz - (z + 2)) < GAZEBO_CLEAR) return false;
				// The points along a walk stand about 2 m apart, so this also covers the walk between them.
				// Tufts creep over the gravel in places and stand back in others, so the edge is ragged.
				const creep =
					WALK_CREEP * (noise.fbm2(px * 0.9 + 19, pz * 0.9, 2) + 0.9 * edgeHash(px, pz) - 0.2);
				return !paths.some((p) => hypot(px - p.x, pz - p.z) < p.clear - creep);
			},
		};
	});
}

/** A fixed value from 0 to 1 at each place, so a thinned cover breaks up the same way on every run. */
function edgeHash(x: number, z: number): number {
	// The place in sixteenths of a meter as integers, then a 32-bit mix, so every engine gives the
	// same fringe.
	let h = Math.imul(Math.round(x * 16), 0x27d4eb2d) ^ Math.imul(Math.round(z * 16), 0x165667b1);
	h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
	h ^= h >>> 16;
	return (h >>> 0) / 4294967296;
}

/** Adds a copy of a shape to another at a place, turned about +y. */
function standIn(into: Build, from: Build, { x, y, z, yaw }: ParkSeat): void {
	const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)];
	const first = into.positions.length / 3;
	for (let k = 0; k < from.positions.length; k += 3) {
		const [px, py, pz] = [0, 1, 2].map((n) => from.positions[k + n]) as [number, number, number];
		into.positions.push(x + px * cos + pz * sin, y + py, z - px * sin + pz * cos);
	}
	for (const color of from.colors) into.colors.push(color);
	for (const uv of from.uvs) into.uvs.push(uv);
	for (const index of from.indices) into.indices.push(first + index);
}

/** How far the lawn's blades stand over the edge of a walk, and how far they keep from a gazebo, in meters. */
const BLADES_OVER_WALK = 0.15;
/** How far the grass creeps over a walk's gravel where it grows best, in meters. */
const WALK_CREEP = 0.55;
const GAZEBO_CLEAR = 5.1;
/** The last stretch of a lawn, in meters, over which its cover and its colour fade into the ground. */
const LAWN_EDGE_FADE = 0.5;

/** The colors of a lawn's grass, of the parts that the summer dried, and of the apron past it. */
const LAWN: Color = [0.07, 0.101, 0.044];
const LAWN_STRAW: Color = [0.155, 0.142, 0.072];
const LAWN_APRON: Color = [0.064, 0.088, 0.039];

/** The color of a park's lawn at a place, which fades into the apron at the lawn's rim. */
function lawnColor({ x, z, shape }: Pick<ParkPlan, 'x' | 'z' | 'shape'>, px: number, pz: number) {
	const [dx, dz] = [px - x, pz - z];
	const inside = shape(Math.atan2(dz, dx)) - hypot(dx, dz);
	const k = math.smoothstep(inside, 0, LAWN_EDGE_FADE);
	// The summer dries the lawn in patches, and the grass grows darker in others.
	const dry = 0.55 * math.smoothstep(noise.fbm2(px * 0.11 + 71, pz * 0.11, 3), -0.05, 0.35);
	const tone = 0.8 + 0.8 * noise.fbm2(px * 0.4, pz * 0.4 + 23, 2);
	const part = (c: 0 | 1 | 2) => {
		const grass = LAWN[c] * tone * (1 - dry) + LAWN_STRAW[c] * dry;
		return LAWN_APRON[c] + (grass - LAWN_APRON[c]) * k;
	};
	return [part(0), part(1), part(2)] as Color;
}

function createParks(ctx: SketchContext, surfaces: Surfaces, maps?: GroundMaps): void {
	const { materials } = ctx;
	const b = build();
	const turf = build();
	const walls = build();
	const material = shared(() => materials.standard({ vertexColors: true, roughness: 0.92 }));
	const seats: ParkSeat[] = [];
	const gravel: Color = [0.5, 0.45, 0.34];
	for (const plan of parkPlans()) {
		const { x, z, shape, walk, branch, spur, gazebo } = plan;
		// An uneven lawn, and a gravel walk that winds around it with a branch to the gazebo. Every
		// layer follows the ground that it crosses, so the park meets the hillside at its rim. The lawn
		// fades into its darker apron over its last half metre, so its outline does not read as a line.
		patch(
			turf,
			x,
			z,
			(a) => shape(a) + APRON_REACH,
			LAWN_APRON,
			PARK_BASE + APRON_LIFT,
			groundHeight,
			64,
			12,
		);
		patch(turf, x, z, shape, (px, pz) => lawnColor(plan, px, pz), 0, lawnHeight, 144, 40);
		ribbon(
			b,
			walk,
			() => WALK_STRIP,
			() => gravel,
			PARK_BASE + WALK_LIFT,
			8,
		);
		ribbon(
			b,
			branch,
			() => BRANCH_STRIP,
			() => gravel,
			PARK_BASE + BRANCH_LIFT,
			8,
		);
		ribbon(
			b,
			spur,
			() => SPUR_STRIP,
			() => gravel,
			PARK_BASE + WALK_LIFT,
			8,
		);
		const hall = pavilion();
		const place = [gazebo.x, gazebo.y, gazebo.z] as [number, number, number];
		for (const [part, plain, scan, look] of [
			[hall.stone, surfaces.ashlar, 'limestone', { hue: 0.5, drift: 0.7 }],
			[hall.roof, surfaces.tile, 'tile', { color: '#c98a68', hue: 0.75, drift: 0.7, relief: 1.2 }],
			[hall.timber, material, 'boards', { tile: 1.2 }],
		] as const)
			surfaces.later(
				surfaces.once(() => finish(part), {
					material: plain,
					position: place,
					castShadows: true,
					receiveShadows: true,
				}),
				scan,
				look,
			);
		seats.push(...plan.seats);
		for (const { a, b: c } of plan.wall) wallStretch(walls, a, c, 0.7, [0.9, 0.86, 0.78]);
	}
	surfaces.later(
		surfaces.once(() => finish(b), {
			material,
			receiveShadows: true,
		}),
		'soil',
		{ crumble: 0.7, loose: 0.28, dust: false, drift: 0.6, hue: 0.12, stones: 0.022, tile: 1.4 },
	);
	surfaces.once(() => finish(turf), {
		material: (maps && lawnSurface(ctx, maps)) ?? material,
		receiveShadows: true,
	});
	surfaces.later(
		surfaces.once(() => finish(walls), {
			material: surfaces.rubble,
			castShadows: true,
			receiveShadows: true,
		}),
		'rubble',
		{ ...WALL_STONE, climb: 0 },
	);
	const benches = build();
	for (const seat of seats) standIn(benches, bench(), seat);
	surfaces.later(
		surfaces.once(() => finish(benches), {
			material,
			castShadows: true,
			receiveShadows: true,
		}),
		'boards',
		{ unwrapped: 1, planks: 12, hue: 0.45, drift: 0.5, color: '#c9b79c' },
	);
}

/** The keeps on the hilltops: each stands on the crest, at the middle of its village. */
function createKeeps(surfaces: Surfaces): Form[] {
	const walk = courtWalkMeshes();
	for (const [stone, name, castShadows] of [
		[stairsMesh(), 'flags', false],
		[walk.paving, 'flags', true],
		[walk.face, 'rubble', true],
	] as const)
		surfaces.later(
			surfaces.once(() => finish(stone), {
				material: surfaces.rubble,
				castShadows,
				receiveShadows: true,
			}),
			name,
			WALL_STONE,
		);
	return KEEPS.map(([x, z, y]) =>
		surfaces.once(() => finish(keep()), {
			material: surfaces.rubble,
			position: [x, y, z],
			castShadows: true,
			receiveShadows: true,
		}),
	);
}

/** How far a boulder reaches from its middle at a scale of 1, in meters. */
const BOULDER_REACH = 1.5;
/** The soil that a boulder leaves free around a trunk, in meters. */
const TRUNK_SOIL = 0.6;

/** Tells whether a tree's trunk stands within a distance of a place, so that no tree grows out of a rock. */
export function nearTrunk(): (x: number, z: number, reach: number) => boolean {
	const side = 8;
	const cells = new Map<string, TreeSpot[]>();
	for (const spot of [...treeSpots(), ...fillSpots()]) {
		const key = `${Math.floor(spot.x / side)},${Math.floor(spot.z / side)}`;
		const list = cells.get(key);
		if (list) list.push(spot);
		else cells.set(key, [spot]);
	}
	return (x, z, reach) => {
		const room = reach + TRUNK_SOIL;
		for (let i = Math.floor((x - room) / side); i <= Math.floor((x + room) / side); i++)
			for (let j = Math.floor((z - room) / side); j <= Math.floor((z + room) / side); j++)
				for (const spot of cells.get(`${i},${j}`) ?? [])
					if (hypot(x - spot.x, z - spot.z) < room) return true;
		return false;
	};
}

/** One boulder of the coast: its place on the ground, its turn and its scale along each axis. */
interface CoastRock {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly scale: number;
	readonly turn: number;
	readonly scales: readonly [number, number, number];
}

/** The places of the coast's boulders, in several sizes, tumbled below the cliffs and offshore. */
export function coastRocks(): CoastRock[] {
	const next = random(1009);
	const heaps: { x: number; y: number; z: number; scale: number }[] = [];
	for (let k = 0; k < 260000 && heaps.length < 6000; k++) {
		const x = (next() * 2 - 1) * 800;
		const z = (next() * 2 - 1) * 560;
		const d = inland(x, z);
		if (d > 8 || d < -16) continue;
		if (hypot(x - BAY.x, z - BAY.z) < BAY.radius + 30) {
			const a = Math.atan2(z - BAY.z, x - BAY.x);
			const t = ((BAY.from - a + Math.PI * 4) % (Math.PI * 2)) / -BAY.sweep;
			if (t < 1.03) continue;
		}
		if (hypot((x - HARBOUR.x) / (HARBOUR.rx + 30), (z - HARBOUR.z) / (HARBOUR.rz + 22)) < 1)
			continue;
		// Rocks lie in heaps along the coast, with stretches of smaller stones between them.
		const heap = noise.fbm2(x * 0.03 + 8, z * 0.03, 2) > -0.04;
		if (!heap && next() > 0.3) continue;
		const size = next();
		heaps.push({
			x,
			y: groundHeight(x, z),
			z,
			scale: heap
				? size < 0.5
					? 0.8 + size * 2
					: size < 0.85
						? 1.8 + size * 2
						: 3.5 + size * 3
				: 0.4 + size * 0.7,
		});
	}
	// Each rock is flattened and stretched its own way, so the coast shows ledges and not beads.
	const shaped = heaps.map((rock) => ({
		...rock,
		turn: next() * 6.3,
		scales: [
			rock.scale * (0.9 + next() * 0.9),
			rock.scale * (0.45 + next() * 0.5),
			rock.scale * (0.8 + next() * 0.7),
		] as const,
	}));
	const rooted = nearTrunk();
	return shaped.filter(
		({ x, z, scales }) => !rooted(x, z, Math.max(scales[0], scales[2]) * BOULDER_REACH),
	);
}

/** Stands the rocks of the coast, the crowns' knobs and the cuts: angular boulders in one batch. */
function createRocks(ctx: SketchContext, surfaces: Surfaces): Form {
	const rocks = coastRocks();
	const loose = [...knobPlan().rocks, ...cutStones()];
	const batch = surfaces.stand(() => finish(boulder()), rocks.length + loose.length, {
		material: () => wetRock(ctx),
		layers: INTERIOR_LAYER,
		castShadows: true,
		receiveShadows: true,
	});
	rocks.forEach((rock, k) => {
		row(batch, k, rock.x, Math.max(rock.y, -1.4) + rock.scale * 0.1, rock.z, rock.turn);
		batch.scales.set(rock.scales, k * 3);
	});
	loose.forEach((stone, n) => {
		const k = rocks.length + n;
		row(batch, k, stone.x, stone.y, stone.z, stone.turn, undefined, stone.scale);
		batch.scales.set(
			stone.shape.map((side) => side * stone.scale),
			k * 3,
		);
	});
	return batch;
}

/** The slope from which a bank is a cut of bare rock, as rise over run. */
const CUT_SLOPE = 1.25;
/** The distance between the places that may bear a block of rock on a cut, in meters. */
const CUT_STEP = 2.6;
/** The least and the most scale of a block. */
const CUT_SIZES = [0.45, 1.5] as const;
/** How far into the ground a stone's middle lies at least and at most, in its scale. */
const STONE_SUNK = [0.3, 1.1] as const;
/** The room that a block keeps to a road, a house and a wall, in meters. */
const CUT_ROOM = 1.5;
/** Half the length, the height and the depth of the broadest stone form, for a scale of 1, in meters. */
const STONE_HALF = [1.4, 0.95, 1.2] as const;
/** The directions from a stone's middle in which the check of its seat looks. */
const STONE_SIDES = Array.from({ length: 48 }, (_, k): readonly [number, number, number] => {
	const y = 1 - (2 * k + 1) / 48;
	const flat = Math.sqrt(1 - y * y);
	return [flat * Math.cos(k * 2.4), y, flat * Math.sin(k * 2.4)];
});

/**
 * How far the back of a stone stands out of the ground at worst, in meters: the half of its hull that
 * looks into the hill. A stone whose back is all inside gives a number under 0.
 */
export function stoneGap({ x, y, z, turn, scale, shape }: LooseStone): number {
	const [gx, gz] = groundRise(x, z);
	const length = Math.hypot(gx, 1, gz);
	const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
	let worst = Number.NEGATIVE_INFINITY;
	for (const [a, b, c] of STONE_SIDES) {
		const [u, up, v] = [
			a * STONE_HALF[0] * shape[0] * scale,
			b * STONE_HALF[1] * shape[1] * scale,
			c * STONE_HALF[2] * shape[2] * scale,
		];
		const [dx, dz] = [u * cos + v * sin, v * cos - u * sin];
		// The hull's points that look out of the hill are free to stand out of it.
		if ((up - gx * dx - gz * dz) / length > -0.1 * scale) continue;
		worst = Math.max(worst, y + up - drawnGround(x + dx, z + dz));
	}
	return worst;
}

/** The rise of the ground toward +x and toward +z at a place, over a step as long as a stone. */
const groundRise = (x: number, z: number): readonly [number, number] => [
	(drawnGround(x + 1, z) - drawnGround(x - 1, z)) / 2,
	(drawnGround(x, z + 1) - drawnGround(x, z - 1)) / 2,
];

/**
 * A stone pushed straight into the ground at a place until its whole back is inside, or nothing
 * where the ground gives it no seat.
 */
function seated(
	x: number,
	z: number,
	turn: number,
	scale: number,
	shape: LooseStone['shape'],
): LooseStone | undefined {
	const y = groundHeight(x, z);
	const [gx, gz] = groundRise(x, z);
	const length = Math.hypot(gx, 1, gz);
	for (let sunk = STONE_SUNK[0]; sunk <= STONE_SUNK[1]; sunk += 0.1) {
		const deep = (sunk * scale) / length;
		const stone = { x: x + gx * deep, y: y - deep, z: z + gz * deep, turn, scale, shape };
		if (stoneGap(stone) <= 0) return stone;
	}
	return undefined;
}

/** The blocks of rock that stand out of the steep cuts, in broken ledges with bare face between them. */
export function cutStones(): LooseStone[] {
	const stones: LooseStone[] = [];
	const walled = onRetainingWall();
	for (let i = -800; i < 800; i += CUT_STEP)
		for (let j = -560; j < 560; j += CUT_STEP) {
			const share = (salt: number) => placeShare(i, j, salt);
			const [x, z] = [i + CUT_STEP * share(181), j + CUT_STEP * share(182)];
			const y = groundHeight(x, z);
			if (y < 1.5 || slopeAt(x, z) < CUT_SLOPE) continue;
			// Ledges follow the height, broken along the face.
			const ledge = Math.sin(y * 1.9 + 3 * noise.fbm2(x * 0.06, z * 0.06, 2));
			if (ledge + 0.9 * noise.fbm2(x * 0.13 + 27, z * 0.13, 2) < 0.25) continue;
			const scale = CUT_SIZES[0] + (CUT_SIZES[1] - CUT_SIZES[0]) * share(183) ** 1.7;
			const room = CUT_ROOM + scale;
			if (roadEdge(x, z) < room || inPlot(x, z) || walled(x, z, room)) continue;
			// The rock skin by the roads has ledges of its own.
			if (bareness(x, z, walled) > 0) continue;
			const [gx, gz] = groundRise(x, z);
			const turn = Math.atan2(gx, gz) + 0.7 * (share(184) - 0.5);
			const shape = [
				0.85 + 0.25 * share(185),
				0.85 + 0.35 * share(186),
				0.85 + 0.2 * share(187),
			] as const;
			const stone = seated(x, z, turn, scale, shape);
			if (stone) stones.push(stone);
		}
	return stones;
}

/** The bare knob under the highest keep: the band of its cone that scrub and rock fill, in meters. */
const KNOB_NEAR = 12;
const KNOB_FAR = 30;
/** The clearance that a knob plant keeps from a stair's treads, in meters. */
const KNOB_STAIR_CLEAR = 3;
/** The least steepness of the cone that a knob plant takes, as rise over run. */
const KNOB_SLOPE = 0.35;
/** A place on the knob that takes a plant or a stone, with its own turn and size. */
interface KnobSpot {
	x: number;
	y: number;
	z: number;
	turn: number;
	scale: number;
}

/** A loose stone inland, with how it is flattened and stretched. */
interface LooseStone extends KnobSpot {
	shape: readonly [number, number, number];
}

/** The bare knob's loose stones, each with a shape of its own, and its bushes. */
interface KnobPlan {
	readonly rocks: readonly LooseStone[];
	readonly scrub: readonly KnobSpot[];
}
let knob: KnobPlan | undefined;
/** The bare knob's stones and bushes, which are placed at their first read. */
export const knobPlan = (): KnobPlan => (knob ??= placeKnob());

/**
 * Plants the bare knob under the highest keep, and buries the court wall's corners and foot in stone.
 * The scrub and the rocks keep off the court, the stair through the knob, and the ground too flat to
 * be the cone, so they read as grown on its slope.
 */
function placeKnob(): KnobPlan {
	const [kx, kz] = KEEPS[0] as readonly [number, number, number];
	// The climb through the knob keeps clear of plants.
	const climb: { x: number; z: number }[] = [];
	for (const stair of STAIRS)
		for (const p of stairTreads(stair))
			if (hypot(p.x - kx, p.z - kz) < KNOB_FAR) climb.push({ x: p.x, z: p.z });
	const onClimb = (x: number, z: number) =>
		climb.some((p) => hypot(p.x - x, p.z - z) < KNOB_STAIR_CLEAR);
	const fits = (x: number, z: number) => {
		const r = hypot(x - kx, z - kz);
		return (
			r >= KNOB_NEAR &&
			r < KNOB_FAR &&
			!(Math.abs(x - kx) < 12.4 && Math.abs(z - kz) < 12.4) &&
			roadEdge(x, z) > 1 &&
			!onClimb(x, z) &&
			slopeAt(x, z) > KNOB_SLOPE
		);
	};
	// Stones break in patches across the cone, so the scatter reads as outcrops and not as gravel.
	const patchy = (x: number, z: number, least: number) =>
		noise.fbm2(x * 0.09 + 11, z * 0.09 - 4, 2) > least;
	const rock = random(731);
	const scrubNext = random(947);
	const rocks: LooseStone[] = [];
	const scrub: KnobSpot[] = [];
	const addRock = (x: number, z: number, scale: number) => {
		const turn = rock() * 6.3;
		// Each stone is flattened and stretched its own way, so a heap shows ledges and not beads.
		const shape = [0.8 + rock() * 0.35, 0.68 + rock() * 0.32, 0.78 + rock() * 0.35] as const;
		const stone = seated(x, z, turn, scale, shape);
		if (stone) rocks.push(stone);
	};
	const addScrub = (x: number, z: number, y: number, scale: number) => {
		scrub.push({
			x,
			y: y - scale * 0.08,
			z,
			turn: scrubNext() * 6.3,
			scale,
		});
	};
	/**
	 * Heaps stone and bushes over a point of the wall's foot. The wall's base meets the bank in a
	 * sharp line, so the heaps take that line into the slope, largest at the wall and smaller down
	 * the bank.
	 */
	const bury = (x: number, z: number, reach: number, stones: number, bushes: number) => {
		for (let k = 0; k < stones; k++) {
			const a = rock() * 6.3;
			const r = Math.sqrt(rock()) * reach;
			const at = [x + Math.cos(a) * r, z + Math.sin(a) * r] as const;
			const scale = 1.05 + rock() * 1.5 - (r / reach) * 0.6;
			addRock(at[0], at[1], scale);
		}
		for (let k = 0; k < bushes; k++) {
			const a = scrubNext() * 6.3;
			const r = 0.4 + scrubNext() * reach * 1.2;
			const at = [x + Math.cos(a) * r, z + Math.sin(a) * r] as const;
			addScrub(at[0], at[1], groundHeight(at[0], at[1]), 1 + scrubNext() * 1.2);
		}
	};
	// The court's outer corners, where its walls meet the falling bank.
	for (const [cx, cz] of [
		[-11, -11],
		[11, -11],
		[-11, 11],
		[11, 11],
	] as const)
		bury(kx + cx, kz + cz, 3, 8, 6);
	// Along each wall's outer foot, a low line of loose stone ties the wall into the bank. The
	// court's front is open, so no run crosses the tower's gate.
	const feet: readonly {
		from: readonly [number, number];
		to: readonly [number, number];
		out: readonly [number, number];
	}[] = [
		{ from: [-10.5, -11], to: [10.5, -11], out: [0, -1] },
		{ from: [-11, -10.5], to: [-11, 10.5], out: [-1, 0] },
		{ from: [11, -10.5], to: [11, 10.5], out: [1, 0] },
	];
	for (const { from, to, out } of feet) {
		const length = hypot(to[0] - from[0], to[1] - from[1]);
		for (let s = 0; s <= length; s += 2.4) {
			const t = s / length;
			const off = 0.4 + rock() * 0.8;
			const x = kx + from[0] + (to[0] - from[0]) * t + out[0] * off;
			const z = kz + from[1] + (to[1] - from[1]) * t + out[1] * off;
			addRock(x, z, 0.5 + rock() * 0.8);
			if (rock() > 0.45) {
				const bx = kx + from[0] + (to[0] - from[0]) * t + out[0] * (off + 0.8);
				const bz = kz + from[1] + (to[1] - from[1]) * t + out[1] * (off + 0.8);
				addScrub(bx, bz, groundHeight(bx, bz), 0.5 + scrubNext() * 0.5);
			}
		}
	}
	// Loose stone and scrub across the cone, in clumps, so the slope reads as patches of growth
	// with bare ground between them.
	for (let attempt = 0; attempt < 600 && rocks.length < 190; attempt++) {
		const a = rock() * Math.PI * 2;
		const r = KNOB_NEAR + Math.sqrt(rock()) * (KNOB_FAR - KNOB_NEAR);
		const cx = kx + Math.cos(a) * r;
		const cz = kz + Math.sin(a) * r;
		if (!fits(cx, cz) || !patchy(cx, cz, -0.1)) continue;
		for (let k = 0, n = 4 + Math.floor(rock() * 6); k < n; k++) {
			const b = rock() * 6.3;
			const d = Math.sqrt(rock()) * 3;
			const x = cx + Math.cos(b) * d;
			const z = cz + Math.sin(b) * d;
			if (!fits(x, z)) continue;
			addRock(x, z, 0.4 + rock() * 1);
		}
	}
	for (let attempt = 0; attempt < 600 && scrub.length < 620; attempt++) {
		const a = scrubNext() * Math.PI * 2;
		const r = KNOB_NEAR + Math.sqrt(scrubNext()) * (KNOB_FAR - KNOB_NEAR);
		const cx = kx + Math.cos(a) * r;
		const cz = kz + Math.sin(a) * r;
		if (!fits(cx, cz) || !patchy(cx, cz, -0.18)) continue;
		// A clump spreads down the slope, its bushes larger in the middle than at the edge.
		for (let k = 0, n = 7 + Math.floor(scrubNext() * 9); k < n; k++) {
			const b = scrubNext() * 6.3;
			const d = Math.sqrt(scrubNext()) * 3.6;
			const x = cx + Math.cos(b) * d;
			const z = cz + Math.sin(b) * d;
			if (!fits(x, z)) continue;
			addScrub(x, z, groundHeight(x, z), 1.3 + scrubNext() * 1.7 - (d / 3.6) * 0.5);
		}
	}
	return { rocks, scrub };
}

/** The town's night: the lamps' glass and the houses' windows light up, and lights follow the view. */
export interface TownNight {
	/**
	 * Switches the glass and the windows by the share of the town's lamps that are lit and the hour,
	 * and moves the pool of lights to the lamps nearest `eye`.
	 */
	update(eye: readonly [number, number, number], lamps: number, hours: number): void;
	/** How much of the lamps' full light burns now: 0 until the town switches them on. */
	readonly burn: number;
	/**
	 * Stands a light at every lamp whose light reaches the box, at its full light, for the bake of
	 * the bounce light. A page has only the lights nearest its camera.
	 */
	lightAll(min: readonly number[], max: readonly number[]): void;
	/** The light that a glowing surface of the town sends out at the lamps' full light, for the bake. */
	glow(material: Material | undefined): readonly [number, number, number] | undefined;
}

/** The warm light of the town's lamps, linear: their glass, their windows and the pools they cast. */
const LAMP_GLOW: readonly [number, number, number] = [1.0, 0.7, 0.36];
/** The light of a lit room behind its window, at the lamps' full power. */
const ROOM_GLOW = 0.5;
/**
 * The mean light that a lit window sends out for a room's light of 1: the mean of the window glass's
 * own shader over its warmth, its strength, its curtains and its frame.
 */
const LIT_WINDOW = [0.228, 0.11, 0.042] as const;
/**
 * How far around a lamp the bake lets its light through, in meters: the lantern and its post. On the
 * screen they shade only the spot light of the lamps nearest the camera, a quarter of their light.
 */
export const LANTERN_REACH = 0.6;
/** The share of the lamps' light from which the town switches them on, which the sunset brings. */
const LAMPS_LIT = 0.32;
/** The hour that parts the evening's windows from the morning's. */
const NOON = 12;
/** The hour at which most of the town goes to bed. */
const BEDTIME = 23;
/** The share of the windows that are lit in the evening, and after bedtime. */
const EVENING_WINDOWS = 0.55;
const LATE_WINDOWS = 0.36;

/**
 * The share of the town's windows that are lit: most of them from sunset until bedtime, about a third
 * until the morning, and none while the town's lamps are out.
 */
export function windowsLit(lit: boolean, hours: number): number {
	if (!lit) return 0;
	const h = ((hours % 24) + 24) % 24;
	return h > NOON && h < BEDTIME ? EVENING_WINDOWS : LATE_WINDOWS;
}

/** The point lights that follow the view, the range of each in meters, and one's candela at most. */
const POOL_COUNT = 32;
const POOL_RANGE = 12;
const POOL_CANDELA = 45;
/** How high a lamp's light stands over its foot, in meters. */
const LAMP_HEIGHT = 3.8;
/**
 * The ratio of a shadowed lamp's spot light to its point fill. The spot takes 0.35 / 1.35 of the
 * lamp's light, about 25.9%, and the fill keeps 1 / 1.35, about 74.1%, so the two lights together
 * give the lamp's light as it was and the night keeps its look.
 */
const SHADOWED_SPOT_RATIO = 0.35;
/** The soft edge's angle across the lamp's glowing globe, in radians. */
const SHADOWED_ANGLE = 0.08;
/** How far the camera may move, in meters, before the pool takes the lamps nearest it again. */
const POOL_STEP = 4;

/** The glass of a street lamp's lantern, as a mesh of its own so that it can glow. */
function lanternGlass({ low, high, from, to }: LanternShape): Build {
	const b = build();
	for (const [x, z] of [
		[0, 1],
		[1, 0],
		[0, -1],
		[-1, 0],
	] as const) {
		// The pane's own way across runs to the right for an eye outside it.
		const corner = (half: number, side: number, y: number) =>
			[(x + z * side) * half, y, (z - x * side) * half] as const;
		quad(
			b,
			corner(low, -1, from),
			corner(low, 1, from),
			corner(high, 1, to),
			corner(high, -1, to),
			[1, 1, 1],
		);
		b.uvs.splice(-8, 8, 0, 0, 1, 0, 1, 1, 0, 1);
	}
	return b;
}

/** A lantern's glass: half its width at its foot and at its top, and the heights of both, in meters. */
interface LanternShape {
	readonly low: number;
	readonly high: number;
	readonly from: number;
	readonly to: number;
}

/** The code-built lanterns' glass, and the scanned street lamp's, which widens toward its top. */
const BOX_LANTERN: LanternShape = { low: 0.184, high: 0.184, from: 3.6, to: 4.1 };
const SCANNED_LANTERN: LanternShape = { low: 0.107, high: 0.201, from: 3.61, to: 4.04 };

/** The switches of the town's night, which each part of the town adds to as it builds. */
interface Nightwork {
	/** The lamp glass's material, which the night switches on. */
	readonly headMaterial: LampGlass;
	/** Adds a lamp's foot to the pool's list, with its share of a street lamp's light. */
	lamp(x: number, y: number, z: number, share: number): void;
	/** Takes a batch of glowing glass as one of the town's own. */
	head(batch: InstanceBatch): void;
	/** Takes the windows' glass, whose rooms light up with the hour. */
	windows(glass: WindowGlass): void;
}

/** What a caller may ask of the town, such as a cost run with a smaller pool of lights. */
export interface TownOptions {
	/**
	 * The point lights that follow the view, from 0 to 48. Left out, the town takes its own count.
	 * A cost run compares counts; 0 keeps the lamp glass and the windows, with no pooled light.
	 */
	readonly lights?: number;
	/**
	 * The residency group and upload order of the models that settle the town after the first
	 * frame. Left out, they load in the first view.
	 */
	readonly load?: LoadGltfOptions;
	/** The ground, whose grass and earth climb the foot of the town's walls. */
	readonly ground?: TerrainGround;
	/** The town's effects that the scene asks for, all of them by default. */
	readonly parts?: Pick<IslandParts, 'hexTiling' | 'masks' | 'shadowedLamps'>;
	/** The island's wind, which moves the parasols' cloth. */
	readonly wind: Wind;
	/** Waits between the town's parts, from the largest to the smallest. The default stands them at once. */
	readonly pace?: Pace;
}

/** The meters round the town's middle that the picture of its ground covers, and its samples. */
const PICTURE_SIZE = 280;
const PICTURE_SAMPLES = 512;
/** How far under the paving the picture lays the ground, in meters, so no grass climbs a wall there. */
const UNDER_PAVING = 6;

/**
 * The picture of the town's ground for the walls that stand in it. Under the roads, the square and
 * the harbor it lies far below the paving.
 */
function townGround(ctx: SketchContext, ground: TerrainGround): GroundPicture {
	const floor = squareFloor();
	const paved = (x: number, z: number) =>
		roadEdge(x, z) < 0.6 ||
		harbourShare(x, z) > 0.05 ||
		(Math.abs(x - floor.x) < floor.halfX + 0.3 && Math.abs(z - floor.z) < floor.halfZ + 0.3);
	return groundPicture(ctx, {
		...ground,
		height: (x, z) => ground.height(x, z) - (paved(x, z) ? UNDER_PAVING : 0),
		center: [TOWN.x, TOWN.z],
		size: PICTURE_SIZE,
		resolution: PICTURE_SAMPLES,
	});
}

/** The town's night, made before the town draws, so the first frame's lamps can glow. */
function createTownNight(
	ctx: SketchContext,
	count: number,
	shadowedLamps: IslandParts['shadowedLamps'],
): TownNight & Nightwork {
	const pool = Math.min(48, Math.max(0, Math.floor(count)));
	const { scene } = ctx;
	const headMaterial = lampGlass(ctx);
	const heads: InstanceBatch[] = [];
	let panes: WindowGlass | undefined;
	const places: { x: number; y: number; z: number; share: number }[] = [];
	// The lamps share one pattern, so the whole pool takes one of the engine's places for them.
	const { pattern } = lanternLight();
	const lights = Array.from({ length: pool }, () =>
		scene.createPointLight({
			color: [...LAMP_GLOW],
			intensity: 0,
			range: POOL_RANGE,
			castShadows: false,
			map: pattern,
		}),
	);
	// A preset can change after the start, so the lamps stand for the most that any preset draws.
	const most = Math.min(Math.max(...Object.values(shadowedLamps)), pool);
	const shadowed = Array.from({ length: most }, () =>
		scene.createSpotLight({
			color: [...LAMP_GLOW],
			intensity: 0,
			range: POOL_RANGE,
			// The cone holds the whole ground pool, so the spot and the point fill together give
			// the lamp's light as one point light did.
			angle: 1.5,
			penumbra: 0.05,
			castShadows: true,
			shadow: { angularSize: SHADOWED_ANGLE },
		}),
	);
	/** The lamps that the pool holds, from the nearest on. */
	let held: typeof places = [];
	let burn = 0;
	/**
	 * What the bake counts of the town's glass. A window sends out its room's light by the share of
	 * them that are lit in the evening. A lamp's glass sends none, since the lamp's own light holds it.
	 */
	const rooms = LIT_WINDOW.map((c) => c * ROOM_GLOW * EVENING_WINDOWS) as unknown as readonly [
		number,
		number,
		number,
	];
	const none = [0, 0, 0] as const;
	let at: [number, number, number] | undefined;
	const take = (eye: readonly [number, number, number]): void => {
		const away = (p: (typeof places)[number]) =>
			(p.x - eye[0]) ** 2 + (p.y - eye[1]) ** 2 + (p.z - eye[2]) ** 2;
		held = [...places].sort((a, b) => away(a) - away(b)).slice(0, lights.length);
	};
	return {
		headMaterial,
		lamp(x, y, z, share) {
			places.push({ x, y, z, share });
		},
		head(batch) {
			heads.push(batch);
		},
		windows(glass) {
			panes = glass;
		},
		update(eye, lamps, hours) {
			const lit = lamps >= LAMPS_LIT;
			burn = lit ? lamps : 0;
			headMaterial.setUniform('glow', lit ? 1 : 0);
			for (const batch of heads) batch.setActiveCount(lit ? batch.count : 0);
			panes?.setUniform('lit', windowsLit(lit, hours));
			panes?.setUniform('glow', lit ? ROOM_GLOW * lamps : 0);
			if (!lit) {
				for (const light of lights) light.setVisible(false);
				for (const light of shadowed) light.setVisible(false);
				return;
			}
			if (!at || Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) > POOL_STEP) {
				take(eye);
				at = [eye[0], eye[1], eye[2]];
			}
			const casting = Math.min(shadowed.length, shadowedLamps[ctx.quality.preset]);
			for (let i = 0; i < lights.length; i++) {
				const light = lights[i] as PointLight;
				const place = held[i];
				if (!place) {
					light.setVisible(false);
					continue;
				}
				light.setVisible(true);
				light.setPosition(place.x, place.y + LAMP_HEIGHT, place.z);
				// A shadowed lamp's point fill keeps the rest of the lamp's light after its
				// spot's share, so the pair lights the street as one lamp did.
				const fill = i < casting ? 1 / (1 + SHADOWED_SPOT_RATIO) : 1;
				light.setIntensity(POOL_CANDELA * lamps * place.share * fill);
			}
			for (let i = 0; i < shadowed.length; i++) {
				const light = shadowed[i] as SpotLight;
				const place = i < casting ? held[i] : undefined;
				if (!place) {
					light.setVisible(false);
					continue;
				}
				light.setVisible(true);
				light.setPosition(place.x, place.y + LAMP_HEIGHT, place.z);
				light.setIntensity(
					(POOL_CANDELA * lamps * place.share * SHADOWED_SPOT_RATIO) / (1 + SHADOWED_SPOT_RATIO),
				);
			}
		},
		get burn() {
			return burn;
		},
		lightAll(min, max) {
			// The lights that follow the camera would count their lamps twice.
			for (const light of [...lights, ...shadowed]) light.setVisible(false);
			for (const { x, y, z, share } of places) {
				const position: [number, number, number] = [x, y + LAMP_HEIGHT, z];
				if (
					position.some(
						(v, k) => v < (min[k] as number) - POOL_RANGE || v > (max[k] as number) + POOL_RANGE,
					)
				)
					continue;
				scene.createPointLight({
					position,
					color: [...LAMP_GLOW],
					intensity: POOL_CANDELA * share,
					range: POOL_RANGE,
					castShadows: false,
				});
			}
		},
		glow(material) {
			if (material === undefined) return undefined;
			if (material === panes) return rooms;
			return material === headMaterial ? none : undefined;
		},
	};
}

/** The share of a street lamp's light that a lantern on a wall casts. */
const WALL_LAMP_SHARE = 0.55;

/** Stands the glowing glass of each lamp, and gives it to the night. */
function standGlow(
	{ scene, geometry }: SketchContext,
	night: Nightwork,
	places: readonly { x: number; y: number; z: number; yaw?: number }[],
	shape: LanternShape,
): InstanceBatch {
	const glass = geometry.fromArrays(finish(lanternGlass(shape)));
	const heads = scene.createInstances(glass, places.length, { material: night.headMaterial });
	places.forEach((p, k) => {
		row(heads, k, p.x, p.y, p.z, p.yaw ?? 0);
	});
	heads.markDirty();
	heads.setActiveCount(0);
	night.head(heads);
	return heads;
}

/** Gives the light of each lamp to the night. */
function lightLamps(
	night: Nightwork,
	places: readonly {
		x: number;
		y: number;
		z: number;
		yaw?: number;
		out?: readonly [number, number];
	}[],
): void {
	for (const p of places) {
		// A lamp on a wall lights it more weakly and from farther out, so the light falls off softly
		// over the whole front and no burnt spot shows behind the glass.
		if (p.out) night.lamp(p.x + p.out[0], p.y, p.z + p.out[1], WALL_LAMP_SHARE);
		else night.lamp(p.x, p.y, p.z, 1);
	}
}

/** How far a street lamp stands outside every road's edge, in meters: on its own road's shoulder. */
const LAMP_ROAD_CLEAR = 0.2;
/** The road points between two lamps, in the town's streets and on the open road. */
const LAMP_STEP = { town: 14, open: 10 } as const;

/** Where the street lamps stand: along the town's streets, along the open roads and around the square. */
export function streetLampPlaces(): { x: number; y: number; z: number; yaw: number }[] {
	const places: { x: number; y: number; z: number; yaw: number }[] = [];
	for (const { points, half } of ROADS) {
		if (half < LANE) continue;
		let since = 0;
		for (let k = 1; k < points.length; k++) {
			const p = points[k] as RoadPoint;
			const q = points[k - 1] as RoadPoint;
			const inTown = townShare(p.x, p.z) >= 0.5 && hypot(p.x - TOWN.x, p.z - TOWN.z) <= 260;
			if (++since < (inTown ? LAMP_STEP.town : LAMP_STEP.open)) continue;
			since = 0;
			const length = hypot(p.x - q.x, p.z - q.z) || 1;
			const x = p.x - ((p.z - q.z) / length) * (half + 0.5);
			const z = p.z + ((p.x - q.x) / length) * (half + 0.5);
			// A lamp at a junction or a bend may fall on the next road, which it would block.
			if (roadEdge(x, z) < LAMP_ROAD_CLEAR) continue;
			// A lamp stands on the drawn shoulder, whose surface sits below the road's own line over
			// the cut ground, rather than on that cut ground.
			places.push({ x, y: p.y + ROAD_LIFT - 0.05, z, yaw: Math.atan2(p.x - q.x, p.z - q.z) });
		}
	}
	const { x, z, hx, hz } = SQUARE;
	for (const [dx, dz] of [
		// These stand clear of the shade trees, so no lamp burns inside a crown.
		[-0.93, -0.85],
		[0.93, -0.85],
		[-0.93, 0.2],
		[0.93, 0.2],
		[-0.3, 0.95],
		[0.3, 0.95],
	] as const) {
		const [lx, lz] = [x + dx * hx, z + dz * hz];
		places.push({ x: lx, y: squarePavingHeight(lx, lz), z: lz, yaw: 0 });
	}
	return places;
}

/**
 * Where the church's lantern hangs from its door, sideways, over the paving and out from the wall, and how
 * much farther out its light stands.
 */
const CHURCH_LANTERN = { x: 2.6, y: 0.4, z: 0.53, out: 1.9 } as const;

/** The house kind with a balcony over its door, as `kit.ts` numbers it. */
const BALCONY_HOUSE = 7;
/**
 * Where a house's lantern hangs from its door, sideways, over the ground and out from the wall, and how
 * much farther out its light stands.
 */
const HOUSE_LANTERN = { x: -2.35, y: -0.95, z: 0.44, out: 2.1 } as const;

/** The places of every lamp on a post: the streets', the square's and the parks'. */
const lampPosts = () => [
	...streetLampPlaces(),
	...parkPlans().flatMap(({ lamps }) => lamps.map((lamp) => ({ ...lamp, yaw: 0 }))),
];

/** The lanterns at the doors of the town's balcony houses, whose tall fronts no street lamp reaches. */
function houseLanterns() {
	return LOTS.filter(
		(lot) =>
			lot.kind === BALCONY_HOUSE &&
			lot.garden < 0 &&
			hypot(lot.x - TOWN.x, lot.z - TOWN.z) < TOWN.radius,
	).map((lot) => {
		const door = doorOf(lot);
		const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		return {
			x: door.x + cos * HOUSE_LANTERN.x + sin * HOUSE_LANTERN.z,
			y: lot.y + HOUSE_LANTERN.y,
			z: door.z - sin * HOUSE_LANTERN.x + cos * HOUSE_LANTERN.z,
			yaw: lot.yaw,
			out: [sin * HOUSE_LANTERN.out, cos * HOUSE_LANTERN.out] as const,
		};
	});
}

function createLamps(
	ctx: SketchContext,
	surfaces: Surfaces,
	night: Nightwork,
): { posts: Form; glow: () => void } {
	const { materials } = ctx;
	const places = lampPosts();
	const lamps = surfaces.stand(() => finish(streetLamp()), places.length, {
		material: () => materials.standard({ vertexColors: true, roughness: 0.6 }),
		castShadows: true,
	});
	places.forEach((p, k) => {
		row(lamps, k, p.x, p.y, p.z, p.yaw);
	});
	// One lantern hangs beside the church's door and lights its steps.
	const church = {
		x: CHURCH_AT.x + CHURCH_DOOR.x + CHURCH_LANTERN.x,
		y: groundHeight(SQUARE.x, SQUARE.z) + CHURCH_LANTERN.y,
		z: CHURCH_AT.z + CHURCH_DOOR.z + CHURCH_LANTERN.z,
		yaw: 0,
		out: [0, CHURCH_LANTERN.out] as const,
	};
	const lanterns = [church, ...houseLanterns()];
	const iron = surfaces.stand(() => finish(wallLantern()), lanterns.length, {
		material: () => materials.standard({ vertexColors: true, roughness: 0.6 }),
		castShadows: true,
	});
	lanterns.forEach((p, k) => {
		row(iron, k, p.x, p.y, p.z, p.yaw);
	});
	lightLamps(night, lanterns);
	lightLamps(night, places);
	standGlow(ctx, night, lanterns, BOX_LANTERN);
	return { posts: lamps, glow: () => standGlow(ctx, night, places, BOX_LANTERN) };
}

/** The town that the plan places, drawn in its code-built kit until its model files land. */
export interface Town {
	/**
	 * Downloads the landmark, house and prop models and stands them in the kit's place, and resolves
	 * with the town's night once they stand. A file that fails leaves its kit standing, and the
	 * answer carries the first such failure. The first call starts the downloads, and every call
	 * answers the same promise.
	 */
	settle(): Promise<SettledTown>;
	/** Moves the fountain's water and the parasols' cloth to a time in seconds. */
	update(time: number): void;
}

/** The town once its model files have ended their loads. */
export interface SettledTown {
	readonly night: TownNight;
	/** The first error that left a part of the town in its code-built form, if any did. */
	readonly failure: unknown;
}

/** The town's model files, which a page that waits for the town downloads ahead of their loads. */
export const TOWN_FILES: readonly string[] = [
	TOWN_MODEL,
	HOUSES_MODEL,
	PROPS_MODEL,
	OBJECTS_MODEL,
	CLIFFS_MODEL,
	...SCAN_FILES,
];

/** The baked surface masks of the props' weathered teak, from `assets masks` on the props model. */
const WOOD_MASK = new URL('./masks/props-teak-masks.png', import.meta.url).href;

/** The distance from the eye to which the walls' loose stones draw, in meters. */
const STONES_REACH = 130;
/** How far a stone's plain far form stands off its full one, for a stone a meter long, in meters. */
const STONE_ERROR = 0.05;

/** Lays the loose stones of the dry stone walls, and the mortar under their caps. */
function createWallStones(
	{ scene, geometry }: SketchContext,
	stones: readonly WallStone[],
	stone: Material,
	bed: Material,
): void {
	const turn = quat.create();
	const lay = (laid: readonly WallStone[], mesh: MeshGeometry, material: Material) => {
		if (laid.length === 0) return;
		const batch = scene.createInstances(mesh, laid.length, {
			material,
			colors: true,
			castShadows: false,
			receiveShadows: true,
		});
		for (const [k, { x, y, z, yaw, lean, sides }] of laid.entries()) {
			row(batch, k, x, y, z, yaw);
			batch.rotations.set(quat.fromEuler(turn, 0, yaw, lean), k * 4);
			batch.scales.set(sides, k * 3);
		}
		batch.markDirty();
		batch.setDrawRange(0, STONES_REACH);
	};
	for (let form = 0; form < STONE_FORMS; form++) {
		const hewn = (parts: number) =>
			geometry.fromArrays(finish(hewnBlock(parts, form, RETAINING_STONE)));
		const near = hewn(4);
		near.setLevels([{ mesh: hewn(1), error: STONE_ERROR }]);
		lay(
			stones.filter((one) => one.form === form),
			near,
			stone,
		);
	}
	// Mortar lies in plain blocks, whose even faces carry the scan without a smear.
	const block = build();
	box(block, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5, MORTAR);
	lay(stones.filter(isCap).map(mortarBed), geometry.fromArrays(finish(block)), bed);
}

/** Draws everything that the town plan places, apart from its trees. */
export function createTown(ctx: SketchContext, options: TownOptions): Town {
	const { materials } = ctx;
	const parts = options.parts ?? partsOf();
	const hexTiled = parts.hexTiling;
	const waiting: Parameters<Surfaces['later']>[] = [];
	const forms: Form[] = [];
	const stand: Surfaces['stand'] = (mesh, count, options) => {
		const form = new Form(mesh, count, options);
		forms.push(form);
		return form;
	};
	const surfaces: Surfaces = {
		stand,
		once: (mesh, { position = [0, 0, 0], ...options }) => {
			const form = stand(mesh, 1, options);
			form.positions.set(position);
			return form;
		},
		later: (...dressing) => waiting.push(dressing),
		plaster: shared(() =>
			hexByQuality(
				ctx,
				materials.standard({
					map: plasterMap(ctx),
					vertexColors: true,
					roughness: 1,
					specularIntensity: 0.2,
					hexTiling: true,
				}),
				hexTiled,
			),
		),
		rubble: shared(() =>
			hexByQuality(
				ctx,
				materials.standard({
					map: rubbleMap(ctx),
					vertexColors: true,
					roughness: 1,
					specularIntensity: 0.15,
					uvTransform: { repeat: [0.6, 0.6] },
					hexTiling: true,
				}),
				hexTiled,
			),
		),
		ashlar: shared(() =>
			hexByQuality(
				ctx,
				materials.standard({
					map: ashlarMap(ctx),
					vertexColors: true,
					roughness: 0.9,
					uvTransform: { repeat: [0.42, 0.42] },
					hexTiling: true,
				}),
				hexTiled,
			),
		),
		tile: shared(() =>
			hexByQuality(
				ctx,
				materials.standard({
					map: tileMap(ctx),
					vertexColors: true,
					roughness: 0.8,
					uvTransform: { repeat: [0.5, 0.5] },
					hexTiling: true,
				}),
				hexTiled,
			),
		),
	};
	const roads = roadMesh();
	const roadGrain = shared(() =>
		hexByQuality(
			ctx,
			materials.standard({
				map: roadGrainMap(ctx),
				vertexColors: true,
				roughness: 1,
				specularIntensity: 0.12,
				hexTiling: true,
			}),
			hexTiled,
		),
	);
	const onGround = { unwrapped: ROAD_GRAIN_TILE } as const;
	const plainRoad = shared(() =>
		materials.standard({
			vertexColors: true,
			roughness: 1,
			specularIntensity: 0.12,
		}),
	);
	surfaces.later(
		surfaces.once(() => finish(roads.tar), {
			material: plainRoad,
			receiveShadows: true,
			castShadows: false,
		}),
		'asphalt',
		{ crumble: 1, drift: 0.5, relief: 0.8 },
	);
	surfaces.later(
		surfaces.once(() => finish(footpathMesh()), {
			material: plainRoad,
			receiveShadows: true,
			castShadows: false,
		}),
		'soil',
		{ crumble: 0.8, loose: 0.3, dust: false, hue: 0.15, drift: 0.7, relief: 0.8, tile: 1.6 },
	);
	surfaces.later(
		surfaces.once(() => finish(townDirt()), {
			material: plainRoad,
			receiveShadows: true,
			castShadows: false,
		}),
		'soil',
		{ crumble: 0.75, loose: 0.45, dust: false, hue: 0.12, drift: 0.8, relief: 1.2, tile: 1.6 },
	);
	for (const [mesh, name, look] of [
		[roads.kerbs, 'flags', { ...onGround, drift: 0.4, hue: 0.7 }],
		[addBackfill(roads.verges), 'soil', { ...onGround, drift: 0.5, hue: 0.08 }],
	] as const)
		surfaces.later(
			surfaces.once(() => finish(onGroundUvs(mesh, ROAD_GRAIN_TILE)), {
				material: roadGrain,
				receiveShadows: true,
				castShadows: false,
			}),
			name,
			look,
		);
	const walls = stoneWalls();
	surfaces.later(
		surfaces.once(() => finish(buildGardenWalls(walls.mesh)), {
			material: surfaces.rubble,
			receiveShadows: true,
			castShadows: true,
		}),
		'rubble',
		WALL_STONE,
	);
	surfaces.later(
		surfaces.once(() => finish(quaysideMesh()), {
			material: plainRoad,
			receiveShadows: true,
			castShadows: true,
		}),
		'limestone',
		{ courses: 0.62, hue: 0.5, drift: 0.7 },
	);
	surfaces.once(() => finish(quayGear(underQuayLamp)), {
		material: () => materials.standard({ vertexColors: true, roughness: 0.9 }),
		receiveShadows: true,
		castShadows: true,
	});
	const houses = createHouses(surfaces);
	const square = createSquare(ctx, surfaces);
	const harbour = createHarbour(ctx, surfaces);
	const night = createTownNight(ctx, options.lights ?? POOL_COUNT, parts.shadowedLamps);
	const parasols = createBeach(ctx, surfaces);
	createGolf(ctx, surfaces, hexTiled);
	createParks(ctx, surfaces, options.ground?.maps);
	const keeps = createKeeps(surfaces);
	const coast = createRocks(ctx, surfaces);
	const lamps = createLamps(ctx, surfaces, night);
	const kit: KitLandmarks = {
		forms,
		wallTops: walls.tops,
		church: square.church,
		churchY: square.churchY,
		furniture: [...square.furniture, lamps.posts],
		standLampGlow: lamps.glow,
		lighthouse: harbour.lighthouse,
		lighthouseAt: harbour.at,
		keeps,
		houses,
		props: {
			sailboats: harbour.sailboats,
			skiffs: harbour.skiffs,
			stones: harbour.stones,
			rubble: harbour.rubble,
			parasols,
			coast,
		},
	};
	const sway = createSway(ctx, { wind: options.wind });
	let settled: Promise<SettledTown> | undefined;
	return {
		update(time) {
			square.fountain.update(time);
			sway.update();
		},
		settle: () =>
			(settled ??= settleLandmarks(ctx, kit, night, waiting, sway, options).then((failure) => ({
				night,
				failure,
			}))),
	};
}

/** What the code-built kit stands for each landmark until the models arrive. */
interface KitLandmarks {
	/** Every form of the kit, which stands at the end if no model replaced it. */
	readonly forms: readonly Form[];
	/** The tops of the walls, which take their loose stones once the scans land. */
	readonly wallTops: readonly (readonly WallTop[])[];
	readonly church: readonly Form[];
	readonly churchY: number;
	/** The square's tables and pots, and the street lamps, which the scanned objects replace. */
	readonly furniture: readonly Form[];
	/** Stands the glow of the street lamps' code-built lanterns. */
	readonly standLampGlow: () => void;
	readonly lighthouse: readonly Form[];
	readonly lighthouseAt: readonly [number, number, number];
	readonly keeps: readonly Form[];
	readonly houses: KitHouses;
	readonly props: {
		readonly sailboats: Form;
		readonly skiffs: Form;
		readonly stones: Form;
		readonly rubble: Form;
		readonly parasols: Form;
		readonly coast: Form;
	};
}

/**
 * The material of each landmark part that a scanned surface draws, by the part's name. The glazed
 * dome and the lamp room keep their file's own.
 */
function landmarkSurfaces(
	ctx: SketchContext,
	scans: TownScans,
	houses: HouseLook,
): (part: string) => Material | undefined {
	// The drum, the apse and the lighthouse are round, so their stone lies by the mesh's own
	// coordinates, whose unit covers a little over a meter. The church's steps are of it too, and the
	// ground beside a step is more stone, so no grass or earth climbs it.
	const dressed = townSurface(ctx, scans, 'limestone', {
		color: '#cfc4b0',
		hue: 0.6,
		drift: 0.5,
		unwrapped: 1.3,
		courses: 0.55,
	});
	const shaft = townSurface(ctx, scans, 'plaster', { unwrapped: 1.6, drift: 0.3 });
	const walls = townSurface(ctx, scans, 'plaster', {
		color: '#f7f5f3',
		foot: WALL_TILE,
		stains: 1,
		// The cornices of the aisles, the nave, the tower's middle and its top.
		ledges: [6.1, 10.6, 15.9, 21.5],
		climb: FOOT_CLIMB,
		relief: 1.4,
		drift: 0.35,
	});
	const keep = townSurface(ctx, scans, 'rubble', {
		hue: 0.6,
		color: '#c9b48f',
		drift: 0.8,
		foot: 3,
		stains: 1,
		// The court walls' top, the tower's two string courses and its battlements.
		ledges: [4.9, 8.9, 14.4, 20.6],
	});
	// Blue glazed tiles, whose gloss gives the dome its sharp sun.
	const dome = townSurface(ctx, scans, 'tile', {
		color: '#143a80',
		hue: 0,
		drift: 0.35,
		relief: 1.3,
		roughness: 0.42,
		tile: 1.9,
		unwrapped: 1,
	});
	// The landmarks' roofs carry no tone of their own, so this gives them the town's terracotta.
	const roof = townSurface(ctx, scans, 'tile', {
		color: '#c98a68',
		hue: 0.75,
		drift: 0.7,
		relief: 1.2,
	});
	return (part) => {
		if (part === 'keep-stone') return keep;
		if (part === 'keep-trim') return houses.trim;
		if (part.endsWith('-glass') && part !== 'lighthouse-glass') return houses.glass;
		if (part === 'lighthouse-walls') return shaft;
		if (part === 'church-dome') return dome;
		if (part.endsWith('-stone')) return dressed;
		if (part.endsWith('-walls')) return walls;
		if (part.endsWith('-roof')) return roof;
		return part.endsWith('-wood') ? houses.timber : undefined;
	};
}

/** The church door's place in the portal, from the church's own origin, and its size. */
const CHURCH_DOOR = { x: 0.07, y: 1.2, z: 12.14, size: 1.5 } as const;
/** The street lamp model's size, which brings its lantern to the height of the night's lamp heads. */
const LAMP_SIZE = 1.15;

/** Whether a street lamp stands within `reach` meters of a place on the harbour's walk. */
const underQuayLamp = (x: number, z: number, reach: number): boolean => {
	quayLamps ??= streetLampPlaces();
	return quayLamps.some((lamp) => hypot(lamp.x - x, lamp.z - z) < reach);
};
let quayLamps: ReturnType<typeof streetLampPlaces> | undefined;

/** The cafes' sets on the square, each at its place on the paving. */
export function squareCafes(): CafeSet[] {
	const { covered, open, clothed, awnings } = squarePropPlaces();
	// An awning shades the tables under it, and an umbrella there would stand in its canvas.
	const underAwning = ([x, z]: readonly [number, number]) =>
		awnings.some((a) => Math.abs(x - a.x) < 4.6 && Math.abs(z - a.z) < 4.6);
	const set = (spot: readonly [number, number], shaded: boolean) =>
		cafeSet(
			{ x: spot[0], y: squarePavingHeight(...spot), z: spot[1] },
			shaded,
			shaded && !underAwning(spot),
		);
	return [
		...covered.map((spot) => set(spot, true)),
		...open.map((spot) => set(spot, false)),
		...clothed.map(([x, z]) => ({
			...cafeSet({ x, y: squarePavingHeight(x, z), z }, true, false),
			laid: true,
		})),
	];
}

/**
 * The places of the town's scanned objects: the square's tables, pots and flowers, the street lamps,
 * and what stands beside each house's door.
 */
export function objectPlaces(): ObjectPlaces {
	const places: ObjectPlaces = {};
	const square = squarePropPlaces();
	const paved = ([x, z]: readonly [number, number]) => ({ x, y: squarePavingHeight(x, z), z });
	addCafes(places, [...squareCafes(), ...quayCafes(underQuayLamp)]);
	dressQuayside(places, underQuayLamp);
	for (const spot of square.pots) potGroup(places, paved(spot));
	places.lamp = lampPosts().map((lamp) => ({ ...lamp, size: LAMP_SIZE }));
	places['church-door'] = [
		{
			x: CHURCH_AT.x + CHURCH_DOOR.x,
			y: groundHeight(SQUARE.x, SQUARE.z) - 0.1 + CHURCH_DOOR.y,
			z: CHURCH_AT.z + CHURCH_DOOR.z,
			yaw: 0,
			size: CHURCH_DOOR.size,
		},
	];
	const clear = (x: number, z: number) => roadEdge(x, z) > 0.15 && !inWater(x, z);
	for (const lot of HOUSE_LOTS) dressDoorstep(places, lot, drawnGround, clear, climberOf(lot));
	return places;
}

/**
 * Replaces the code-built landmarks with the model file's parts once it lands. A page without the
 * sample file keeps the kit, so the demo runs before the asset is published. Resolves with the first
 * error that kept a code-built form in place, or with undefined.
 */
async function settleLandmarks(
	ctx: SketchContext,
	kit: KitLandmarks,
	night: Nightwork,
	waiting: readonly Parameters<Surfaces['later']>[],
	sway: Sway,
	{ load, ground, pace = atOnce, parts = partsOf() }: TownOptions,
): Promise<unknown> {
	let failure: unknown;
	/** True at a page start in the lowest quality tier, which draws the cliff tiles coarser (D-590). */
	const coarse = ctx.quality.governor.lowest;
	/** Says which form stays code-built, and keeps the first error for the caller. */
	const missed = (what: string, error: unknown): undefined => {
		console.error(`island: ${what}`, error);
		failure ??= error;
	};
	// The model files load together. Each may fail without losing the others' models.
	const [loaded, models, houseModels, props, objects, cliffs, woodMask] = await Promise.all([
		loadTownScans(ctx, load).catch((error: unknown) =>
			missed('the scanned surfaces are unavailable, so the painted ones stand', error),
		),
		loadLandmarks(ctx, load).catch((error: unknown) =>
			missed('the landmark models are unavailable, so the code-built landmarks stand', error),
		),
		loadHouses(ctx, load).catch((error: unknown) =>
			missed('the house models are unavailable, so the code-built houses stand', error),
		),
		loadProps(ctx, load).catch((error: unknown) =>
			missed('the prop models are unavailable, so the code-built props stand', error),
		),
		loadObjects(ctx, load).catch((error: unknown) =>
			missed('the object models are unavailable, so the code-built furniture stands', error),
		),
		loadCliffs(ctx, load).catch((error: unknown) =>
			missed("the banks' rock is unavailable, so the ground's own slope shows", error),
		),
		!parts.masks
			? undefined
			: ctx.assets
					.loadTexture(WOOD_MASK, { colorSpace: 'linear', wrap: 'clamp', group: load?.group })
					.catch((error: unknown) => {
						missed(
							'the weathered wood masks are unavailable, so the props keep their own materials',
							error,
						);
						return undefined;
					}),
	]);
	// A plain tier start loads no scan arrays, and nothing it draws reads the ground picture.
	const scans = loaded && {
		...loaded,
		...(ground && !loaded.plain && { ground: townGround(ctx, ground) }),
	};
	if (scans)
		for (const [dressed, name, look] of waiting) {
			dressed.setMaterial(townSurface(ctx, scans, name, look));
			// No model takes the place of the roads, the paving and the walls, and they fill the most of
			// the view, so they stand first.
			dressed.stand(ctx);
		}
	await pace();
	if (scans && (!coarse || TIER_WALL_STONES))
		createWallStones(
			ctx,
			kit.wallTops.flatMap(wallStones),
			townSurface(ctx, scans, 'rubble', {
				...WALL_STONE,
				climb: 0,
				unwrapped: SCANS.rubble.tile,
			}),
			townSurface(ctx, scans, 'plaster', { hue: 0.3, drift: 0.6 }),
		);
	if (scans && cliffs) standCliffs(ctx, cliffs, scans, coarse);
	const dressing = scans && houseLook(ctx, scans);
	if (dressing) night.windows(dressing.glass);
	const landmarkLook = scans && dressing && landmarkSurfaces(ctx, scans, dressing);
	const placed: InstanceBatch[] = [];
	const stand = (part: Part, x: number, y: number, z: number, yaw = 0): void => {
		const material = landmarkLook?.(part.name) ?? part.material;
		placed.push(standPart(ctx, part, [{ x, y, z, yaw, size: 1 }], material, true, true));
		if (part.name === 'lighthouse-glass') {
			// The lamp room's glass burns with the street lamps.
			const beacon = standPart(ctx, part, [{ x, y, z, yaw, size: 1 }], night.headMaterial);
			beacon.setActiveCount(0);
			night.head(beacon);
		}
	};
	/**
	 * Stands one landmark's parts. If any part cannot stand, it takes back the ones it did and
	 * leaves the code-built form in place, so one missing part never costs the other landmarks.
	 */
	const place = (
		what: string,
		parts: readonly (Part | undefined)[],
		at: (part: Part) => void,
	): boolean => {
		const before = placed.length;
		try {
			for (const part of parts) if (part) at(part);
			return true;
		} catch (error) {
			for (const batch of placed.splice(before)) batch.destroy();
			missed(`the ${what} model could not stand, so its code-built form stays`, error);
			return false;
		}
	};
	if (models) {
		if (
			place('church', Object.values(models.church), (part) =>
				stand(part, CHURCH_AT.x, kit.churchY, CHURCH_AT.z),
			)
		)
			for (const object of kit.church) object.destroy();
		if (
			place('keep', Object.values(models.keep), (part) => {
				for (const [x, z, y] of KEEPS) stand(part, x, y, z);
			})
		)
			for (const object of kit.keeps) object.destroy();
		const [lx, ly, lz] = kit.lighthouseAt;
		if (place('lighthouse', Object.values(models.lighthouse), (part) => stand(part, lx, ly, lz)))
			for (const object of kit.lighthouse) object.destroy();
		// The three waterfront houses go in together: a part that fails takes back all three, so the
		// kit is never doubled on one lot.
		const waterfrontFrom = placed.length;
		let waterfront = true;
		WATERFRONT_LOTS.forEach((lot, i) => {
			const house = models.waterfront[i];
			if (!house) {
				waterfront = false;
				return;
			}
			if (
				!place(`waterfront ${i + 1}`, Object.values(house), (part) =>
					stand(part, lot.x, lot.y, lot.z, lot.yaw),
				)
			)
				waterfront = false;
		});
		if (waterfront) for (const batch of kit.houses.waterfront) batch.destroy();
		else for (const batch of placed.splice(waterfrontFrom)) batch.destroy();
	}
	// The houses stand over every lot but the harbour front, which the landmark file owns.
	if (houseModels) {
		const lots: HouseLot[] = HOUSE_LOTS.map((lot) => ({
			x: lot.x,
			y: lot.y,
			z: lot.z,
			yaw: lot.yaw,
			kind: lot.kind,
		}));
		const stands = standsByKind(lots, HOUSE_KINDS.length);
		houseModels.forEach((model, kind) => {
			if (!model) return;
			const where = stands[kind] ?? [];
			if (where.length === 0) return;
			try {
				standHouse(ctx, model, where, dressing);
				for (const batch of kit.houses.byKind[kind] ?? []) batch.destroy();
			} catch (error) {
				missed(
					`the ${model.form} house model could not stand, so its code-built form stays`,
					error,
				);
			}
		});
	}
	await pace();
	// The lowest quality tier leaves the small objects out. Their code-built forms go too.
	const objectsStand = objects !== undefined && (!coarse || TIER_TOWN_OBJECTS);
	if (objectsStand) {
		standObjects(ctx, objects, objectPlaces());
		// Polished marble keeps a little of the plaster scan's mottle, and none of its relief.
		const marble = scans
			? townSurface(ctx, scans, 'plaster', {
					relief: 0.12,
					roughness: 0.5,
					drift: 0.7,
				})
			: ctx.materials.standard({ vertexColors: true, roughness: 0.4 });
		standCafes(ctx, [...squareCafes(), ...quayCafes(underQuayLamp)], marble);
		for (const batch of kit.furniture) batch.destroy();
		standGlow(ctx, night, lampPosts(), SCANNED_LANTERN);
	} else if (!coarse || TIER_TOWN_OBJECTS) kit.standLampGlow();
	else for (const batch of kit.furniture) batch.destroy();
	await pace();
	// Every prop model takes its code-built batch's own rows; a failed form keeps its kit.
	const propsStand = props !== undefined && (!coarse || TIER_TOWN_PROPS);
	if (propsStand) {
		const swap = (kitBatch: Form, standings: readonly ModelStanding[]): void => {
			if (standings.length === 0) return;
			try {
				replaceBatch(ctx, kitBatch, standings);
			} catch (error) {
				missed('a prop model could not stand, so its code-built form stays', error);
			}
		};
		// The stones wear the scanned rock up close, so without the scans the code-built ones stay.
		// A stone's origin is its base; the code-built boulder's origin lay 0.9 m above it.
		const stone = scans && {
			// No stone of the open coast stands under the surface, where its underside would show through
			// thin water as a bright ring.
			material: (part: Part) => wetStone(ctx, part, COAST_LOWEST, scans),
			drop: 0.9,
			layers: INTERIOR_LAYER,
		};
		if (stone)
			try {
				replaceWithForms(ctx, props.rocks, kit.props.stones, { ...stone, castShadows: false });
				replaceWithForms(ctx, props.rocks, kit.props.coast, { ...stone, castShadows: true });
				replaceWithForms(ctx, props.rocks, kit.props.rubble, {
					...stone,
					material: (part: Part) => wetStone(ctx, part, RUBBLE_LOWEST, scans),
					tint: ['stone'],
					castShadows: true,
				});
			} catch (error) {
				missed('a stone model could not stand, so its code-built stones stay', error);
			}
		const hull = boatHull(ctx);
		const wood = (part: Part) =>
			parts.masks && woodMask === undefined
				? part.material
				: maskedPart(
						ctx.materials,
						part,
						'#ead8c2',
						0.85,
						woodMask && { texture: woodMask, moss: 0.55, dirt: 0.65, rust: 0.25, wear: 0.85 },
					);
		const deck = props.yacht?.parts.deck ?? props.skiff?.parts.wood;
		const weathered = deck === undefined ? undefined : wood(deck);
		const yachts: ModelStanding[] = props.yacht
			? [
					{
						model: props.yacht,
						options: {
							castShadows: false,
							skins: {
								hull,
								cabin: hull,
								stays: ropeSkin(ctx, STAY.radius, STAY.color),
								...(weathered && { deck: weathered }),
							},
							shadeless: ['stays'],
						},
					},
				]
			: [];
		swap(kit.props.sailboats, yachts);
		const skiffWood = props.skiff?.parts.wood;
		const skiffs: ModelStanding[] = props.skiff
			? [
					{
						model: props.skiff,
						options: {
							castShadows: false,
							tint: ['hull'],
							skins: {
								hull,
								...(skiffWood && weathered && { wood: weathered }),
							},
						},
					},
				]
			: [];
		swap(kit.props.skiffs, skiffs);
		// The parasol and its two loungers go in together, so a missing part keeps the kit whole.
		const spots = standsOf(kit.props.parasols);
		if (props.parasol && props.lounger)
			swap(kit.props.parasols, [
				...parasolModels(props, parasolStands(spots), (part, glow) =>
					parasolCloth(sway, part, glow),
				),
				...loungerModels(props, loungerStands(spots, groundHeight)),
			]);
	} else if (coarse) {
		for (const batch of [
			kit.props.sailboats,
			kit.props.skiffs,
			kit.props.stones,
			kit.props.rubble,
			kit.props.parasols,
			kit.props.coast,
		])
			batch.destroy();
	}
	// What no model replaced stands now.
	for (const form of kit.forms) form.stand(ctx);
	return failure;
}
