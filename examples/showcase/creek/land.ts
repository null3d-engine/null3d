// The creek's land: the flat top of a round cliff that stands in a sea of cloud. A creek crosses it
// from rim to rim, fed by a spring pool near the middle, and runs out both ways to a lip at each end,
// where it leaves over the edge. Behind the creek lies a band of raked gravel with moss islands in
// it, and behind that a hill rises to the terrace that the statue stands on. Moss covers the rest in
// patches, between shelves of bare rock, with darker moss in the hollows and gold lichen on the rock.
// Everything that stands on the ground asks this module for its height, so the stones, the water
// and the walls meet the ground where it is.
import { type Mesh, type MeshArrays, math, type Quat, type SketchContext } from '@null3d/engine';
import { Noise, terrain, terrainEdge } from '../../lib/procedural';
import type { Scans } from './surfaces';

/** The height of the water's surface. */
export const WATER = 0;
/**
 * The layer of what the camera draws and the water's reflection leaves out: the pebbles and the
 * floating leaves, which lie under or on the water's plane.
 */
export const UNREFLECTED_LAYER = 2;
/** The layer of what only the sun sees: the hidden copies that cast the boulders' shadows. */
export const CASTER_LAYER = 4;
/** The layer of the settled leaves, which the camera and the sun see and the water's reflection leaves out. */
export const LEAF_LAYER = 8;
/** The mean radius of the cliff's top, in meters. */
export const RIM = 26;
/** The height of the cloud sea's highest tops, in meters: about twelve meters under the rim. */
export const CLOUD_TOP = -10.5;
/**
 * How far past the rim the walls' crags and ledges can stand at the heights the camera reaches past
 * the rim, in meters, with a margin.
 */
export const WALL_REACH = 3;
/**
 * How far above the water's level the camera keeps past the rim, in meters. The water's view from
 * under its surface turns on from the camera's height alone, so past the rim, where no water lies,
 * the camera never sinks to the water's level; this also keeps it well above the cloud's tops.
 */
export const OVER_WATER = 0.5;
/**
 * Where the creek leaves the rim: the x of each lip, west and east. The rim runs straight across
 * the creek there, square to its line, so the water ends on one clean edge.
 */
export const LIPS = { west: -20.3, east: 20 } as const;
/**
 * Each lip's fall: how far it drops, so its mist bursts just above the cloud's tops; how far each side
 * widens per meter fallen, so it fans out down the drop; the share of its width that it draws in under
 * the lip, so it falls as a sheet; the share of the creek's half width that leaves over the lip: the
 * water that shows there, between the lip's shoulders; and the speed at which it leaves the lip, in
 * meters a second: slower than the creek's current there, so it drops near upright, close to the rock
 * under the lip, as the concept's falls do; the meters above the cloud's tops where each has melted into
 * the spray, and over which it does so: the west one shows from the side against pale cloud, so it runs
 * on as a tall white column and melts far down; how far down each stays clear, in meters, before the last
 * of it turns white; and the linear color of that clear water, which is the creek's own.
 */
export const FALL = {
	drop: 21,
	spread: 0.015,
	narrow: 0.26,
	width: 0.98,
	speed: 0.3,
	melt: { west: { above: -3.5, over: 6 }, east: { above: 1.5, over: 2.4 } },
	clear: { west: 0.45, east: 0.95 },
	color: [0.12, 0.2, 0.2],
} as const;
/**
 * A bay in the rim beside the west lip, on the side toward the opening view: its bearing, its depth
 * and its half width in radians. It keeps the near wall from hiding the west fall from the concept's
 * camera, so the fall shows in profile, as in the concept picture.
 */
const WEST_BAY = { bearing: (121 * Math.PI) / 180, depth: 2.5, width: 0.22 } as const;
/**
 * A headland of rock just past the west lip, as the concept picture has at its left fall's back: from
 * the opening view it stands behind the whole of that fall, so the white water shows against dark
 * rock instead of mist. Its bearing, how far it reaches past the rim, and its half width in
 * radians.
 */
const HEADLAND = { bearing: (156 * Math.PI) / 180, reach: 9.5, width: 0.13 } as const;
/** How far the rim's straight edge at a lip reaches past the creek's banks, in meters. */
const LIP_MARGIN = 0.4;
/** The spring pool near the middle that feeds the creek: its x and how far along it widens. */
export const POOL = { x: -2, length: 2.8, widening: 1.2, depth: 0.45 } as const;
/**
 * The terrace that the statue stands on: its middle, the radius of its flat top, how far its slopes
 * reach, and its height over the water. A ridge runs down from it toward the creek, which the steps
 * climb.
 */
export const TERRACE = { x: 9, z: -16, top: 5.2, slope: 7.8, height: 6.1 } as const;
/**
 * The ridge's foot near the creek's far bank, its half width at the foot, in meters, and the power by
 * which its spine falls: below one, steeply under the terrace and gently past the gate.
 */
const RIDGE = { x: 10.3, z: 9, half: 3.5, sag: 0.45 } as const;

const noise = new Noise(11);
const rimNoise = new Noise(13);
const { lerp, smoothstep } = math;

/** The angle from `a` to `b`, from -π to π. */
const turn = (a: number, b: number) => {
	const d = (b - a) % (2 * Math.PI);
	return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
};

/**
 * A smooth line through points in order of x: its z and its slope at any x, a cubic between each
 * pair whose slopes run from neighbour to neighbour, and straight on past the ends.
 */
function smoothLine(points: readonly (readonly [number, number])[]): {
	at(x: number): number;
	slope(x: number): number;
} {
	const n = points.length;
	const xs = points.map(([x]) => x);
	const zs = points.map(([, z]) => z);
	const tangents = points.map((_, k) => {
		const a = Math.max(0, k - 1);
		const b = Math.min(n - 1, k + 1);
		return ((zs[b] as number) - (zs[a] as number)) / ((xs[b] as number) - (xs[a] as number));
	});
	const piece = (x: number) => {
		let k = 0;
		while (k < n - 2 && x > (xs[k + 1] as number)) k++;
		const h = (xs[k + 1] as number) - (xs[k] as number);
		return { k, h, t: (x - (xs[k] as number)) / h };
	};
	return {
		at(x) {
			if (x <= (xs[0] as number))
				return (zs[0] as number) + (tangents[0] as number) * (x - (xs[0] as number));
			if (x >= (xs[n - 1] as number))
				return (zs[n - 1] as number) + (tangents[n - 1] as number) * (x - (xs[n - 1] as number));
			const { k, h, t } = piece(x);
			const [t2, t3] = [t * t, t * t * t];
			return (
				(2 * t3 - 3 * t2 + 1) * (zs[k] as number) +
				(t3 - 2 * t2 + t) * h * (tangents[k] as number) +
				(-2 * t3 + 3 * t2) * (zs[k + 1] as number) +
				(t3 - t2) * h * (tangents[k + 1] as number)
			);
		},
		slope(x) {
			if (x <= (xs[0] as number)) return tangents[0] as number;
			if (x >= (xs[n - 1] as number)) return tangents[n - 1] as number;
			// The piece is found here rather than through `piece`, whose record would be an object
			// in every frame that reads the current.
			let k = 0;
			while (k < n - 2 && x > (xs[k + 1] as number)) k++;
			const h = (xs[k + 1] as number) - (xs[k] as number);
			const t = (x - (xs[k] as number)) / h;
			const t2 = t * t;
			return (
				((6 * t2 - 6 * t) * (zs[k] as number)) / h +
				(3 * t2 - 4 * t + 1) * (tangents[k] as number) +
				((-6 * t2 + 6 * t) * (zs[k + 1] as number)) / h +
				(3 * t2 - 2 * t) * (tangents[k + 1] as number)
			);
		},
	};
}

/**
 * The creek's middle line: a gentle S from the west lip to the east lip, which passes in front of
 * the garden's middle, as the concept picture lays it. Near each lip it turns out toward the rim:
 * at the east lip along the rim's radius, and at the west lip a little toward the opening view, so
 * its fall drops past the cliff's edge as the concept picture's left fall does.
 */
const creekLine = smoothLine([
	[-20.3, 16],
	[-19.2, 14.45],
	[-15, 13.9],
	[-7, 13.4],
	[1, 13.8],
	[8, 14.4],
	[14, 14.6],
	[18.2, 15],
	[20, 16.4],
]);

/** The z of the creek's middle at x. */
export const streamZ = (x: number) => creekLine.at(x);

/** The slope across the creek of its middle line at x: how far the current turns from +x. */
export const streamSlope = (x: number) => creekLine.slope(x);

/** The pool's share of the creek at x, from 0 away from it to 1 at the spring. */
const poolShare = (x: number) => Math.exp(-(((x - POOL.x) / POOL.length) ** 2));

/** The half width of the water at x, at its surface: wider in the pool, and toward the east. */
export const streamHalf = (x: number) =>
	(3.2 +
		0.22 * Math.sin(x * 0.27 + 1.3) +
		0.3 * smoothstep(x, -4, 16) +
		POOL.widening * poolShare(x)) *
	(1 - lipNarrowing(x));

/**
 * How the creek narrows before each lip, between rock shoulders, as the concept's does where it
 * piles up white and drops: the share of its width it loses at the west lip and at the east, and
 * over how many meters. The west fall, seen in profile from the opening view, keeps more of its
 * width than the east one, which faces the camera.
 */
const LIP_NARROW = { west: 0.19, east: 0.32, from: 0.6, to: 5.5 } as const;

/** The share of the creek's width that it has lost at x, by its nearness to either lip. */
function lipNarrowing(x: number): number {
	const near = (reach: number) => 1 - smoothstep(reach, LIP_NARROW.from, LIP_NARROW.to);
	return LIP_NARROW.west * near(x - LIPS.west) + LIP_NARROW.east * near(LIPS.east - x);
}

/** How far a point lies from the creek's middle, in half widths: 1 at the water's edge. */
export const fromStream = (x: number, z: number) => Math.abs(z - streamZ(x)) / streamHalf(x);

/** How fast the current runs along the creek's middle line where it runs freely, in meters a second. */
export const FLOW = 0.5;

/**
 * The creek's depth under its middle line at x, in meters: a deeper pool at the spring, a steady
 * run each way, sills where the water quickens, and a shallow lip at each end.
 */
export function channelDepth(x: number): number {
	const sills =
		0.3 * Math.exp(-(((x + 11.5) / 1.1) ** 2)) + 0.28 * Math.exp(-(((x - 15.5) / 1) ** 2));
	const lip =
		0.5 * smoothstep(x, LIPS.east - 3, LIPS.east) +
		0.5 * smoothstep(-x, -LIPS.west - 3, -LIPS.west);
	return 0.62 + POOL.depth * poolShare(x) - sills - lip;
}

/** The depth of the creek's water at a point, in meters: its middle's depth, shoaling to the banks. */
export const streamDepth = (x: number, z: number) =>
	channelDepth(x) * (1 - smoothstep(fromStream(x, z), bankAt(x).from, bankAt(x).to));

/**
 * The creek's current at a point, as a velocity in meters a second along its middle line. It runs
 * out of the pool both ways: still at the spring, gathering speed away from it, and quicker over
 * the sills and toward each lip, where the water is shallow.
 */
export function streamCurrent(x: number, _z = 0): readonly [number, number] {
	const out: [number, number] = [0, 0];
	streamCurrentInto([x], out);
	return out;
}

/**
 * The creek's current at a point, written into `out`, with the point in a list that holds x first.
 * The frame's path reads this form: the call passes no fraction as an argument and builds no tuple.
 */
export function streamCurrentInto(place: ArrayLike<number>, out: [number, number]): void {
	const x = place[0] as number;
	const away = x - POOL.x;
	const speed =
		Math.sign(away) *
		FLOW *
		smoothstep(Math.abs(away), 0, POOL.length * 2.2) *
		Math.min(2.4, 0.62 / Math.max(0.2, channelDepth(x)));
	const slope = creekLine.slope(x);
	const length = Math.hypot(1, slope);
	out[0] = speed / length;
	out[1] = (speed * slope) / length;
}

/**
 * The radius of the rim at a bearing, in meters: a rounded outline with scallops, promontories and
 * notches, which runs straight across the creek at each lip. The bearing turns from +x toward +z.
 */
export function rimRadius(bearing: number): number {
	const c = Math.cos(bearing);
	const s = Math.sin(bearing);
	let r =
		RIM * (1 + 0.05 * rimNoise.fbm2(c * 1.2 + 4, s * 1.2 + 4, 2)) +
		0.9 * rimNoise.value2(c * 4 + 9, s * 4 + 9) +
		0.55 * rimNoise.value2(c * 11 + 2, s * 11 + 2) +
		0.24 * rimNoise.value2(c * 23 + 5, s * 23 + 5) +
		0.08 * rimNoise.value2(c * 41 + 7, s * 41 + 7) -
		WEST_BAY.depth * Math.exp(-((turn(WEST_BAY.bearing, bearing) / WEST_BAY.width) ** 2)) +
		HEADLAND.reach * Math.exp(-((turn(HEADLAND.bearing, bearing) / HEADLAND.width) ** 2));
	lipEdges ??= [LIPS.west, LIPS.east].map((x) => {
		const z = streamZ(x);
		const along = Math.hypot(1, streamSlope(x));
		const [nx, nz] = [1 / along, streamSlope(x) / along];
		const width = (streamHalf(x) + LIP_MARGIN) / Math.abs(x);
		return { nx, nz, line: x * nx + z * nz, bearing: Math.atan2(z, x), width };
	});
	for (const lip of lipEdges) {
		const away = Math.abs(turn(lip.bearing, bearing));
		if (away >= lip.width + 0.05) continue;
		const reach = lip.line / (c * lip.nx + s * lip.nz);
		const share = 1 - smoothstep(away, lip.width, lip.width + 0.05);
		if (share > 0 && reach > 0) r += (reach - r) * share;
	}
	return r;
}

/**
 * Each lip's edge, found once: the line through the creek's middle at the lip, square to its course,
 * with the bearing it lies at and the half width of its share of the rim, in radians.
 */
let lipEdges:
	| { nx: number; nz: number; line: number; bearing: number; width: number }[]
	| undefined;

/**
 * The band of raked gravel behind the creek: where it starts and ends along x, its height, and how far
 * it keeps from the foot of the creek's bank, in meters.
 */
export const GRAVEL = { from: -15, to: 3, height: 0.62, shore: 0.5 } as const;

/** The gravel band's middle line: an S from behind the west bank to the foot of the hill. */
export const gravelLine = smoothLine([
	[-15, 3.2],
	[-7.5, 5.8],
	[-1, 6.6],
	[4, 5.4],
	[8, 6.2],
]);

/** The gravel band's half width at x: broadest in its middle. */
export const gravelHalf = (x: number) =>
	2.2 + 0.7 * Math.sin(((x - GRAVEL.from) / (GRAVEL.to - GRAVEL.from)) * Math.PI);

/**
 * The moss islands that rise out of the gravel, and the stones that stand in it, each a circle on
 * the ground: its middle, its radius and, for an island, its height. The raked lines ring them.
 */
export const ISLANDS: readonly { x: number; z: number; r: number; h: number }[] = [
	{ x: -9.2, z: 3.5, r: 2.7, h: 0.5 },
	{ x: -12.4, z: 4.7, r: 0.8, h: 0.25 },
	{ x: -3.6, z: 6, r: 1.15, h: 0.32 },
	{ x: 1.8, z: 5.2, r: 1.6, h: 0.4 },
];

/** A point's place in the gravel band: its signed distance across the band, and from its edge. */
export function gravelPlace(x: number, z: number): { across: number; edge: number } {
	const cx = Math.min(GRAVEL.to, Math.max(GRAVEL.from, x));
	const tilt = Math.hypot(1, gravelLine.slope(cx));
	const across = (z - gravelLine.at(cx)) / tilt;
	// Past either end the distance runs from the end's middle, which rounds the caps.
	const beyond = x - cx;
	const reach = Math.hypot(beyond, across);
	const shore = streamZ(x) - bankAt(x).to * streamHalf(x) - GRAVEL.shore;
	return { across, edge: Math.max(reach - gravelHalf(cx), z - shore) };
}

/** How far a point lies from the nearest island's rim, in meters: below zero inside one. */
export function islandDistance(x: number, z: number): number {
	let nearest = Number.POSITIVE_INFINITY;
	for (const island of ISLANDS)
		nearest = Math.min(nearest, Math.hypot(x - island.x, z - island.z) - island.r);
	return nearest;
}

/** A smooth maximum of two heights, which blends them over `k` meters where they meet. */
const smoothMax = (a: number, b: number, k: number) => {
	const h = Math.min(1, Math.max(0, 0.5 + (0.5 * (a - b)) / k));
	return b + (a - b) * h + k * h * (1 - h);
};

/**
 * The hill's broken slope: the heights over which it grows in, and how far it steps up and down, in
 * meters. It stays soft, since the sunk boulders on it make its rock.
 */
const CRAGS = { from: [0.9, 2], step: 1.1 } as const;
/**
 * The ledges of the hill's rock: the height of one, how far their heights wander along the slope and
 * how close to a true step they come, and the distances from the ridge's spine over which they begin,
 * in meters.
 */
const LEDGES = { rise: 1, wander: 1.2, share: 0.8, beside: [1.9, 2.9] } as const;
/**
 * The rock shelves on the hill's front and its right side: the heights of their tops, in meters,
 * between which stand steep dark faces; the share of a rise over which its face climbs; how far the
 * tops' heights wander along the slope, and how far small breaks move a face, in meters; the noise
 * between which a shelf runs out into the open slope; the distances from the ridge's spine over which
 * they begin, in meters; and the way that they face, as a unit vector
 * along x and z, with the shares of it over which they set in, so the hill's back keeps its slope.
 */
const SHELVES = {
	tops: [0.4, 1.25, 2.6, 3.5, 4.9, 6.1],
	face: [0.4, 0.68],
	wander: 0.9,
	breaks: 0.55,
	open: [-0.3, -0.08],
	beside: [1, 1.9],
	way: [0.62, 0.78],
	turned: [-0.15, 0.25],
} as const;

/** A height on the slope, moved to the shelf that it lies on or to the face between two. */
function shelved(height: number): number {
	const { tops, face } = SHELVES;
	for (let k = 1; k < tops.length; k++) {
		const [low, high] = [tops[k - 1] as number, tops[k] as number];
		if (height < high)
			return height < low
				? height
				: low + (high - low) * smoothstep((height - low) / (high - low), face[0], face[1]);
	}
	return height;
}

/**
 * The hill that rises to the terrace, with rocky shoulders on its slopes, and the ridge that runs
 * down from it to the creek's far bank, which the steps climb.
 */
function hill(x: number, z: number): number {
	const reach = Math.hypot(x - TERRACE.x, z - TERRACE.z);
	// The ridge: its spine falls from the terrace's edge to its foot, and its sides fall away.
	const [ax, az] = [TERRACE.x, TERRACE.z + TERRACE.top];
	const [dx, dz] = [RIDGE.x - ax, RIDGE.z - az];
	const along = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
	const across = Math.hypot(x - (ax + dx * along), z - (az + dz * along));
	// Past both feet, however rough their edges, the hill lifts nothing.
	if (reach > TERRACE.top + TERRACE.slope + 1 && across > RIDGE.half * 3.2 + 1) return 0.2;
	const rough = 0.6 * noise.fbm2(x * 0.35 + 21, z * 0.35, 3);
	const fall = smoothstep(reach + rough, TERRACE.top, TERRACE.top + TERRACE.slope);
	const mound = 0.2 + (TERRACE.height - 0.2) * (1 - fall * fall * (3 - 2 * fall));
	const spine = TERRACE.height - 0.3 - (TERRACE.height - 1.1) * along ** RIDGE.sag;
	const side = smoothstep(
		across + rough,
		RIDGE.half * (1.4 - 0.6 * along),
		RIDGE.half * (3.2 - 1.4 * along),
	);
	const ridge = 0.2 + (spine - 0.2) * (1 - side);
	const height = Math.max(mound, ridge);
	// The hill's slopes are uneven, while its foot and the terrace stay calm.
	const steep =
		smoothstep(height, CRAGS.from[0], CRAGS.from[1]) *
		smoothstep(reach, TERRACE.top + 0.4, TERRACE.top + 1.6);
	if (steep <= 0) return height;
	const broken = height + steep * CRAGS.step * noise.fbm2(x * 0.55 + 61, z * 0.55 + 13, 2);
	// The rock stands in ledges: upright risers with narrow treads between them, at heights that wander
	// along the slope. They end beside the ridge, where the steps climb.
	const wander = LEDGES.wander * noise.fbm2(x * 0.32 + 5, z * 0.32 + 77, 2);
	const level = (broken + wander) / LEDGES.rise;
	const whole = Math.floor(level);
	const stepped = LEDGES.rise * (whole + smoothstep(level - whole, 0.42, 0.78)) - wander;
	const share = steep * LEDGES.share * smoothstep(across, LEDGES.beside[0], LEDGES.beside[1]);
	const back = lerp(broken, stepped, share);
	const facing =
		((x - TERRACE.x) * SHELVES.way[0] + (z - TERRACE.z) * SHELVES.way[1]) / Math.max(reach, 1e-3);
	const front = smoothstep(facing, SHELVES.turned[0], SHELVES.turned[1]);
	if (front <= 0) return back;
	const drift =
		SHELVES.wander * noise.fbm2(x * 0.24 + 83, z * 0.24 + 19, 2) +
		SHELVES.breaks * noise.fbm2(x * 1.1 + 7, z * 1.1 + 45, 2);
	const open = smoothstep(
		noise.fbm2(x * 0.3 + 121, z * 0.3 + 3, 2),
		SHELVES.open[0],
		SHELVES.open[1],
	);
	const shelf = lerp(
		broken,
		shelved(height + drift) - 0.6 * drift,
		steep * smoothstep(across, SHELVES.beside[0], SHELVES.beside[1]) * open,
	);
	return lerp(back, shelf, front);
}

/** The height of the dry land at a point, before the creek's channel cuts it. */
/**
 * The level landing on the ridge where the gate stands with a lantern on each side, between the
 * lower and upper flights of steps: its middle, its level radius, wide enough for both lanterns'
 * feet, the meters over which it blends into the slope, and its height over the water.
 */
export const LANDING = { x: 11.2, z: 2.5, radius: 5, blend: 1.8, height: 1.75 } as const;

/**
 * The flights of steps from the creek's far bank up to the statue, about 30 steps as the concept
 * picture has them: a lower flight on a diagonal from the bank to the gate's front; behind the gate a
 * few steps that turn the route; and two flights straight down from the statue, the top one cut
 * into the rock ledge under it, with a short level rest between them, which leave the statue along its own facing, off the gate's line, so the route
 * bends back to the gate. The lower flight's foot on the bank; the steps' half width; how far the
 * steps run from the landing's middle to the gate's front and to its back; how far the statue's
 * flights reach from its middle before the turn; the steps in each flight, from the bottom; the
 * rest's length; and how far the ground beside the steps keeps their level before it blends back
 * into the slope, in meters.
 */
export const STAIRS = {
	foot: [9.4, 10.15],
	half: 1,
	gate: 3.24,
	reach: 11.8,
	steps: [7, 5, 8, 10],
	rest: 1.2,
	keep: 0.7,
	blend: 0.9,
} as const;

/**
 * The turn of the statue's facing to its own right from the line down the ridge to the gate, in
 * radians: it faces the camera from about 20 degrees off its line, as the concept's does, and its
 * flights leave it along that facing.
 */
export const STATUE_TURN = (15 * Math.PI) / 180;

/**
 * The ledge of rock under the statue's slab: its half length across the statue and half width along
 * its facing, in meters, a little past the slab's own; how far its flat top stands over the terrace;
 * how far its foot reaches below the lowest ground under it; how much its outline wanders, as a
 * share; how many points its outline has; and how far into it the top flight's last steps cut.
 */
export const LEDGE = {
	long: 4.8,
	wide: 3.2,
	rise: 0.4,
	foot: 0.35,
	rough: 0.06,
	points: 48,
	cut: 0.15,
} as const;

let ledgeLevel: number | undefined;

/** The height of the ledge's flat top: the terrace's own height and the ledge's rise. */
export function ledgeTop(): number {
	ledgeLevel ??= slopeHeight(TERRACE.x, TERRACE.z) + LEDGE.rise;
	return ledgeLevel;
}

/** The statue's facing, as a turn about y from +z: down its flights, off the gate's line. */
export const statueYaw = () =>
	Math.atan2(LANDING.x - TERRACE.x, LANDING.z - TERRACE.z) - STATUE_TURN;

/** One flight of steps: where it starts and ends on the ground, its height at each end and its steps. */
export interface Flight {
	readonly from: readonly [number, number];
	readonly to: readonly [number, number];
	readonly low: number;
	readonly high: number;
	readonly steps: number;
}

let flightList: readonly Flight[] | undefined;

/**
 * The four flights, found once: their ends from the landing, the gate's line and the statue's
 * facing, their heights from the slope and an even rise.
 */
export function flights(): readonly Flight[] {
	if (flightList) return flightList;
	const length = Math.hypot(LANDING.x - TERRACE.x, LANDING.z - TERRACE.z);
	// The gate's line, from the landing's middle up the ridge toward the statue.
	const [ax, az] = [(TERRACE.x - LANDING.x) / length, (TERRACE.z - LANDING.z) / length];
	const front: [number, number] = [LANDING.x - ax * STAIRS.gate, LANDING.z - az * STAIRS.gate];
	const back: [number, number] = [LANDING.x + ax * STAIRS.gate, LANDING.z + az * STAIRS.gate];
	// The statue's flights, along its facing from its middle out to the turn.
	const yaw = statueYaw();
	const [fx, fz] = [Math.sin(yaw), Math.cos(yaw)];
	const down = (d: number): [number, number] => [TERRACE.x + fx * d, TERRACE.z + fz * d];
	// The top flight climbs past the terrace's edge and cuts into the ledge's front, up to its top.
	const head = LEDGE.wide - LEDGE.cut;
	const middle = (STAIRS.reach + head) / 2;
	const top = ledgeTop();
	const [lower, turn, first, second] = STAIRS.steps;
	const rise = (top - LANDING.height) / (turn + first + second);
	const turned = LANDING.height + rise * turn;
	const rest = turned + rise * first;
	flightList = [
		{
			from: STAIRS.foot,
			to: front,
			low: slopeHeight(STAIRS.foot[0], STAIRS.foot[1]),
			high: LANDING.height,
			steps: lower,
		},
		{ from: back, to: down(STAIRS.reach), low: LANDING.height, high: turned, steps: turn },
		{
			from: down(STAIRS.reach),
			to: down(middle + STAIRS.rest / 2),
			low: turned,
			high: rest,
			steps: first,
		},
		{ from: down(middle - STAIRS.rest / 2), to: down(head), low: rest, high: top, steps: second },
	];
	return flightList;
}

/** How far a point lies in the band of bright moss beside a flight of steps, from 0 to 1. */
function stairBand(x: number, z: number): number {
	let band = 0;
	for (const flight of flights()) {
		const { t, side } = alongFlight(flight, x, z);
		if (t < -0.03 || t > 1.03) continue;
		const inside = smoothstep(side, STAIRS.half - 0.1, STAIRS.half + 0.05);
		const outside =
			1 - smoothstep(side, STAIRS.half + STAIRS.keep - 0.1, STAIRS.half + STAIRS.keep + 0.15);
		band = Math.max(band, inside * outside);
	}
	return band;
}

/** How far along a flight a point lies, from 0 at its foot to 1 at its head, and how far to its side. */
export function alongFlight(flight: Flight, x: number, z: number): { t: number; side: number } {
	const [dx, dz] = [flight.to[0] - flight.from[0], flight.to[1] - flight.from[1]];
	const length = Math.hypot(dx, dz);
	const [px, pz] = [x - flight.from[0], z - flight.from[1]];
	return { t: (px * dx + pz * dz) / (length * length), side: Math.abs(px * dz - pz * dx) / length };
}

/** The height of the land, apart from the creek's channel, with the landing and the flights laid. */
function landHeight(x: number, z: number): number {
	let height = slopeHeight(x, z);
	const level =
		1 -
		smoothstep(
			Math.hypot(x - LANDING.x, z - LANDING.z),
			LANDING.radius,
			LANDING.radius + LANDING.blend,
		);
	height += (LANDING.height - height) * level;
	// Under each flight the ground runs as an even ramp from its foot to its head, which the steps
	// sit on, and it blends back into the slope beside it and past its ends. Where two flights meet
	// at a turn, each holds the ground beside it, so every tread stays above its ground and every
	// slab's body below it.
	let ramp: { height: number; share: number; beside: boolean; side: number } | undefined;
	for (const flight of flights()) {
		const { t, side } = alongFlight(flight, x, z);
		const length = Math.hypot(flight.to[0] - flight.from[0], flight.to[1] - flight.from[1]);
		const past = Math.max(-t, t - 1, 0) * length;
		const keep = STAIRS.half + STAIRS.keep;
		const share =
			(1 - smoothstep(side, keep, keep + STAIRS.blend)) * (1 - smoothstep(past, 0, STAIRS.blend));
		if (share <= 0) continue;
		const level = flight.low + (flight.high - flight.low) * Math.min(Math.max(t, 0), 1);
		// A flight that the point lies beside holds it over one that the point lies past, and of two
		// that it lies beside, the one whose line it lies nearer.
		const beside = t >= 0 && t <= 1;
		const better =
			!ramp ||
			(beside && !ramp.beside) ||
			(beside === ramp.beside && (beside ? side < ramp.side : share > ramp.share));
		if (better) ramp = { height: level, share, beside, side };
	}
	if (ramp) height += (ramp.height - height) * ramp.share;
	return height;
}

/** The height of the land, apart from the creek's channel and the landing. */
/**
 * The knolls: outcrops of dark rock that break the lawns and the hill, with moss on their tops and
 * flat moss between them. A cell of a grid may hold one, off its middle; `share` is how many cells do,
 * `size` a knoll's half width from least to most, `height` its rise, `flank` the shares of its half
 * width that its steep and its gentle side take, `clear` how far they keep from the creek's middle,
 * as shares of its half width, and `rim` how low they stay beside the cliff's edge and how far in.
 * The statue's terrace stays level.
 */
const KNOLLS = {
	cell: 4.6,
	share: 0.62,
	size: [0.8, 2.3],
	height: [0.35, 1.25],
	flank: [0.3, 1],
	clear: [1.5, 2.3],
	rim: { low: 0.15, from: 0.6, to: 3 },
} as const;

/** A knoll: its middle, its half width, its turn's cosine and sine, and its rise, in meters. */
interface Knoll {
	x: number;
	z: number;
	half: number;
	c: number;
	s: number;
	rise: number;
}

/** The knoll of each cell that a point has asked about, by the cell's key, or none. */
const knolls = new Map<number, Knoll | undefined>();

/** The knoll that a cell of the grid holds, if it holds one. */
function knollOf(i: number, k: number): Knoll | undefined {
	const key = (i + 512) * 1024 + k + 512;
	if (knolls.has(key)) return knolls.get(key);
	let knoll: Knoll | undefined;
	if (knollShare(i, k, 5) <= KNOLLS.share) {
		const angle = knollShare(i, k, 3) * Math.PI * 2;
		const half = math.lerp(KNOLLS.size[0], KNOLLS.size[1], knollShare(i, k, 2) ** 1.4);
		const rise = math.lerp(KNOLLS.height[0], KNOLLS.height[1], knollShare(i, k, 4) ** 1.5);
		knoll = {
			x: (i + 0.15 + 0.7 * knollShare(i, k, 0)) * KNOLLS.cell,
			z: (k + 0.15 + 0.7 * knollShare(i, k, 1)) * KNOLLS.cell,
			half,
			c: Math.cos(angle),
			s: Math.sin(angle),
			rise: rise * (half / KNOLLS.size[1]) ** 0.5,
		};
	}
	knolls.set(key, knoll);
	return knoll;
}

/** How high the knolls lift the ground at a point, over the slope that they stand on. */
function knollHeight(x: number, z: number): number {
	const [ci, ck] = [Math.floor(x / KNOLLS.cell), Math.floor(z / KNOLLS.cell)];
	let ragged: number | undefined;
	let lift = 0;
	for (let i = ci - 1; i <= ci + 1; i++)
		for (let k = ck - 1; k <= ck + 1; k++) {
			const knoll = knollOf(i, k);
			if (!knoll) continue;
			const { half, c, s } = knoll;
			const [dx, dz] = [x - knoll.x, z - knoll.z];
			if (Math.abs(dx) > 1.5 * half || Math.abs(dz) > 1.5 * half) continue;
			const [along, across] = [dx * c + dz * s, 1.5 * (dz * c - dx * s)];
			// A broken outline, so no knoll reads as a round button.
			ragged ??= 0.3 * noise.fbm2(x * 0.9 + 51, z * 0.9 + 87, 3);
			const reach = Math.hypot(along, across) / half + ragged;
			if (reach >= 1) continue;
			// One side breaks off steeply and shows its rock; the other runs out into the moss.
			const facing = 0.5 + (0.5 * along) / Math.max(1e-3, Math.hypot(along, across));
			const flank = math.lerp(KNOLLS.flank[1], KNOLLS.flank[0], facing);
			lift = Math.max(lift, knoll.rise * smoothstep(1 - reach, 0, flank));
		}
	if (lift <= 0) return 0;
	const clear =
		smoothstep(fromStream(x, z), KNOLLS.clear[0], KNOLLS.clear[1]) *
		smoothstep(Math.hypot(x - TERRACE.x, z - TERRACE.z), TERRACE.top + 1, TERRACE.top + 2.5);
	if (clear <= 0) return 0;
	const edge = rimRadius(bearingOf(x, z)) - Math.hypot(x, z);
	const share =
		clear * math.lerp(KNOLLS.rim.low, 1, smoothstep(edge, KNOLLS.rim.from, KNOLLS.rim.to));
	// The tops are uneven and the sides broken, so the rock reads as crags.
	return lift * share * (1 + 0.3 * noise.fbm2(x * 0.9 + 5, z * 0.9, 3));
}

/** A share from 0 to 1 for one of a knoll's properties, the same on every device. */
function knollShare(i: number, k: number, property: number): number {
	let hash = Math.imul(i + 512, 0x27d4eb2d) ^ Math.imul(k + 512, 0x165667b1);
	hash = Math.imul(hash ^ ((property + 1) * 0x9e3779b1), 0x85ebca6b);
	hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
	return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000;
}

function slopeHeight(x: number, z: number): number {
	const d = fromStream(x, z);
	const across = Math.abs(z - streamZ(x));
	const rolling = 0.22 * noise.fbm2(x * 0.16 + 3, z * 0.16, 4) * smoothstep(d, 1.4, 3);
	const mounds =
		0.75 * Math.max(0, noise.fbm2(x * 0.09 + 7, z * 0.09, 3)) * smoothstep(across, 4, 8);
	const back = 0.7 * smoothstep(-z, -8, 16);
	// The near bank lies lower, so the opening view sees over it to the creek.
	const bank = z > streamZ(x) ? 0.3 : 0.42;
	let top = 0.48 + bank * smoothstep(d, 1.1, 2.6) + rolling + mounds + back;
	top = smoothMax(top, hill(x, z), 1.2) + knollHeight(x, z);
	// The gravel lies level, with the moss islands rising out of it as smooth mounds.
	const { edge } = gravelPlace(x, z);
	const gravel = 1 - smoothstep(edge, -0.2, 1.2);
	if (gravel <= 0) return top;
	let level = GRAVEL.height;
	for (const island of ISLANDS) {
		const t =
			1 - smoothstep(Math.hypot(x - island.x, z - island.z), island.r * 0.2, island.r + 0.3);
		level += island.h * t * t * (3 - 2 * t);
	}
	return top + (level - top) * gravel;
}

/** How near x lies to either lip: 1 up to `from` meters from the lip, 0 some meters up the creek. */
const nearLip = (x: number, from = 0.5) =>
	1 - smoothstep(Math.min(Math.abs(x - LIPS.west), Math.abs(LIPS.east - x)), from, 2.5);

/**
 * Where the creek's bank rises out of the bed, in half widths from the middle. At a lip it stands
 * steep and outside the fall's width, so the water leaves over the edge from side to side.
 */
const BANK = { from: 0.72, to: 1.32, lipFrom: 1, lipTo: 1.3 } as const;
function bankAt(x: number): { from: number; to: number } {
	const near = nearLip(x);
	return {
		from: BANK.from + (BANK.lipFrom - BANK.from) * near,
		to: BANK.to + (BANK.lipTo - BANK.to) * near,
	};
}

/**
 * The sill that the bed rises to at a lip: how deep it lies under the water, in meters, and the share
 * of the bed's unevenness that it keeps, and how far up the creek it lies level, in meters.
 */
const LIP_BED = { under: 0.2, uneven: 0.35, reach: 1.4 } as const;

/**
 * The seat that the ground's mesh leaves for the finer rock at each lip: how deep it lies, how far up
 * the creek it is whole and where it ends, in meters, how wide it is, in half widths, and the heights
 * over the water between which it ends on the banks, in meters: the finer rock covers the wet ground
 * alone, so a seat in the dry bank would show as a notch in the cliff's edge.
 */
export const LIP_SEAT = { deep: 0.62, whole: 0.5, ends: 1.1, wide: 1.3, dry: [0.02, 0.3] } as const;

/** How far the ground's mesh lies under the ground at a point of height `y`, to seat the rock at a lip, in meters. */
function lipSeat(x: number, y: number, z: number): number {
	const lip = x < 0 ? LIPS.west : LIPS.east;
	const slope = streamSlope(lip);
	const length = Math.hypot(1, slope);
	const [dx, dz] = [x - lip, z - streamZ(lip)];
	const back = Math.abs(dx + slope * dz) / length;
	const across = Math.abs(dz - slope * dx) / length / streamHalf(lip);
	return (
		LIP_SEAT.deep *
		(1 - smoothstep(back, LIP_SEAT.whole, LIP_SEAT.ends)) *
		(1 - smoothstep(across, LIP_SEAT.wide - 0.2, LIP_SEAT.wide - 0.05)) *
		(1 - smoothstep(y, WATER + LIP_SEAT.dry[0], WATER + LIP_SEAT.dry[1]))
	);
}

/**
 * How the ground rounds down into the rock along the rim: how far in from the edge it begins, how far
 * it falls by the edge and the share of both that is uneven, in meters; and the half widths from the
 * creek's middle over which it grows, so the banks at the lips stand as they are.
 */
const RIM_ROUND = { wide: 0.75, deep: 0.34, uneven: 0.45, beside: [1.5, 2.3] } as const;
/** No part of the rim lies nearer the cliff's middle than this, in meters. */
const RIM_LEAST = RIM * 0.75;

/** The rim's radius at even steps of the bearing, for the many points of the ground that ask for it. */
let rimTable: Float32Array | undefined;
const RIM_STEPS = 8192;

/** The rim's radius at a bearing, to within a few millimeters, from the table. */
function rimNear(bearing: number): number {
	rimTable ??= Float32Array.from({ length: RIM_STEPS + 1 }, (_, k) =>
		rimRadius((k / RIM_STEPS) * 2 * Math.PI - Math.PI),
	);
	const at = Math.min(RIM_STEPS - 1e-6, Math.max(0, (bearing / (2 * Math.PI) + 0.5) * RIM_STEPS));
	const k = Math.floor(at);
	return lerp(rimTable[k] as number, rimTable[k + 1] as number, at - k);
}

/** How far the ground has rounded down at a point, in meters: a quarter turn that ends at the rim. */
export function rimRound(x: number, z: number): number {
	const away = Math.hypot(x, z);
	if (away < RIM_LEAST - RIM_ROUND.wide * 2) return 0;
	const edge = rimNear(bearingOf(x, z)) - away;
	if (edge > RIM_ROUND.wide * 2) return 0;
	const clear = smoothstep(fromStream(x, z), RIM_ROUND.beside[0], RIM_ROUND.beside[1]);
	if (clear === 0) return 0;
	const vary = 1 + RIM_ROUND.uneven * noise.fbm2(x * 0.7 + 57, z * 0.7, 2) * 2;
	const t = 1 - edge / (RIM_ROUND.wide * vary);
	if (t <= 0) return 0;
	return clear * RIM_ROUND.deep * vary * (1 - Math.sqrt(1 - Math.min(t, 0.98) ** 2));
}

/**
 * How much further the ground rounds down at the edge of a round foot than at its middle, in meters:
 * how deep a wide plant on the rim sinks, so its low side does not hang over the slope.
 */
export function rimFall(x: number, z: number, reach: number): number {
	let most = 0;
	for (let k = 0; k < 16; k++) {
		const angle = (k / 16) * Math.PI * 2;
		most = Math.max(most, rimRound(x + Math.cos(angle) * reach, z + Math.sin(angle) * reach));
	}
	return Math.max(0, most - rimRound(x, z));
}

/** The height of the ground at a point, on the cliff's top. */
export function groundHeight(x: number, z: number): number {
	const d = fromStream(x, z);
	const cobbles = 0.07 * noise.fbm2(x * 0.9, z * 0.9, 3);
	const cut = -channelDepth(x) + cobbles;
	// At a lip no stone of the bed stands out of the water, so the sheet passes the edge whole.
	const sill = Math.min(-0.5 * LIP_BED.under, LIP_BED.uneven * cobbles - LIP_BED.under);
	const bed = cut + (sill - cut) * nearLip(x, LIP_BED.reach);
	const { from, to } = bankAt(x);
	return bed + (landHeight(x, z) - bed) * smoothstep(d, from, to) - rimRound(x, z);
}

/** The bearing of a point about the cliff's middle, from +x toward +z. */
export const bearingOf = (x: number, z: number) => Math.atan2(z, x);

/** True for a point on the cliff's top, inside its rim. */
export const onTop = (x: number, z: number) => Math.hypot(x, z) < rimRadius(bearingOf(x, z));

/**
 * The lowest that the camera may stand at a point, before its clearance: the ground over the cliff,
 * which lets it dip under the creek down to the bed; and past the rim, above the water's level and
 * the ground close round the walls, so it never enters the rock and never sees the water's view
 * from under its surface where there is no water, high over the cloud's tops.
 */
export function cameraFloor(x: number, z: number): number {
	const reach = Math.hypot(x, z) - rimRadius(bearingOf(x, z));
	if (reach < 0) return groundHeight(x, z);
	const past = WATER + OVER_WATER;
	return reach < WALL_REACH ? Math.max(groundHeight(x, z), past) : past;
}

/** Linear colors of the ground: autumn-olive moss, its darker and browner patches, soil and rock. */
const MOSS = [0.061, 0.064, 0.02];
const MOSS_DARK = [0.037, 0.043, 0.014];
/** The green of the moss mats that fill the hollows between the rock shelves. */
const MOSS_GREEN = [0.034, 0.044, 0.014];
const MOSS_BROWN = [0.074, 0.052, 0.017];
/** The light, yellow-green moss in the sunnier patches. */
const MOSS_LIGHT = [0.285, 0.21, 0.04];
/** The bright olive moss in the band beside each flight of steps, between the slabs and the walls. */
const MOSS_BRIGHT = [0.08, 0.086, 0.024];
const BED = [0.39, 0.46, 0.4];
/** The bed in the pool and along the creek's deep middle: gravel under a blue-green film of algae. */
const BED_DEEP = [0.17, 0.27, 0.255];
/** The bed close under the banks: wet gray-brown stones and silt. */
const BED_SHORE = [0.085, 0.076, 0.058];
const MUD = [0.06, 0.05, 0.035];
const STONE = [0.056, 0.055, 0.051];
/** The pale grey of the rock shelves that lie open between the moss. */
const PAVING = [0.105, 0.102, 0.096];
/**
 * The ground's tones that seed the palette's classes, for the class test: a grey rock, a dark
 * green and a gold. The rendered classes are measured in the round; these hold the intent.
 */
export const GROUND_CLASS_TONES = { grey: PAVING, dark: MOSS_GREEN, gold: MOSS_LIGHT } as const;

/** The shares of the ground's cover at a point: bare rock, moss mats and gold lichen. */
export interface GroundZones {
	shelf: number;
	mats: number;
	lichen: number;
}
/** A scratch for `groundColor` to read its zones into, so the vertex loop allocates nothing. */
const ZONES: GroundZones = { shelf: 0, mats: 0, lichen: 0 };

/**
 * How far moss covers the creek's bank whatever its slope, from 0 to 1: from the water's edge to the
 * top of the bank, in half widths from the creek's middle.
 */
const MOSSY_BANK = { from: [0.96, 1.04], to: [1.4, 1.75] } as const;
const mossyBank = (x: number, z: number): number => {
	const d = fromStream(x, z);
	return (
		smoothstep(d, MOSSY_BANK.from[0], MOSSY_BANK.from[1]) *
		(1 - smoothstep(d, MOSSY_BANK.to[0], MOSSY_BANK.to[1]))
	);
};

/**
 * The ground's cover at a point: broad shelves of bare rock break the lawn, as the concept's
 * ground shows rock between its moss; a low field picks the shelves, dark moss mats fill the
 * hollows between them, and gold lichen crusts the rock's tops and rims. The water keeps its bed.
 */
export function groundZones(x: number, z: number, y: number, out: GroundZones): void {
	const under = 1 - smoothstep(y, WATER - 0.25, WATER - 0.06);
	const shelf =
		smoothstep(noise.fbm2(x * 0.07 + 31, z * 0.07 - 7, 3), -0.08, 0.14) *
		(1 - under) *
		(1 - mossyBank(x, z));
	out.shelf = shelf;
	out.mats =
		(1 - shelf) * smoothstep(noise.fbm2(x * 0.16 - 17, z * 0.16 + 5, 3), -0.1, 0.3) * (1 - under);
	out.lichen =
		shelf *
		(0.32 + 0.45 * 4 * shelf * (1 - shelf)) *
		smoothstep(noise.fbm2(x * 0.45 + 11, z * 0.45, 2), 0, 0.35);
}

/**
 * The ground's color at a point, from its height and its slope, with its patches from noise: moss
 * over most of it, shelves of bare rock, dark moss mats in the hollows between them, and gold
 * lichen on the rock. Exported so the class test can sample where each zone lies.
 */
export function groundColor(x: number, z: number, y: number, slope: number, out: number[]): void {
	const wet = 1 - smoothstep(y, WATER - 0.12, WATER + 0.02);
	const under = 1 - smoothstep(y, WATER - 0.25, WATER - 0.06);
	const dark = smoothstep(noise.fbm2(x * 0.11 + 9, z * 0.11, 3), 0.02, 0.32);
	const brown = smoothstep(noise.fbm2(x * 0.19, z * 0.19 + 9, 3), 0.12, 0.38);
	// The rim's very edge is wet dark rock in broken patches, the lip's shoulders among them, so no
	// pale band of bed or mud runs along the cliff's edge and the edge never reads as one smooth strip.
	const edge =
		(1 - smoothstep(rimRadius(bearingOf(x, z)) - Math.hypot(x, z), 0.1, 0.75)) *
		(0.55 + 0.45 * noise.value2(x * 2.7, z * 2.7));
	// Under the water the bank's dark rock and the bed's gravel mix in tongues and patches of each size.
	const ragged =
		0.18 * noise.fbm2(x * 1.4 + 31, z * 1.4, 2) +
		0.55 * under * noise.fbm2(x * 2.6 + 57, z * 2.6, 3);
	const steep = smoothstep(slope + ragged, 0.42 - 0.12 * under, 0.72 + 0.2 * under);
	const rocky = Math.max(steep * (1 - 0.92 * mossyBank(x, z)), edge);
	const shade = 0.8 + 0.4 * noise.value2(x * 1.7, z * 1.7);
	const light = smoothstep(noise.fbm2(x * 0.15 + 21, z * 0.15 + 4, 3), 0.08, 0.4);
	const band = stairBand(x, z);
	groundZones(x, z, y, ZONES);
	const { shelf, mats, lichen: crust } = ZONES;
	// The hill reads darker and greyer than the lawns below it, as the concept's shaded slope does.
	const high = smoothstep(y, 1.5, 4.6);
	// The bed's cobbles: soft pale and dark shapes that show through the clear water, with no edge
	// sharp enough to read as a line.
	const pool = poolShare(x);
	const deep = Math.max(pool, 0.75 * (1 - smoothstep(fromStream(x, z), 0.15, 0.8)));
	const silt = smoothstep(fromStream(x, z), 0.66, 0.94);
	const cobble =
		0.78 +
		(0.3 + 0.5 * pool) * noise.fbm2(x * 2.1 + 41, z * 2.1, 2) -
		0.15 * noise.fbm2(x * 0.7 + 13, z * 0.7, 2);
	for (let c = 0; c < 3; c++) {
		const moss = (MOSS[c] as number) + ((MOSS_DARK[c] as number) - (MOSS[c] as number)) * dark;
		const browned = moss + ((MOSS_BROWN[c] as number) - moss) * brown * 0.7;
		const patchy = browned + ((MOSS_LIGHT[c] as number) - browned) * light * 0.15;
		const bright = patchy + ((MOSS_BRIGHT[c] as number) - patchy) * band;
		const shore = bright + ((MUD[c] as number) - bright) * wet;
		const clear = (BED[c] as number) + ((BED_DEEP[c] as number) - (BED[c] as number)) * deep;
		const gravel = clear + ((BED_SHORE[c] as number) - clear) * silt;
		const ground = shore + (gravel * cobble - shore) * under;
		const rockyHigh = Math.max(rocky, high * 0.25);
		const stone = ground + ((STONE[c] as number) - ground) * rockyHigh;
		const paved = stone + ((PAVING[c] as number) - stone) * shelf;
		const matted = paved + ((MOSS_GREEN[c] as number) - paved) * mats;
		const crusted = matted + ((MOSS_LIGHT[c] as number) - matted) * crust;
		out[c] = crusted * shade * (1 - 0.1 * high);
	}
}

/** The ground's slope over `step` meters each way about a point, in meters of height per meter along x and z. */
export const groundSlope = (x: number, z: number, step: number): readonly [number, number] => [
	(groundHeight(x + step, z) - groundHeight(x - step, z)) / (2 * step),
	(groundHeight(x, z + step) - groundHeight(x, z - step)) / (2 * step),
];

/**
 * The steepest ground that a loose stone rests on, in meters of height per meter, and the least
 * distance over which a small stone's slope is measured, in meters.
 */
const REST = { steepest: 0.55, step: 0.08 } as const;

/**
 * How a loose stone rests on the ground: turned about its own height by `turn`, and leaning with the
 * slope under it, so no side of it hangs in the air. Undefined where the ground is too steep to hold it.
 */
export function restOn(x: number, z: number, size: number, turn: number): Quat | undefined {
	const [sx, sz] = groundSlope(x, z, Math.max(size, REST.step));
	if (Math.hypot(sx, sz) > REST.steepest) return undefined;
	const [c, s] = [Math.cos(turn / 2), Math.sin(turn / 2)];
	// The shortest turn from up to the ground's normal, after the stone's own turn.
	const steep = Math.hypot(1, sx, sz);
	const length = Math.sqrt(2 * steep * (steep + 1));
	const [tx, tz, tw] = [-sz / length, sx / length, (steep + 1) / length];
	return [tx * c - tz * s, tw * s, tx * s + tz * c, tw * c];
}

/** The raked gravel's linear color. */
const RAKED = [0.31, 0.234, 0.194] as const;

/** The last point whose height was asked for, since its picture needs its height, tone and cover. */
const LAST = { x: Number.NaN, z: Number.NaN, y: 0 };
/** The ground's height at a point, computed once for calls in a row at the same point. */
export function sameHeight(x: number, z: number): number {
	if (x !== LAST.x || z !== LAST.z) {
		LAST.x = x;
		LAST.z = z;
		LAST.y = groundHeight(x, z);
	}
	return LAST.y;
}

/** How much of the ground at a point is raked gravel, from 0 to 1: none on the moss islands in it. */
function rakedAt(x: number, z: number): number {
	const inside = 1 - smoothstep(gravelPlace(x, z).edge, -0.15, 0.1);
	if (inside === 0) return 0;
	return inside * (1 - smoothstep(sameHeight(x, z), GRAVEL.height + 0.01, GRAVEL.height + 0.05));
}

/** Each scan's mean linear color, in the scans' order: moss, litter on soil, rock and gravel. */
const SCAN_MEANS = [
	[0.069, 0.13, 0.015],
	[0.138, 0.1, 0.072],
	[0.08, 0.072, 0.061],
	[0.27, 0.25, 0.185],
] as const;
/** The linear color of open ground: damp, dark litter, as the ground's own material draws it. */
const OPEN_GROUND = [0.046, 0.034, 0.018] as const;
/** The litter's share of open ground. */
const LITTER_SHARE = 0.55;
/** A scratch for the scans' shares at a point. */
const SHARES = [0, 0, 0, 0];

/**
 * What the ground multiplies its scans by at a point to reach its broad color there, for what stands
 * on it and wears it at its foot.
 */
export function groundTint(x: number, z: number, out: number[]): void {
	groundColor(x, z, sameHeight(x, z), 0, out);
	groundCover(x, z, SHARES);
	const raked = rakedAt(x, z);
	const open = (SHARES[1] as number) / LITTER_SHARE;
	for (let c = 0; c < 3; c++) {
		let mean = 0;
		for (let k = 0; k < 4; k++)
			mean += (SHARES[k] as number) * ((SCAN_MEANS[k] as readonly number[])[c] as number);
		const tone = lerp(out[c] as number, OPEN_GROUND[c] as number, open);
		out[c] = (tone + ((RAKED[c] as number) - tone) * raked) / mean;
	}
}

/**
 * The shares of the four scans on the ground at a point, in their order: moss, litter on soil, rock
 * and gravel, as the ground's own material lays them, without its fine patches.
 */
export function groundCover(x: number, z: number, out: number[]): void {
	const y = sameHeight(x, z);
	const shore = Math.max(1 - smoothstep(y, WATER - 0.12, WATER + 0.03), rakedAt(x, z));
	groundZones(x, z, y, ZONES);
	const open = ZONES.shelf * (1 - ZONES.mats) * (1 - shore);
	out[0] = 1 - shore - 0.7 * open;
	out[1] = LITTER_SHARE * open;
	out[2] = 0.15 * open;
	out[3] = shore;
}

/**
 * The raked lines of the gravel: the meters between two lines, how many closed rings run around
 * each island, and the texels of the map that steers them, one map over the band's box.
 */
const RAKE = { spacing: 0.24, rings: 6, texels: 512 } as const;
/** The box of the rake map on the ground: its corner and its size, in meters. */
const RAKE_BOX = { x: GRAVEL.from - 4, z: 4.5, size: GRAVEL.to - GRAVEL.from + 8 } as const;

/**
 * The map that steers the raked lines, over the gravel band's box: in red the distance from the
 * nearest island's rim, which the rings follow, in green the gravel's share of the ground, in blue
 * the distance across the band, which the long sweeps follow, and in alpha where the rings run.
 * Each phase is a smooth distance, so the map can be coarse and the shader draws the lines sharp.
 */
function rakeMap(textures: SketchContext['textures']) {
	const n = RAKE.texels;
	const data = new Float32Array(n * n * 4);
	const ringReach = RAKE.rings * RAKE.spacing;
	for (let j = 0; j < n; j++)
		for (let i = 0; i < n; i++) {
			const x = RAKE_BOX.x + ((i + 0.5) / n) * RAKE_BOX.size;
			// Rows run from the bottom up, toward -z.
			const z = RAKE_BOX.z + RAKE_BOX.size / 2 - ((j + 0.5) / n) * RAKE_BOX.size;
			const { across, edge } = gravelPlace(x, z);
			const ring = islandDistance(x, z);
			const k = (j * n + i) * 4;
			data[k] = Math.max(0, ring);
			data[k + 1] = (1 - smoothstep(edge, -0.03, 0.03)) * smoothstep(ring, -0.03, 0.03);
			data[k + 2] = across;
			data[k + 3] = ring < ringReach ? 1 : 0;
		}
	return textures.fromData({
		width: n,
		height: n,
		data,
		format: 'rgba16float',
		wrap: 'clamp',
	});
}

/**
 * The ground's surface: the scans of moss, leaf-strewn soil, rock and gravel, each in the tone that
 * the ground's colors give, and the raked gravel where the rake map lays it, with its lines lit as
 * small ridges and grooves. The colors' own hue tells moss from rock, since moss holds little blue.
 * Neighbouring scans meet by their heights, so their borders are uneven, as moss creeps over stone.
 * Soil and fallen leaves show where the moss thins, and the creek's bed and its shore are gravel.
 */
const groundWgsl = /* wgsl */ `
#import creek::ripple_light::{UNDER_WATER, ripple_light}
#import null3d::noise::{fbm3, value2, value3}

struct Uniforms { gravel: vec3f, spacing: f32, box: vec4f, water: f32, ripples: f32, bedLight: f32, relief: f32 }

var scanColor: texture_2d_array<f32>;
var scanDetail: texture_2d_array<f32>;
var rake: texture_2d<f32>;

/// Each scan's layer, the meters that one repeat covers, and its mean linear color.
const MOSS: i32 = 0;
const SOIL: i32 = 1;
const ROCK: i32 = 2;
const GRAVEL: i32 = 3;
const MOSS_TILE: f32 = 0.75;
const SOIL_TILE: f32 = 1.7;
const ROCK_TILE: f32 = 2.6;
const GRAVEL_TILE: f32 = 0.9;
const MOSS_MEAN: vec3f = vec3f(0.069, 0.13, 0.015);
const SOIL_MEAN: vec3f = vec3f(0.138, 0.1, 0.072);
const ROCK_MEAN: vec3f = vec3f(0.08, 0.072, 0.061);
const GRAVEL_MEAN: vec3f = vec3f(0.27, 0.25, 0.185);
/// The dry leaves and soil between the moss.
const SOIL_TONE: vec3f = vec3f(0.088, 0.062, 0.034);
/// Older litter, which has turned to dark humus.
const HUMUS_TONE: vec3f = vec3f(0.05, 0.041, 0.026);

/// How high the moss swells at a point, from 0 in a dip to 1 on a cushion: broad ones with small ones on
/// their backs.
fn swelling(at: vec2f) -> f32 {
    let broad = value2(at * 1.25 + 3.0);
    let small = value2(at * 3.4 + 19.0);
    return smoothstep(0.15, 0.85, 0.62 * broad + 0.38 * small);
}

/// The moss's soft cushions: the slope of their backs along x and z, and how deep the point lies in a
/// dip between them.
fn cushions(p: vec3f) -> vec3f {
    let reach = 0.07;
    let here = swelling(p.xz);
    let along = vec2f(swelling(p.xz + vec2f(reach, 0.0)), swelling(p.xz + vec2f(0.0, reach)));
    return vec3f((along - here) * (0.17 / reach), 1.0 - smoothstep(0.1, 0.5, here));
}

/// How deep each scan's relief is, in meters: the moss, the litter, the rock and the gravel.
const DEPTHS: vec4f = vec4f(0.007, 0.01, 0.03, 0.02);
/// The meters from the eye over which the relief flattens out.
const RELIEF_FAR: vec2f = vec2f(4.0, 9.0);

/// How far a scan's surface lies under its highest point, from 0 to 1, at a place on the ground.
fn sunken(at: vec2f, layer: i32, lod: f32) -> f32 {
    let k = 1.0 / vec4f(MOSS_TILE, SOIL_TILE, ROCK_TILE, GRAVEL_TILE)[layer];
    return 1.0 - textureSampleLevel(scanColor, scanColorSampler, select(at, at.yx, layer == SOIL) * k, layer, lod).a;
}

/// How far across the ground the view ray runs on before it meets the scan's own relief, for the way
/// it moves across the ground as it sinks through the whole depth.
fn relief_shift(at: vec2f, across: vec2f, layer: i32, lod: f32, steps: i32) -> vec2f {
    let step = 1.0 / f32(steps);
    var ray = 0.0;
    var deep = sunken(at, layer, lod);
    var before = deep;
    for (var i = 0; i < steps; i++) {
        if (ray >= deep) {
            break;
        }
        before = deep - ray;
        ray += step;
        deep = sunken(at + across * ray, layer, lod);
    }
    // The ray met the relief between its last two steps, where the two lines cross.
    let past = max(ray - deep, 0.0);
    let share = past / max(past + max(before, 0.0), 1e-4);
    return across * max(ray - share * step, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let n = normalize(input.normal);
    let tone = s.baseColor;
    let rakeUv = (p.xz - material.box.xy) / material.box.zw + vec2f(0.0, 0.5);
    let map = textureSample(rake, rakeSampler, vec2f(rakeUv.x, 1.0 - rakeUv.y));
    let raked = map.g;
    let dx = dpdx(p.xz);
    let dy = dpdy(p.xz);

    // The lines: rings round the islands, and sweeps along the band elsewhere.
    let phase = select(map.b, map.r, map.a > 0.5);
    let wave = cos(phase / material.spacing * 6.2831853);
    let slope = -sin(phase / material.spacing * 6.2831853) * 6.2831853 / material.spacing;
    // The phase's gradient on the ground, from its change across the pixel, gives the lines' tilt.
    let dp = vec2f(dpdx(phase), dpdy(phase));
    let det = dx.x * dy.y - dx.y * dy.x;
    let solved = select(vec2f(0.0), vec2f(dp.x * dy.y - dp.y * dx.y, dp.y * dx.x - dp.x * dy.x) / det, abs(det) > 1e-10);
    // Each phase is a distance, so its gradient is a unit; a jump between two phases is not.
    let grad = solved / max(1.0, length(solved));
    // Lines finer than a pixel fade, so the gravel never shimmers.
    let seen = 1.0 - smoothstep(0.3, 0.7, fwidth(phase) / material.spacing);

    // Each cover's share before the scans' heights roughen the borders.
    // The noise lies turned, in two sizes, so no border runs along its grid.
    let turned = vec3f(0.8 * p.x + 0.6 * p.z, p.y + 0.3 * p.x, 0.8 * p.z - 0.6 * p.x);
    let fine = 0.62 * value3(turned * 2.7) + 0.38 * value3(turned * 10.3 + 17.0) - 0.5;
    let patches = fbm3(p * 0.55, 3);
    let hue = tone.b / max(max(tone.r, tone.g), 1e-4);
    let shore = max(1.0 - smoothstep(material.water - 0.12, material.water + 0.03, p.y + 0.12 * fine), raked);
    let open = smoothstep(0.34, 0.72, hue + 0.42 * fine) * (1.0 - shore);
    let thin = 0.8 * smoothstep(0.34, 0.62, patches + 0.5 * fine) * (1.0 - shore) * (1.0 - open);
    // Moss creeps over the open rock in patches, and earth with needles and leaves gathers in the
    // hollows between them.
    let drift = value3(turned * 1.2 + 11.0) + 0.7 * fine;
    let creep = open * smoothstep(0.3, 0.46, drift) * smoothstep(0.6, 0.85, n.y);
    // The rock shows through the earth in a few broad places, and small stones lie in patches on it.
    let shown = (open - creep) * smoothstep(0.6, 0.74, value3(p * 0.7 + 23.0) + 0.3 * fine);
    // Earth lies on what faces up. It slides off a steep side, which stays bare rock.
    let holds = smoothstep(0.7, 0.88, n.y + 0.22 * fine);
    let gritty = holds * (open - creep - shown) * smoothstep(0.66, 0.78, value3(p * 1.9 + 5.0) + 0.3 * fine);
    let earth = (open - creep - shown - gritty) * holds;
    let pebbled = gritty + 0.4 * shown;
    let bed = shore + pebbled;
    let stony = open - creep - earth - pebbled;
    let bare = thin + earth;
    let grown = max(1.0 - shore - open - thin, 0.0) + creep;

    // The scans lie on the ground from above, and on a steep bank from the side it faces, so none
    // stretches down the slope. The face itself can be steeper than its smoothed normal, so the
    // steeper of the two decides, and the noise frays the border.
    let bankX = dpdx(p);
    let bankY = dpdy(p);
    let facing = cross(bankX, bankY);
    let face = abs(facing) / max(length(facing), 1e-12);
    let steep = min(n.y, face.y) + 0.25 * fine < 0.62;
    let sideways = face.x > face.z;
    var laidOn = select(p.xz, select(p.xy, p.zy, sideways), steep);
    let alongX = select(dx, select(bankX.xy, bankX.zy, sideways), steep);
    let alongY = select(dy, select(bankY.xy, bankY.zy, sideways), steep);

    // Close to the eye the scans have depth: the stones of the bed and the litter hide what lies behind
    // them. The cover that rules the point gives the relief, which flattens where two covers share it.
    let near = material.relief * (1.0 - smoothstep(RELIEF_FAR.x, RELIEF_FAR.y, length(input.relativePosition)));
    if (near > 0.0) {
        let shares = vec4f(grown, bare, stony, bed);
        let most = max(max(shares.x, shares.y), max(shares.z, shares.w));
        let layer = select(select(select(GRAVEL, ROCK, shares.z == most), SOIL, shares.y == most), MOSS, shares.x == most);
        let second = max(
            max(select(shares.x, 0.0, layer == MOSS), select(shares.y, 0.0, layer == SOIL)),
            max(select(shares.z, 0.0, layer == ROCK), select(shares.w, 0.0, layer == GRAVEL)),
        );
        let depth = near * DEPTHS[layer] * smoothstep(0.0, 0.9, most - second);
        let texels = f32(textureDimensions(scanColor).x) / vec4f(MOSS_TILE, SOIL_TILE, ROCK_TILE, GRAVEL_TILE)[layer];
        let footprint = min(max(length(alongX), 1e-6), max(length(alongY), 1e-6));
        // Relief finer than a pixel moves nothing.
        if (depth > footprint) {
            let view = input.viewDirection;
            let way = select(view.xz, select(view.xy, view.zy, sideways), steep);
            // The way across stays short in a view along the ground, where it would comb the borders.
            let sinks = max(dot(view, n), 0.35);
            let steps = i32(mix(18.0, 7.0, sinks));
            laidOn += relief_shift(laidOn, -way * depth / sinks, layer, max(log2(footprint * texels), 0.0), steps);
        }
    }

    var weights = vec4f(0.0);
    var moss = vec4f(0.0);
    var mossDetail = vec4f(0.5, 0.5, 1.0, 1.0);
    if (grown > 0.02) {
        let k = 1.0 / MOSS_TILE;
        moss = textureSampleGrad(scanColor, scanColorSampler, laidOn * k, MOSS, alongX * k, alongY * k);
        mossDetail = textureSampleGrad(scanDetail, scanDetailSampler, laidOn * k, MOSS, alongX * k, alongY * k);
        weights.x = grown * (0.35 + moss.a);
    }
    var soil = vec4f(0.0);
    var soilDetail = vec4f(0.5, 0.5, 1.0, 1.0);
    if (bare > 0.02) {
        let k = 1.0 / SOIL_TILE;
        soil = textureSampleGrad(scanColor, scanColorSampler, laidOn.yx * k, SOIL, alongX.yx * k, alongY.yx * k);
        soilDetail = textureSampleGrad(scanDetail, scanDetailSampler, laidOn.yx * k, SOIL, alongX.yx * k, alongY.yx * k);
        weights.y = bare * (0.5 + soil.a);
    }
    var rock = vec4f(0.0);
    var rockDetail = vec4f(0.5, 0.5, 1.0, 1.0);
    if (stony > 0.02) {
        let k = 1.0 / ROCK_TILE;
        rock = textureSampleGrad(scanColor, scanColorSampler, laidOn * k, ROCK, alongX * k, alongY * k);
        rockDetail = textureSampleGrad(scanDetail, scanDetailSampler, laidOn * k, ROCK, alongX * k, alongY * k);
        weights.z = stony * (0.25 + rock.a);
    }
    var gravel = vec4f(0.0);
    var gravelDetail = vec4f(0.5, 0.5, 1.0, 1.0);
    if (bed > 0.02) {
        let k = 1.0 / GRAVEL_TILE;
        gravel = textureSampleGrad(scanColor, scanColorSampler, laidOn * k, GRAVEL, alongX * k, alongY * k);
        gravelDetail = textureSampleGrad(scanDetail, scanDetailSampler, laidOn * k, GRAVEL, alongX * k, alongY * k);
        weights.w = bed * (0.45 + gravel.a);
    }
    // The covers that stand highest win, over a narrow band.
    let top = max(max(weights.x, weights.y), max(weights.z, weights.w));
    weights = max(weights - vec4f(top - 0.22), vec4f(0.0));
    weights /= max(weights.x + weights.y + weights.z + weights.w, 1e-4);

    // The moss's green is held back, so it keeps the garden's olive.
    let green = moss.rgb / MOSS_MEAN;
    var muted = mix(vec3f(dot(green, vec3f(0.3, 0.6, 0.1))), green, 0.35);
    // Several mosses share the ground: fresh green, deep green and gold, each in cushions of its own,
    // and a little of it has turned brown.
    let kinds = value3(p * 0.8 + 41.0) + 0.5 * (value3(p * 2.9 + 13.0) - 0.5);
    muted *= mix(vec3f(0.74, 0.88, 0.5), vec3f(1.16, 1.18, 0.56), smoothstep(0.3, 0.48, kinds));
    muted *= mix(vec3f(1.0), vec3f(1.38, 1.05, 0.7), smoothstep(0.5, 0.68, kinds));
    muted *= mix(vec3f(1.0), vec3f(0.95, 0.62, 0.66), 0.7 * smoothstep(0.66, 0.84, value3(p * 1.3 + 7.0)));
    // The hollows between the cushions of moss lie in shade.
    muted *= mix(0.6, 1.3, smoothstep(0.45, 0.95, moss.a));
    // Moss that thins out toward the soil or stands on rock keeps its own color, not the rock's.
    let olive = mix(tone, vec3f(0.076, 0.067, 0.018), smoothstep(0.3, 0.6, hue));
    let groove = 1.0 - 0.28 * seen * (0.5 - 0.5 * wave);
    // The open rock is weathered: warmer and darker than its tone, with stains that vary over meters.
    // A steep face sheds its soil, so it keeps the rock's own grey.
    let weathered = dot(tone, vec3f(0.3, 0.6, 0.1)) * mix(vec3f(0.6, 0.57, 0.53), vec3f(0.62, 0.47, 0.32), holds);
    let stone = mix(tone * 0.5, weathered, 0.55 + 0.45 * smoothstep(0.35, 0.7, value3(p * 0.8 + 3.0)));
    let laid = mix(mix(stone, tone, shore), material.gravel * groove, raked);
    let litter = mix(HUMUS_TONE, SOIL_TONE, smoothstep(0.3, 0.68, value3(p * 0.9 + 31.0) + 0.35 * fine));
    s.baseColor = weights.x * olive * muted
        + weights.y * litter * soil.rgb / SOIL_MEAN
        + weights.z * stone * rock.rgb / ROCK_MEAN * mix(0.4, 1.0, smoothstep(0.25, 0.75, rock.a))
        + weights.w * laid * mix(vec3f(1.0), gravel.rgb / GRAVEL_MEAN, 0.7);
    s.baseColor *= 0.8 + 0.4 * value3(p * 0.45);
    // The open ground holds the damp under its litter, so it lies darker than the lawns, in patches.
    s.baseColor *= mix(vec3f(1.0), vec3f(0.62, 0.6, 0.5) * (0.75 + 0.7 * value3(p * 1.4 + 21.0)), open);

    let d = weights.x * vec4f((mossDetail.xy - 0.5) * 1.6 + 0.5, mossDetail.z, 0.5 + 0.5 * mossDetail.w) + weights.y * vec4f(soilDetail.yx, soilDetail.zw)
        + weights.z * rockDetail + weights.w * gravelDetail;
    let t = d.xy * 2.0 - 1.0;
    let ridge = 0.02 * seen * raked * slope;
    let swell = weights.x * cushions(p);
    let bent = normalize(n + vec3f(t.x, 0.0, t.y) - vec3f(grad.x, 0.0, grad.y) * ridge - vec3f(swell.x, 0.0, swell.y));
    // The dips between the cushions see less light.
    s.baseColor *= 1.0 - 0.45 * swell.z;
    s.normal = bent;
    s.diffuseNormal = bent;
    s.ambientNormal = bent;
    // The shore stays wet: darker, and a little smoother than the dry ground, too rough for a white glint.
    let wet = (1.0 - smoothstep(material.water + 0.02, material.water + 0.2, p.y + 0.15 * fine)) * (1.0 - raked);
    s.baseColor *= 1.0 - 0.4 * wet;
    // Under the water the ripples gather the sun into a moving net, which sinks away with the depth.
    let sunk = material.water - p.y;
    if (material.ripples > 0.0 && sunk > 0.0) {
        s.baseColor *= ripple_light(p, n, sunk, max(length(dx), length(dy)), material.ripples, engine_frame.sun_direction.xyz, frame.time);
    }
    // Seen through water the bed is darker, and it has next to no shine of its own.
    s.baseColor *= mix(1.0, UNDER_WATER * material.bedLight, smoothstep(0.0, 0.25, sunk));
    // The ground is dry litter, moss and weathered rock, so a sun ahead lays no shine on it. Only the
    // band at the water's edge stays wet.
    let dry = mix(max(d.z, 0.72), 1.0, 0.85 * open);
    s.roughness = mix(mix(dry, 0.58, 0.75 * wet), 1.0, smoothstep(-0.01, 0.04, sunk));
    s.occlusion = d.w;
    s.occlusionDirect = 1.0;
    return s;
}
`;

/** The cliff's top: the vertices of its rim in order, which the walls hang from. */
export interface Land {
	/** The rim's vertices, x, y and z, in order up the bearings: where the walls hang from. */
	readonly rim: Float32Array;
	/** The ground itself, which the bounce light's bake tells from the stream's level sheet. */
	readonly ground: Mesh;
	/**
	 * Sets the light on the bed under the water: how strongly the sun, through the water's ripples,
	 * draws its moving net there, from 0, and how much of the scene's light the bed takes, as a factor.
	 */
	setBed(ripples: number, light: number): void;
	/** Turns the depth that the ground's scans have close to the eye on or off. */
	setRelief(on: boolean): void;
}

/** How far apart a quad's two diagonals pass, in meters, before its split makes a difference. */
const SPLIT_SEEN = 0.002;

/**
 * Splits each quad of the ground's grid along the diagonal that lies nearer the real ground. A grid
 * split one way everywhere folds against a bank that runs across it, which shows as saw teeth along
 * the water's edge.
 */
function splitAlongGround(positions: Float32Array, indices: Uint32Array): void {
	const at = (v: number, c: number) => positions[v * 3 + c] as number;
	/** True where the triangle faces up, so it does not fold back over its neighbor. */
	const up = (i: number, j: number, k: number) =>
		(at(j, 2) - at(i, 2)) * (at(k, 0) - at(i, 0)) > (at(j, 0) - at(i, 0)) * (at(k, 2) - at(i, 2));
	for (let q = 0; q < indices.length; q += 6) {
		const a = indices[q] as number;
		const c = indices[q + 1] as number;
		const b = indices[q + 2] as number;
		const d = indices[q + 5] as number;
		const now = (at(b, 1) + at(c, 1)) / 2;
		const other = (at(a, 1) + at(d, 1)) / 2;
		if (Math.abs(now - other) < SPLIT_SEEN) continue;
		const real = groundHeight(
			(at(a, 0) + at(b, 0) + at(c, 0) + at(d, 0)) / 4,
			(at(a, 2) + at(b, 2) + at(c, 2) + at(d, 2)) / 4,
		);
		if (Math.abs(real - other) >= Math.abs(real - now) || !up(a, c, d) || !up(a, d, b)) continue;
		// The same quad, wound the same way, along its other diagonal.
		indices[q + 2] = d;
		indices[q + 3] = a;
		indices[q + 4] = d;
		indices[q + 5] = b;
	}
}

/** The ground's arrays at a detail of `quads`, and its rim's vertices in order up the bearings. */
export function landArrays(quads: number): { arrays: MeshArrays; rim: Float32Array } {
	// The scans lie by the place in the world, so the mesh keeps no texture coordinates.
	const { uvs: _, ...arrays } = terrain({
		size: RIM * 2,
		quads,
		tile: 1,
		height: groundHeight,
		color: groundColor,
		outline: rimRadius,
	});
	const positions = arrays.positions as Float32Array;
	splitAlongGround(positions, arrays.indices as Uint32Array);
	for (let v = 0; v < positions.length; v += 3)
		(positions[v + 1] as number) -= lipSeat(
			positions[v] as number,
			positions[v + 1] as number,
			positions[v + 2] as number,
		);
	const edge = terrainEdge(quads);
	const rim = new Float32Array(edge.length * 3);
	edge.forEach((v, k) => {
		rim.set(positions.subarray(v * 3, v * 3 + 3), k * 3);
	});
	return { arrays, rim };
}

/** The points of the line that places what stands on the rim, and the bearing that the rim starts from. */
const RIM_LINE = { points: 1024, from: -0.75 * Math.PI } as const;

/**
 * The rim at even bearings, as the ground's own rim runs, but with the same points whatever the ground's
 * detail: what takes its place from it stands alike on every device.
 */
export function rimLine(): Float32Array {
	const line = new Float32Array(RIM_LINE.points * 3);
	for (let k = 0; k < RIM_LINE.points; k++) {
		const bearing = RIM_LINE.from + (2 * Math.PI * k) / RIM_LINE.points;
		const reach = rimRadius(bearing);
		const [x, z] = [Math.cos(bearing) * reach, Math.sin(bearing) * reach];
		const y = groundHeight(x, z);
		line.set([x, y - lipSeat(x, y, z), z], k * 3);
	}
	return line;
}

/** Makes the ground's mesh, whose detail grows with the preset, and its material. */
export function createLand(
	{ scene, geometry, materials, textures, quality }: SketchContext,
	quads: number,
	scans: Scans,
): Land {
	const { arrays, rim } = landArrays(quads);
	// The tier's weak GPUs draw the ground with the engine's plain lit material over its own vertex
	// colors, without the scan layers, their borders and their noise.
	const plain = scans.plain || quality.governor.lowest;
	const material =
		scans.plain || quality.governor.lowest
			? materials.standard({ vertexColors: true, roughness: 1 })
			: materials.shader({
					wgsl: groundWgsl,
					vertexColors: true,
					roughness: 1,
					uniforms: {
						gravel: [...RAKED],
						spacing: RAKE.spacing,
						box: [RAKE_BOX.x, RAKE_BOX.z, RAKE_BOX.size, RAKE_BOX.size],
						water: WATER,
						ripples: 0,
						bedLight: 1,
						relief: 0,
					},
					textures: {
						scanColor: scans.color,
						scanDetail: scans.detail,
						rake: rakeMap(textures),
					},
				});
	const ground = scene.createMesh({
		mesh: geometry.fromArrays(arrays),
		material,
		receiveShadows: true,
		castShadows: true,
	});
	// The bed's light, kept and written in place, so a change of hour allocates nothing.
	const bed = { ripples: 0, bedLight: 1 };
	return {
		rim,
		ground,
		setBed(ripples, light) {
			if (ripples === bed.ripples && light === bed.bedLight) return;
			bed.ripples = ripples;
			bed.bedLight = light;
			if (!plain) material.set(bed);
		},
		setRelief(on) {
			if (!plain) material.set({ relief: on ? 1 : 0 });
		},
	};
}
