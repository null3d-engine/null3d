// The harbour's front between the street and the water: a stone gutter and a kerb along the asphalt, a
// paved walk, steps down to the quay, and what stands on them. Benches look over the boats, cafe sets
// stand before the tall house, and nets, ropes, crates and barrels lie where the fishermen leave them.
import { type CafeSet, cafeSet } from './cafe';
import { QUAY_FROM, QUAY_TO, quayWallZ } from './island';
import { type Build, build, quad } from './kit';
import { tube } from './mooring';
import { type ObjectPlaces, placeShare, potGroup } from './objects';
import { ROAD_LIFT, ROADS } from './plan';

type Color = readonly [number, number, number];

/** The height of the quay at the water, in meters. */
export const QUAY_TOP = 2.1;
/** The most that the street may lie over the quay where the walk runs, in meters: steps join them. */
const MOST_DROP = 1.3;
/** The gutter's width, and the kerb's width and rise, in meters. */
const GUTTER = 0.55;
const KERB = 0.3;
const KERB_RISE = 0.12;
/** The walk's share of the ground between the street and the water, and the steps below it. */
const WALK_SHARE = 0.47;
const STEPS = 4;
const TREAD = 0.32;
/** The distance between two cross sections along the harbour, in meters. */
const SECTION = 1.5;

const PAVING: Color = [0.62, 0.57, 0.47];
const EDGE: Color = [0.8, 0.75, 0.66];
const GUTTER_STONE: Color = [0.4, 0.37, 0.31];

/** One cross section: the street's edge and height, and the wall over the water, at one x. */
interface Section {
	readonly x: number;
	/** Where the asphalt ends and where the wall stands, by z. */
	readonly from: number;
	readonly to: number;
	/** The asphalt's own height. */
	readonly street: number;
}

type StreetPoint = (typeof ROADS)[number]['points'][number];

let street: readonly StreetPoint[] | undefined;
let streetHalf = 0;

/** The section at an x along the harbour, or undefined where the street has climbed away from it. */
export function quaySection(x: number): Section | undefined {
	if (x < QUAY_FROM || x > QUAY_TO) return undefined;
	if (!street) {
		// The harbour street is the long road that passes the quay's middle nearest the water.
		const middle = (QUAY_FROM + QUAY_TO) / 2;
		const near = (road: (typeof ROADS)[number]) =>
			Math.min(...road.points.map((p) => Math.hypot(p.x - middle, p.z - quayWallZ(middle))));
		const road = ROADS.reduce((best, other) => (near(other) < near(best) ? other : best));
		street = road.points.filter((p) => p.z > 200).sort((a, b) => a.x - b.x);
		streetHalf = road.half;
	}
	const k = Math.max(
		1,
		street.findIndex((p) => p.x >= x),
	);
	const [a, b] = [street[k - 1], street[k]];
	if (!a || !b) return undefined;
	const t = Math.min(1, Math.max(0, (x - a.x) / (b.x - a.x || 1)));
	const level = a.y + (b.y - a.y) * t + ROAD_LIFT;
	if (level + KERB_RISE - QUAY_TOP > MOST_DROP) return undefined;
	const slope = (b.z - a.z) / (b.x - a.x || 1);
	return {
		x,
		from: a.z + (b.z - a.z) * t + streetHalf * Math.hypot(1, slope),
		to: quayWallZ(x),
		street: level,
	};
}

/** The section's outline from the asphalt to the water, each point by z and height. */
function outline({ from, to, street: level }: Section): (readonly [number, number])[] {
	const top = level + KERB_RISE;
	const edge = from + (to - from) * WALK_SHARE;
	const rise = (top - QUAY_TOP) / STEPS;
	const points: [number, number][] = [
		[from - GUTTER, level + 0.02],
		[from, level + 0.008],
		[from, top],
		[from + KERB, top],
		[edge, top],
	];
	for (let k = 1; k <= STEPS; k++) {
		points.push([edge + (k - 1) * TREAD, top - k * rise]);
		points.push([k < STEPS ? edge + k * TREAD : to, top - k * rise]);
	}
	return points;
}

/** The height of the walk, the steps or the quay at a place, or undefined where none is built. */
export function quaysideHeight(x: number, z: number): number | undefined {
	const section = quaySection(x);
	if (!section || z < section.from || z > section.to) return undefined;
	const points = outline(section);
	let height = section.street + KERB_RISE;
	for (const [at, y] of points) if (at <= z) height = y;
	return height;
}

/** The gutter, the kerb, the walk and the steps as one mesh. */
export function quaysideMesh(): Build {
	const b = build();
	const sections: Section[] = [];
	for (let x = QUAY_FROM; x <= QUAY_TO; x += SECTION) {
		const section = quaySection(x);
		if (section) sections.push(section);
	}
	for (let k = 0; k + 1 < sections.length; k++) {
		const [p, q] = [sections[k], sections[k + 1]] as [Section, Section];
		if (q.x - p.x > SECTION * 1.5) continue;
		const [one, two] = [outline(p), outline(q)];
		for (let i = 0; i + 1 < one.length; i++) {
			const [a, c] = [one[i], one[i + 1]] as [readonly [number, number], readonly [number, number]];
			const [d, e] = [two[i], two[i + 1]] as [readonly [number, number], readonly [number, number]];
			// The kerb and the steps' edges are of paler stone than the slabs between them.
			const flat = Math.abs(a[1] - c[1]) < 0.02;
			const color = i === 0 ? GUTTER_STONE : i === 3 || i === one.length - 2 ? PAVING : EDGE;
			if (!flat && Math.abs(a[0] - c[0]) > 1e-6) continue;
			quad(b, [p.x, a[1], a[0]], [p.x, c[1], c[0]], [q.x, e[1], e[0]], [q.x, d[1], d[0]], color);
		}
	}
	// The ends close with a wall down to the quay.
	for (const [end, turn] of [
		[sections[0], false],
		[sections[sections.length - 1], true],
	] as const) {
		if (!end) continue;
		const points = outline(end);
		for (let i = 1; i + 1 < points.length; i++) {
			const [a, c] = [points[i], points[i + 1]] as [
				readonly [number, number],
				readonly [number, number],
			];
			if (c[0] - a[0] < 1e-6) continue;
			const low = QUAY_TOP - 0.6;
			const corners = [
				[end.x, low, a[0]],
				[end.x, low, c[0]],
				[end.x, c[1], c[0]],
				[end.x, a[1], a[0]],
			] as const;
			if (turn) quad(b, corners[3], corners[2], corners[1], corners[0], EDGE);
			else quad(b, corners[0], corners[1], corners[2], corners[3], EDGE);
		}
	}
	return b;
}

/** What stands at one place along the walk. */
type Item = 'bench' | 'pots' | 'nets' | 'crates' | 'cafe';

/** The distance between two places along the walk, in meters, and what stands at them in turn. */
const ITEM_STEP = 6.5;
const ITEMS: readonly Item[] = ['bench', 'pots', 'nets', 'bench', 'crates', 'pots', 'nets'];
/** The stretch before the tall house where the cafe sets stand, by x. */
const CAFE = { from: -112, to: -88, step: 3.4 } as const;

interface Spot {
	readonly item: Item;
	readonly x: number;
	readonly y: number;
	readonly z: number;
}

/** The places along the walk, clear of everything that `taken` tells. */
function spots(taken: (x: number, z: number, reach: number) => boolean): Spot[] {
	const placed: Spot[] = [];
	const put = (item: Item, x: number, reach: number): void => {
		const section = quaySection(x);
		if (!section) return;
		// Each stands in the middle of the walk, between the kerb and the first step.
		const z = section.from + KERB + ((section.to - section.from) * WALK_SHARE - KERB) * 0.5;
		const y = section.street + KERB_RISE;
		if (!taken(x, z, reach)) placed.push({ item, x, y, z });
	};
	let turn = 0;
	for (let x = QUAY_FROM + 3; x < QUAY_TO - 3; x += ITEM_STEP) {
		if (x > CAFE.from - 2 && x < CAFE.to + 2) continue;
		put(ITEMS[turn++ % ITEMS.length] as Item, x + placeShare(x, 1, 121) * 1.5, 1.1);
	}
	for (let x: number = CAFE.from; x <= CAFE.to; x += CAFE.step) put('cafe', x, 1.3);
	return placed;
}

/** The cafe sets along the walk. */
export function quayCafes(taken: (x: number, z: number, reach: number) => boolean): CafeSet[] {
	return spots(taken)
		.filter((spot) => spot.item === 'cafe')
		.map((spot) => cafeSet(spot, placeShare(spot.x, spot.z, 122) > 0.4));
}

/** Adds the benches, the pots, the crates and the barrels to the town's objects. */
export function dressQuayside(
	places: ObjectPlaces,
	taken: (x: number, z: number, reach: number) => boolean,
): void {
	const add = (
		form: 'bench' | 'crate' | 'barrel',
		x: number,
		y: number,
		z: number,
		yaw: number,
	) => {
		const stands = places[form] ?? [];
		places[form] = stands;
		// The walk rises and falls along the front, so each stands at the height of its own place.
		stands.push({ x, y: quaysideHeight(x, z) ?? y, z, yaw, size: 1 });
	};
	for (const { item, x, y, z } of spots(taken)) {
		const own = placeShare(x, z, 123);
		if (item === 'bench') add('bench', x, y, z, 0);
		else if (item === 'pots') potGroup(places, { x, y, z });
		else if (item === 'crates') {
			add('crate', x - 0.45, y, z, own * 0.5);
			add('crate', x + 0.35, y, z + 0.12, 1.4 + own * 0.4);
			add('barrel', x + 1.15, y, z - 0.1, own * 6);
		} else if (item === 'nets' && own > 0.4) add('barrel', x + 1.35, y, z, own * 6);
	}
}

/** The nets' cords, the floats on them and the ropes, as linear colors. */
const NETS: readonly Color[] = [
	[0.05, 0.13, 0.12],
	[0.16, 0.09, 0.03],
	[0.06, 0.09, 0.16],
];
const FLOAT: Color = [0.62, 0.2, 0.04];
const ROPE: Color = [0.42, 0.33, 0.2];
/** The cords of a heaped net, the points along each and its floats. */
const CORDS = 26;
const CORD_POINTS = 15;
const FLOATS = 7;

/** A net thrown in a heap: a low mound under crossed cords, with floats along its edge. */
function netHeap(b: Build, { x, y, z }: Spot): void {
	const own = (salt: number) => placeShare(x, z, salt);
	const color = NETS[Math.floor(own(131) * NETS.length)] ?? (NETS[0] as Color);
	const [wide, deep, high] = [0.85 + 0.3 * own(132), 0.5 + 0.12 * own(133), 0.3 + 0.14 * own(134)];
	const mound = (u: number, v: number): number => {
		const r = Math.min(1, Math.hypot(u, v));
		const folds = 0.12 * Math.sin(u * 7 + own(135) * 6) + 0.1 * Math.sin(v * 9 + u * 4);
		return Math.max(0, high * (1 - r * r) * (1 + folds));
	};
	const at = (u: number, v: number, lift: number) =>
		[x + u * wide, y + mound(u, v) + lift, z + v * deep] as const;
	const [rings, sides] = [5, 18];
	const dark: Color = [color[0] * 0.45, color[1] * 0.45, color[2] * 0.45];
	for (let ring = 0; ring < rings; ring++)
		for (let side = 0; side < sides; side++) {
			const p = (r: number, s: number) => {
				const angle = (s / sides) * Math.PI * 2;
				return at((Math.cos(angle) * r) / rings, (Math.sin(angle) * r) / rings, 0);
			};
			quad(b, p(ring, side), p(ring, side + 1), p(ring + 1, side + 1), p(ring + 1, side), dark);
		}
	for (let k = 0; k < CORDS; k++) {
		const [way, off] = [own(140 + k) * Math.PI, (own(170 + k) - 0.5) * 1.5];
		const [c, s] = [Math.cos(way), Math.sin(way)];
		const reach = Math.sqrt(Math.max(0.05, 1 - off * off));
		const line = Array.from({ length: CORD_POINTS }, (_, i) => {
			const t = ((i / (CORD_POINTS - 1)) * 2 - 1) * reach;
			const sag = 0.05 * Math.sin(i * 1.7 + k);
			return at(c * t - s * (off + sag), s * t + c * (off + sag), 0.012);
		});
		tube(b, line, 0.011, 4, color);
	}
	for (let k = 0; k < FLOATS; k++) {
		const angle = ((k + own(200 + k) * 0.6) / FLOATS) * Math.PI * 2;
		const [px, py, pz] = at(Math.cos(angle) * 0.86, Math.sin(angle) * 0.86, 0.05);
		const lay = own(210 + k) * Math.PI;
		const [dx, dz] = [Math.cos(lay), Math.sin(lay)];
		tube(
			b,
			[-0.075, -0.06, 0, 0.06, 0.075].map((d) => [px + dx * d, py, pz + dz * d] as const),
			0.045,
			8,
			FLOAT,
		);
	}
}

/** A coil of rope, laid flat in rising turns. */
function ropeCoil(b: Build, x: number, y: number, z: number): void {
	const own = placeShare(x, z, 141);
	const points = 84;
	const line = Array.from({ length: points }, (_, k) => {
		const angle = (k / 14) * Math.PI * 2 + own * 6;
		const out = 0.3 - 0.02 * Math.sin(k * 0.9) - (k % 28 > 14 ? 0.05 : 0);
		return [x + Math.cos(angle) * out, y + 0.02 + k * 0.0021, z + Math.sin(angle) * out] as const;
	});
	tube(b, line, 0.019, 6, ROPE);
}

/** The nets and the coiled ropes along the walk, as one mesh. */
export function quayGear(taken: (x: number, z: number, reach: number) => boolean): Build {
	const b = build();
	for (const spot of spots(taken)) {
		if (spot.item === 'nets') netHeap(b, spot);
		if (spot.item !== 'nets' && spot.item !== 'crates') continue;
		const x = spot.x - 1.5;
		const y = quaysideHeight(x, spot.z);
		if (y !== undefined && !taken(x, spot.z, 0.4)) ropeCoil(b, x, y, spot.z);
	}
	return b;
}
