// The cliff's walls: grey-green volcanic rock that hangs from the rim of the land and runs down into
// the sea of cloud. The rock breaks into upright pillars and buttresses of uneven width, each split
// into flat vertical facets, and cut by deep black cracks and chimneys. Each pillar steps in and out
// down its height in blocks, each block's face its own way, which leaves ledges, overhangs and an
// angular, craggy face; under the turf a band of dark soil and roots hides the join. A fringe of
// mossy rocks along the rim juts out over the wall, so the land's edge reads as broken rock. The wall
// is one mesh in code: its top row is the land's own rim, vertex for vertex, so the two meet with no
// seam, and every noise along the rim reads round a circle, so the ring of columns closes on itself.
// Its rows spread out with depth, fine where the camera sees the rock and coarser down in the cloud.
import { type InstanceBatch, type MeshArrays, math, type SketchContext } from '@null3d/engine';
import { Noise, random, rock } from '../../lib/procedural';
import { CLOUD_TOP, FALL, LIPS, rimLine, streamHalf, streamZ, WALL_REACH } from './land';
import type { WallKind } from './plants';
import { mossy, TEXTURED_MOSS } from './stones';
import { mossyRock, type Scans, standRock } from './surfaces';
import { createTurf, type Lip, SOD } from './turf';
import type { Spot } from './valley';

/** How far the walls run down below the water's height, in meters: well into the cloud. */
export const WALL_FOOT = -44;
/** The rows of vertices from the rim down to the foot. */
const ROWS = 96;
/**
 * How the rows spread: a power above 1 packs them toward the rim. Most of them share the depth that
 * can show over the cloud, in meters, so the outline against it stays fine, and the last few span
 * the rest of the way down.
 */
const ROW_SPREAD = { power: 1.15, shown: 18, share: 0.88 } as const;

/** How far down the wall a row lies, in meters, for the wall's whole height. */
function rowDepth(row: number, height: number): number {
	const { power, shown, share } = ROW_SPREAD;
	const at = row / ROWS;
	if (at <= share) return shown * (at / share) ** power;
	return shown + (height - shown) * ((at - share) / (1 - share));
}
/** The narrowest and widest pillar, in meters along the rim. */
const PILLAR = [2.6, 6.2] as const;
/** How deep the cracks between the pillars cut into the rock, in meters. */
const CRACK = [2.2, 3.8] as const;
/** The share of each side of a pillar that its gap spans: a cleft with room for moss on its sides. */
const CRACK_SPAN = 0.3;
/** How far a pillar's middle rounds out past its sides, as a share of its width. */
const ROUND = 0.16;
/** The share of pillars that stand out as buttresses, and how far, in meters. */
const BUTTRESS = { share: 0.26, out: [0.8, 1.7] as const } as const;
/** The shortest and tallest block that a pillar steps by, in meters. */
const BLOCK = [1.6, 5.5] as const;
/** How far a block's foot wanders up and down across its pillar, in meters. */
const BLOCK_WAVE = 1.8;
/** How far a block stands out from or back into its pillar, and how far its face tilts across it. */
const STEP = 1.2;
const TILT = 0.55;
/**
 * How far the rock's face stands back under the rim's line, in meters, so the land's edge overhangs
 * the rock, as soil and roots do on the concept's rim.
 */
const UNDERCUT = 0.85;
/**
 * How deep and wide the black chimneys cut into the face, in meters and as a noise's threshold: a
 * chimney runs near upright down the wall, so it stays a slot at every height, as the concept's
 * cracks do.
 */
const CHIMNEY = { depth: 1.6, cut: 0.05 } as const;
/** How far the rock teeth under the rim jut out in places, in meters, and the depths they span. */
const RIM_TEETH = { out: 1.3, from: 0.25, to: [1.2, 4.2] as const } as const;
/** How far the soil and root band under the turf reaches down the rock, in meters. */
const SOIL = { depth: 0.75 } as const;
/**
 * The rock round each lip: how far past the fall's width on each side the rock still follows the
 * water down, in meters; the share of the creek's half width where no buttress may stand proud enough
 * to hide the fall; how far the rock stands proud there, in meters, the share of any crag past that
 * which folds back into the wall as a hollow instead, and how deep the hollows go, so no crack opens
 * into a black slot beside the white water.
 */
const LIP_RECESS = {
	margin: 0.4,
	clear: 2.6,
	proud: 0.15,
	fold: 0.6,
	deep: 1.1,
} as const;
/**
 * Under each fall the rock follows the water down, so the fall drops against the dark wall as the
 * concept's do. The water's back stands out from the lip's line about `reach` times the fall's
 * speed times the depth over 2 m to the `power`, as the water add-on's fall does (at 1.2 m/s, 0.6 m
 * out 2 m down and 1.3 m out 13 m down), and the rock stands `gap` meters behind it, with
 * hollows up to `hollow` meters deep.
 */
const HUG = { reach: 0.5, power: 0.41, gap: 0.3, hollow: 0.3 } as const;
/** How deep the upright fissures cut into the face beside each lip, and how far its ledges step. */
const LIP_BREAK = { fissure: 0.7, ledge: 0.45 } as const;
/**
 * How far the rock spreads outward per meter of depth: the cliff widens toward its foot, so the
 * walls run on down into the cloud from the opening camera, as the concept's do, rather than ending
 * in an outline over it.
 */
const FLARE = 0.06;
/**
 * How far the lower wall steps out toward the cloud, in meters, and the depths it grows in over: the
 * island's base stands out below the crags, so the opening view's bottom rows see dark rock rather
 * than past the wall at the cloud.
 */
const LOWER = { out: 0, from: 3.5, to: 10 } as const;
/**
 * How far the wall may step back under the rock that stands above it, in meters, and the depths below
 * the rim over which that holds: past the soil and the teeth, the wall never hangs over open air, so
 * no crag shows an underside where it meets the cloud.
 */
const HANG = { most: 0.6, from: 0.8, to: 2.6 } as const;

const noise = new Noise(53);
const { smoothstep } = math;

/** One block of a pillar: its foot below the rim, how far it stands out, and its face's tilt. */
interface Block {
	foot: number;
	step: number;
	tilt: number;
	/** How light its face reads, from 0 for charcoal to 1 for the lightest grey-brown. */
	tone: number;
}

/** One pillar: where it starts along the rim, its width, its crack's depth and its blocks. */
interface Pillar {
	start: number;
	width: number;
	crack: number;
	/** How far the whole pillar stands out, in meters: a buttress stands well out. */
	out: number;
	blocks: Block[];
}

/** Splits the rim's length into pillars of uneven width, each with its own run of blocks. */
export function pillars(length: number): Pillar[] {
	const next = random(57);
	const list: Pillar[] = [];
	let at = 0;
	while (at < length) {
		const buttress = next() < BUTTRESS.share;
		const width = (PILLAR[0] + (PILLAR[1] - PILLAR[0]) * next() ** 1.3) * (buttress ? 1.3 : 1);
		const blocks: Block[] = [];
		let foot = 0;
		while (foot < -WALL_FOOT + 10) {
			foot += BLOCK[0] + (BLOCK[1] - BLOCK[0]) * next();
			blocks.push({
				foot,
				step: (next() * 2 - 1) * STEP,
				tilt: (next() * 2 - 1) * TILT,
				tone: next(),
			});
		}
		const out = buttress ? BUTTRESS.out[0] + (BUTTRESS.out[1] - BUTTRESS.out[0]) * next() : 0;
		list.push({ start: at, width, crack: CRACK[0] + (CRACK[1] - CRACK[0]) * next(), out, blocks });
		at += width;
	}
	// The last pillar closes the ring: it stretches to meet the first.
	const last = list[list.length - 1] as Pillar;
	last.width = length - last.start;
	return list;
}

/**
 * Noise at a place along the rim, read round a circle whose length is the rim's, so the ring closes
 * on itself: `scale` sets the noise's cells per meter along the rim, and `y` the place down it.
 */
export function aroundNoise(
	along: number,
	length: number,
	scale: number,
	y: number,
	octaves: number,
): number {
	const angle = (along / length) * Math.PI * 2;
	const radius = (length * scale) / (Math.PI * 2);
	return noise.fbm3(Math.cos(angle) * radius, y, Math.sin(angle) * radius, octaves);
}

/**
 * How far the rock stands out from the rim's line at a place along the rim and a depth below it, in
 * meters; the part of that which its small crags and fissures make; how far a gap between two pillars
 * cuts in there; how deep in a crack the place lies, from 0 on a face to 1 in a crack's back; and how light
 * the block there reads.
 */
export function relief(
	list: readonly Pillar[],
	length: number,
	along: number,
	depth: number,
): { offset: number; fine: number; gap: number; crack: number; tone: number } {
	// The cracks wander a little down the wall, so no pillar is ruled straight.
	const wander = 0.9 * aroundNoise(along, length, 0.05, depth * 0.06 + 3, 3);
	const at = (((along + wander) % length) + length) % length;
	let low = 0;
	let high = list.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((list[mid] as Pillar).start <= at) low = mid;
		else high = mid - 1;
	}
	const pillar = list[low] as Pillar;
	const t = (at - pillar.start) / pillar.width;
	// A cleft at each side of the pillar, steep toward its back: black gaps between the columns.
	const side = Math.abs(t * 2 - 1);
	const crack = smoothstep(side, 1 - CRACK_SPAN, 1) ** 1.5;
	// The blocks end along uneven lines, so no foot cuts the cliff's outline off level.
	const level = Math.max(
		0,
		depth + BLOCK_WAVE * aroundNoise(along, length, 0.7, depth * 0.1 + 29, 3),
	);
	let index = 0;
	while (index < pillar.blocks.length - 1 && (pillar.blocks[index] as Block).foot < level) index++;
	const block = pillar.blocks[index] as Block;
	const above = index === 0 ? undefined : (pillar.blocks[index - 1] as Block);
	// A block's foot steps sharply into the next one, which leaves a ledge or an overhang there.
	const into = smoothstep(level - (above?.foot ?? 0), 0, 0.3);
	// Each pillar breaks into a few flat vertical facets, each of its own depth, so the face shows
	// sharp ridges instead of one rounded flute.
	const slice = Math.min(3, Math.floor(t * 4));
	const facetOf = (b: Block) =>
		noise.value3(slice * 3.1, b.foot * 0.7 + 11, pillar.start * 1.3) * 0.45;
	const face = (b: Block | undefined) =>
		b ? b.step + b.tilt * (t - 0.5) * pillar.width * 0.5 + facetOf(b) : 0;
	const step = face(above) + (face(block) - face(above)) * into;
	// Black chimneys: deep slots that run near upright down the face, so they stay black at every
	// height and split the wall into crags, as the concept's cracks do.
	const chimney =
		1 - smoothstep(Math.abs(aroundNoise(along, length, 0.2, depth * 0.04 + 61, 3)), 0, CHIMNEY.cut);
	// Rock teeth just under the rim, which jut past the land's edge in places, so the rim breaks
	// into rock rather than running as one clean bevel.
	const tooth =
		Math.max(0, aroundNoise(along, length, 0.9, depth * 0.6 + 71, 3)) *
		smoothstep(depth, 0, RIM_TEETH.from) *
		(1 - smoothstep(depth, RIM_TEETH.to[0], RIM_TEETH.to[1]));
	// Broad flat facets of the pillar's own, so no face rounds into a flute.
	const facet = Math.round(aroundNoise(along, length, 0.4, depth * 0.2 + 83, 2) * 2) / 2;
	const crags =
		0.55 * aroundNoise(along, length, 0.28, depth * 0.35, 4) +
		0.5 * Math.abs(aroundNoise(along, length, 1.2, depth * 1.2 + 7, 3)) +
		0.1 * aroundNoise(along, length, 4, depth * 4 + 2, 2) +
		0.55 * facet;
	const bulge = 1.5 * aroundNoise(along, length, 0.025, depth * 0.035 + 11, 3);
	// Sharp crests and thin black fissures across the faces, which make the rock craggy close up.
	const crest =
		0.22 *
		Math.max(0, 1 - 2.2 * Math.abs(aroundNoise(along, length, 2.4, depth * 2.4 + 17, 2))) ** 4;
	const fissure =
		1 - smoothstep(Math.abs(aroundNoise(along, length, 1.6, depth * 1.1 + 23, 2)), 0, 0.045);
	const tone = above ? above.tone + (block.tone - above.tone) * into : block.tone;
	// The lowest wall's fine relief fades, so its columns meet the cloud as broad blocks, not as a
	// fringe of narrow spikes. The pillars and their blocks still stand.
	const deep = 1 - 0.5 * smoothstep(depth, 8, 14);
	const fine = deep * (crags + crest - 0.2 * fissure);
	const gap = pillar.crack * crack + CHIMNEY.depth * chimney;
	return {
		fine,
		gap,
		offset:
			pillar.out +
			ROUND * pillar.width * (0.5 - side ** 2) +
			step +
			fine +
			bulge +
			RIM_TEETH.out * tooth -
			gap -
			UNDERCUT,
		crack: Math.max(crack, 0.9 * chimney, 0.9 * fissure),
		tone,
	};
}

/** Linear colors of the rock: near-black faces, a dark grey on the lighter ones. */
const CHARCOAL = [0.025, 0.0238, 0.0226];
const GREY_BROWN = [0.066, 0.0598, 0.0535];
/**
 * The share of the rock's color that its deepest cracks keep. The scene's own shade and bounced light
 * darken a hollow further, so a crack never turns into a black patch.
 */
const CRACK_TONE = 0.37;
/** Linear color of the soil and roots that hang under the turf at the rim: dark earth. */
const SOIL_TONE = [0.07, 0.052, 0.032];

/** Linear color of the moss that runs down the sides of the gaps between the pillars. */
const GAP_MOSS = [0.064, 0.062, 0.013];
/**
 * The moss that hangs over the wall's top edge: how deep it reaches down the rock at the most, in
 * meters, and the size of the noise that breaks its foot into tongues, in cells to a meter.
 */
const DRAPE = { reach: 2.4, scale: 0.75 } as const;

/**
 * Builds the wall's arrays from the rim's vertices, in order up the bearings.
 *
 * @param rows The rows to build from the rim down: all by default.
 */
export function wallArrays(rim: Float32Array, rows = ROWS): MeshArrays {
	const count = rim.length / 3;
	// The length along the rim at each vertex, which places the pillars.
	const along = new Float32Array(count + 1);
	for (let k = 1; k <= count; k++) {
		const a = (k - 1) * 3;
		const b = (k % count) * 3;
		along[k] =
			(along[k - 1] as number) +
			Math.hypot(
				(rim[b] as number) - (rim[a] as number),
				(rim[b + 2] as number) - (rim[a + 2] as number),
			);
	}
	const length = along[count] as number;
	const list = pillars(length);
	// The last column repeats the first, so the ring closes.
	const columns = count + 1;
	const vertices = columns * (rows + 1);
	const positions = new Float32Array(vertices * 3);
	const colors = new Float32Array(vertices * 3);
	// How far each vertex stands out from the rim's line.
	const shifts = new Float32Array(vertices);
	// How far out the wall has stood so far down each column.
	const furthest = new Float32Array(columns).fill(-Infinity);
	for (let row = 0; row <= rows; row++) {
		for (let column = 0; column < columns; column++) {
			const k = (column % count) * 3;
			const [x, top, z] = [rim[k] as number, rim[k + 1] as number, rim[k + 2] as number];
			const depth = rowDepth(row, top - WALL_FOOT);
			const y = top - depth;
			const run = along[column % count] as number;
			const { offset, fine, gap, crack, tone } = relief(list, length, run, depth);
			// Under each lip the rock stays behind the falling water, and on round either side no
			// buttress stands proud enough to hide the fall.
			const { clear, hug } = lipShares(x, z);
			const raw = offset + UNDERCUT;
			// A crag that would stand proud folds back into the wall as a hollow, so the face beside the
			// fall stays broken and still never stands out far enough to hide it.
			const folded =
				raw > LIP_RECESS.proud
					? LIP_RECESS.proud - LIP_RECESS.fold * (raw - LIP_RECESS.proud)
					: raw;
			// The deep cracks close up there, and keep their small crags.
			const pressed = Math.max(folded, 0.3 * fine - LIP_RECESS.deep);
			// Beside the lip the face breaks into blocks: deep upright fissures and stepped ledges,
			// all cut into the wall, so it reads as broken rock and still stands back from the fall.
			const fissure =
				1 - smoothstep(Math.abs(aroundNoise(run, length, 0.7, depth * 0.3 + 41, 2)), 0, 0.12);
			const ledge = Math.round(aroundNoise(run, length, 0.45, depth * 0.5 + 47, 2) * 4) / 4;
			const broken = pressed - LIP_BREAK.fissure * fissure - LIP_BREAK.ledge * (ledge + 0.5);
			const flush = offset + (Math.min(broken, pressed) - offset) * clear;
			// Under each fall the same broken rock stands a little behind the water at the nearest.
			const behind = FALL.speed * HUG.reach * (depth / 2) ** HUG.power - HUG.gap;
			// The deeper a hollow would go there, the less it gains, so the rock keeps close to the water.
			const hollow = Math.max(0, behind - flush);
			const near = behind - HUG.hollow * (1 - Math.exp(-hollow / HUG.hollow));
			const shaped = flush + (near - flush) * hug;
			// The rock starts at the rim's own line, and its relief, its teeth and its cracks grow in
			// just below the land's edge.
			const grow = smoothstep(depth, 0, 0.55);
			const lower = LOWER.out * smoothstep(depth, LOWER.from, LOWER.to);
			const flared = shaped + (FLARE * depth + lower) * (1 - clear);
			// Away from the falls a crag's foot runs on down in place of an overhang, with the small crags
			// still on it. The gaps between the pillars cut in behind that.
			const holds = smoothstep(depth, HANG.from, HANG.to) * (1 - clear);
			const broad = flared - fine;
			const held = Math.max(broad + gap, (furthest[column] as number) - HANG.most) - gap;
			const settled = broad + (held - broad) * holds;
			furthest[column] = Math.max(furthest[column] as number, (settled + gap) * grow);
			const grown = (settled + fine) * grow;
			// Where the camera may stand past the rim, the rock stays inside the reach it keeps clear.
			const limit = WALL_REACH - 0.2;
			const high = smoothstep(y, 0.2, 1);
			const out = grown > limit ? limit + (grown - limit) * (1 - high) : grown;
			const v = (row * columns + column) * 3;
			shifts[v / 3] = out;
			positions[v + 1] = y;
			const lighter = smoothstep(aroundNoise(run, length, 0.08, depth * 0.05 + 5, 3), -0.1, 0.3);
			// Where the cracks and the blocks close up beside a fall, only the fissures that the rock has
			// there are dark, and no block's own tone marks an edge that the rock lacks.
			const cracked = crack + (fissure * (1 - hug) - crack) * clear;
			const toned = tone + (0.5 - tone) * clear;
			const light = 0.55 * toned * (1 - cracked) + 0.45 * lighter;
			// The hollows between the pillars see less of the sky, and what stands proud weathers pale.
			const proud = smoothstep(offset + (shaped - offset) * clear, -0.55, 0.5);
			const open =
				Math.max(0, 1 - 1.5 * cracked * grow * (1 - 0.6 * clear)) *
				(1 + grow * (0.55 + 0.7 * proud - 1));
			const dark = CRACK_TONE + (1 - CRACK_TONE) * open;
			// Under the turf the rock's top reads as the soil and roots that the edge overhangs.
			const soil = (1 - smoothstep(depth, 0, SOIL.depth)) * 0.7;
			// Moss runs down the sides of the gaps in broken tongues, where the water seeps, and leaves
			// their backs black. It thins out toward the cloud.
			const flank = smoothstep(cracked, 0.04, 0.3) * (1 - smoothstep(cracked, 0.6, 0.95));
			const tongue = smoothstep(
				aroundNoise(run, length, 0.5, depth * 0.12 + 53, 3) + 0.25 - 0.045 * depth,
				-0.05,
				0.2,
			);
			// The garden's moss hangs over the edge and runs down the rock in tongues of its own.
			const hanging =
				DRAPE.reach * Math.max(0, 0.45 + 1.4 * aroundNoise(run, length, DRAPE.scale, 61, 3));
			const draped = 1 - smoothstep(depth, 0.55 * hanging, hanging + 0.05);
			// Round a fall the gaps close, so no painted moss marks an edge that the rock lacks: only the
			// cracks and the hollows of the rock's own surface hold moss there.
			const mossed =
				Math.max(flank * tongue, 0.9 * draped) * (1 - hug) * (1 - smoothstep(clear, 0, 0.25));
			for (let c = 0; c < 3; c++) {
				const shade =
					(CHARCOAL[c] as number) + ((GREY_BROWN[c] as number) - (CHARCOAL[c] as number)) * light;
				const rock = shade * dark;
				const grown = rock + ((GAP_MOSS[c] as number) - rock) * mossed;
				colors[v + c] =
					grown + ((SOIL_TONE[c] as number) * dark - grown) * soil * (1 - 0.85 * mossed);
			}
		}
	}
	clearSpecks(colors, count, columns, rows);
	const smoothed = settle(shifts, count, columns);
	for (let k = 0; k < vertices; k++) {
		const from = ((k % columns) % count) * 3;
		const [x, z] = [rim[from] as number, rim[from + 2] as number];
		const stretch = 1 + (smoothed[k] as number) / Math.hypot(x, z);
		positions[k * 3] = x * stretch;
		positions[k * 3 + 2] = z * stretch;
	}
	const normals = ringNormals(positions, columns, rows + 1);
	const indices = new Uint32Array(count * rows * 6);
	for (let row = 0; row < rows; row++)
		for (let column = 0; column < count; column++) {
			const a = row * columns + column;
			const b = a + columns;
			indices.set([a, a + 1, b, a + 1, b + 1, b], (row * count + column) * 6);
		}
	return { positions, normals, colors, indices };
}

/**
 * The wall's shifts with nothing in them finer than its mesh can carry: each takes half of its own
 * and half of its two neighbours', down the wall and then round it. A shift that jumps in and out
 * from one vertex to the next would draw the cliff's outline as a saw. The rim's row stays.
 */
function settle(shifts: Float32Array, count: number, columns: number): Float32Array {
	const down = shifts.slice();
	for (let k = columns; k < shifts.length - columns; k++)
		down[k] =
			(shifts[k] as number) / 2 +
			((shifts[k - columns] as number) + (shifts[k + columns] as number)) / 4;
	const round = down.slice();
	for (let row = columns; row < down.length; row += columns)
		for (let column = 0; column < columns; column++) {
			const at = column % count;
			const before = down[row + ((at + count - 1) % count)] as number;
			const after = down[row + ((at + 1) % count)] as number;
			round[row + column] = (down[row + at] as number) / 2 + (before + after) / 4;
		}
	return round;
}

/**
 * How near a point of the rim lies to a lip, from 0 to 1: `clear`, round the rim either side, where
 * the fall must show past the rock; and `hug`, across the fall's width and its margin, where the
 * rock stands behind the water.
 */
function lipShares(x: number, z: number): { clear: number; hug: number } {
	let clear = 0;
	let hug = 0;
	for (const lip of [LIPS.west, LIPS.east]) {
		const half = streamHalf(lip);
		const reach = Math.hypot(x - lip, z - streamZ(lip));
		const share = (from: number, over: number) => 1 - smoothstep(reach, from, from + over);
		hug = Math.max(hug, share(half * FALL.width + LIP_RECESS.margin, 1.2));
		clear = Math.max(clear, share(half * LIP_RECESS.clear, 3));
	}
	return { clear, hug };
}

/** Whether the wall's colors name moss at an offset: moss holds little blue. */
const wearsMoss = (colors: Float32Array, v: number) =>
	(colors[v + 2] as number) < 0.5 * Math.max(colors[v] as number, colors[v + 1] as number);

/**
 * Gives a vertex that wears moss almost by itself the bare rock's mean color round it. The paint fades
 * over the triangles beside a vertex, so one alone would show as an egg-shaped dot.
 */
function clearSpecks(colors: Float32Array, count: number, columns: number, rows: number) {
	const from = colors.slice();
	for (let row = 1; row < rows; row++)
		for (let column = 0; column < columns; column++) {
			const v = (row * columns + column) * 3;
			if (!wearsMoss(from, v)) continue;
			const sum = [0, 0, 0];
			let bare = 0;
			for (let up = -1; up <= 1; up++)
				for (let side = -1; side <= 1; side++) {
					const w = ((row + up) * columns + ((column + side + count) % count)) * 3;
					if (w === v || wearsMoss(from, w)) continue;
					bare++;
					for (let c = 0; c < 3; c++) sum[c] = (sum[c] as number) + (from[w + c] as number);
				}
			if (bare < 5) continue;
			for (let c = 0; c < 3; c++) colors[v + c] = (sum[c] as number) / bare;
		}
}

/**
 * The normals of a grid of rows round a ring, whose last column repeats its first: each from its
 * neighbours along the ring, which wrap round, and down it, so the joining columns shade alike.
 */
function ringNormals(positions: Float32Array, columns: number, rows: number): Float32Array {
	const normals = new Float32Array(positions.length);
	const ring = columns - 1;
	const at = (row: number, column: number, axis: number) =>
		positions[(row * columns + (((column % ring) + ring) % ring)) * 3 + axis] as number;
	for (let row = 0; row < rows; row++) {
		const up = Math.max(0, row - 1);
		const below = Math.min(rows - 1, row + 1);
		for (let column = 0; column < columns; column++) {
			const along = [0, 1, 2].map((a) => at(row, column + 1, a) - at(row, column - 1, a));
			const down = [0, 1, 2].map((a) => at(below, column, a) - at(up, column, a));
			const [ax, ay, az] = along as [number, number, number];
			const [dx, dy, dz] = down as [number, number, number];
			const nx = ay * dz - az * dy;
			const ny = az * dx - ax * dz;
			const nz = ax * dy - ay * dx;
			const size = Math.hypot(nx, ny, nz) || 1;
			normals.set([nx / size, ny / size, nz / size], (row * columns + column) * 3);
		}
	}
	return normals;
}

/**
 * The rocks of the rim's fringe: how far apart they stand, the share of the places that stay bare, their
 * size, a power that makes most of them small, how far each one's three sides stray from its size, as
 * factors, how far it leans, in radians, how far inside the rim their feet stand, so each one's outer side breaks the land's clean edge, and how deep each lies in the
 * turf, as a share of its size, so its widest part is buried and no underside shows. A share of them stand
 * on the very edge, lower and larger, so they break the turf's lower line too.
 */
const RIM_FRINGE = {
	spacing: 0.85,
	gaps: 0.3,
	size: [0.18, 0.95],
	small: 1.7,
	sides: [0.7, 1.45],
	lean: 0.55,
	inset: 0.7,
	sink: 0.32,
	edge: { share: 0.3, inset: 0.12, sink: 0.62, larger: 1.35 },
} as const;
/** How far past the creek's half width the rim's fringe stays, as the planting's bank keep does. */
export const STREAM_KEEP = 1.3;

/** One rock of the rim's fringe: its place, its turn about y and its size. */
export interface RimRock {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly turn: number;
	readonly size: number;
}

/**
 * The rim's fringe's places: irregular mossy rocks that break the land's edge over the wall, spaced
 * unevenly and set in and out, with now and then a gap, so no row forms. None stands in the creek's
 * channel where it crosses the rim at a lip.
 */
export function rimFringePlaces(rim: Float32Array): RimRock[] {
	const next = random(83);
	const count = rim.length / 3;
	const places: RimRock[] = [];
	let run = 0;
	for (let k = 0; k < count; k++) {
		const a = k * 3;
		const b = ((k + 1) % count) * 3;
		run += Math.hypot(
			(rim[b] as number) - (rim[a] as number),
			(rim[b + 2] as number) - (rim[a + 2] as number),
		);
		if (run < RIM_FRINGE.spacing * (0.35 + 1.3 * next())) continue;
		run = 0;
		// Now and then a stretch of rim keeps no rock, so the row never reads as one line.
		if (next() < RIM_FRINGE.gaps) continue;
		const [x, y, z] = [rim[a] as number, rim[a + 1] as number, rim[a + 2] as number];
		const reach = Math.hypot(x, z) || 1;
		const edge = next() < RIM_FRINGE.edge.share ? RIM_FRINGE.edge : undefined;
		const inside = 1 - ((edge ?? RIM_FRINGE).inset * next()) / reach;
		const [px, pz] = [x * inside, z * inside];
		const size =
			(edge?.larger ?? 1) *
			(RIM_FRINGE.size[0] + (RIM_FRINGE.size[1] - RIM_FRINGE.size[0]) * next() ** RIM_FRINGE.small);
		if (Math.abs(pz - streamZ(px)) < streamHalf(px) * STREAM_KEEP) continue;
		places.push({
			x: px,
			y: y - (edge ?? RIM_FRINGE).sink * size + (next() - 0.5) * 0.06,
			z: pz,
			turn: next() * Math.PI * 2,
			size,
		});
	}
	return places;
}

/** How many shapes the rim's rocks take, by turns. */
const RIM_SHAPES = 2;
/**
 * A broken stone: how many flat faces cut it, how near its middle they lie, how far a corner may stand
 * out, how rough its faces are, and how high it stands for its width.
 */
const BROKEN = { faces: 15, cut: [0.6, 0.95], corner: 1.2, rough: 0.09, high: 0.72 } as const;

/** The arrays of a broken stone: a ball that flat faces have cut at every slant, with sharp corners. */
export function brokenStone(seed: number): MeshArrays {
	const next = random(seed);
	const cuts = Array.from({ length: BROKEN.faces }, () => {
		const up = 2 * next() - 1;
		const turn = next() * Math.PI * 2;
		const level = Math.sqrt(1 - up * up);
		const away = math.lerp(...BROKEN.cut, next());
		return [level * Math.cos(turn), up, level * Math.sin(turn), away] as const;
	});
	const ball = rock(seed, 4, [1, 1, 1], 0);
	const positions = ball.positions as Float32Array;
	for (let v = 0; v < positions.length; v += 3) {
		const [px, py, pz] = [
			positions[v] as number,
			positions[v + 1] as number,
			positions[v + 2] as number,
		];
		const size = Math.hypot(px, py, pz);
		const [x, y, z] = [px / size, py / size, pz / size];
		let reach: number = BROKEN.corner;
		for (const [nx, ny, nz, away] of cuts) {
			const toward = x * nx + y * ny + z * nz;
			if (toward > 0) reach = Math.min(reach, away / toward);
		}
		reach *= 1 + BROKEN.rough * noise.fbm3(x * 3 + seed, y * 3, z * 3, 4);
		positions.set([x * reach, y * reach * BROKEN.high, z * reach], v);
	}
	return ball;
}

/** Places the rim's fringe: irregular mossy rocks that break the land's edge over the wall. */
function rimFringe(
	{ scene, geometry, materials }: Pick<SketchContext, 'scene' | 'geometry' | 'materials'>,
	rim: Float32Array,
	scans: Scans,
): void {
	const places = rimFringePlaces(rim);
	if (places.length < RIM_SHAPES) return;
	const material = mossyRock(materials, scans, { rockTile: 1.3, relief: 1.6, cracks: 0.8 });
	const batches = Array.from({ length: RIM_SHAPES }, (_, shape) => {
		const mine = places.filter((_, k) => k % RIM_SHAPES === shape);
		const stone = geometry.fromArrays(
			mossy(brokenStone(89 + shape), 90 + shape, 0.5, {
				stone: [0.042, 0.0385, 0.0345],
				moss: TEXTURED_MOSS,
			}),
		);
		return scene.createInstances(stone, mine.length, {
			material,
			castShadows: true,
			receiveShadows: true,
		});
	});
	const next = random(87);
	const side = () => math.lerp(...RIM_FRINGE.sides, next());
	places.forEach(({ x, y, z, turn, size }, k) => {
		const batch = batches[k % RIM_SHAPES] as InstanceBatch;
		const row = Math.floor(k / RIM_SHAPES);
		batch.positions.set([x, y, z], row * 3);
		// The turn about y, then a lean about a level axis.
		const lean = RIM_FRINGE.lean * (next() - 0.5);
		const [turned, straight] = [Math.sin(turn / 2), Math.cos(turn / 2)];
		const [tipped, upright] = [Math.sin(lean), Math.cos(lean)];
		batch.rotations.set(
			[tipped * straight, upright * turned, -tipped * turned, upright * straight],
			row * 4,
		);
		batch.scales.set([size * side(), size * side(), size * side()], row * 3);
	});
	for (const batch of batches) batch.markDirty();
}

/** The walls wear the rock scan at its own size, so they look coarse and broken, with dark cracks down them. */
const WALL_SURFACE = {
	rockTile: 3.4,
	mossTile: 1.6,
	relief: 1.9,
	cracks: 0.9,
	ledges: 1,
	seeps: 1,
	weeps: 1,
	crevices: 0.9,
	damp: { share: 0.8, from: -1.5, to: CLOUD_TOP + 1 },
} as const;

/**
 * The plants that hang on the wall, in groups: the depths under the rim that they root at, in meters; how
 * far the rock must step out under a root on an open face, and the depth to which such faces hold any;
 * the share of the plants there that an open face holds; how high the slow wave round the wall must stand
 * for a gap to hold any; the least and the greatest room round a group; the share of the places that suit
 * one where one grows, near the rim and at the greatest depth; the size of a group's longest plant, and of
 * the others as a share of it; how many others there are, and how far from the first they root; the widths;
 * how far each turns aside from straight out of the rock, in radians; and the light that one takes at the
 * least and the greatest depth, as a share of an open plant's, since the wall hides the sky from it, with
 * the share of it that is left deep in a gap or under an overhang: how near the rock must stand, and how
 * far it must stand out past the root, in meters.
 */
const GROWTH = {
	depth: [0.12, 7],
	ledge: 0.1,
	faces: 1.6,
	open: 0.75,
	gaps: 0,
	room: [1.1, 3.8],
	share: [0.6, 0.12],
	size: [0.75, 1.35],
	lesser: [0.35, 0.75],
	others: [2, 3],
	apart: [0.16, 0.55],
	width: [0.7, 1.3],
	turn: 0.7,
	light: [1, 0.65],
	sheltered: { within: 1.2, from: 0.3, to: 1.8, light: 0.42 },
} as const;
/**
 * What seats a plant: how far to each side of its root the rock must carry it, in meters at a size of one,
 * and how far the rock there may fall back behind the root or stand out in front of it, in meters.
 */
const SEAT = { half: 0.4, back: 0.1, front: 0.3 } as const;

/**
 * Where plants root in the wall: on the mossy sides of a few of its gaps, ever fewer further down, and
 * sparsely on the ledges just under the rim. They stand in small groups of different lengths, each faces
 * straight out of the rock that carries it, and none roots where the rock beside it falls away. None grows
 * beside a fall.
 *
 * @param wall The wall's arrays, from `wallArrays`.
 * @param count The rim's vertices.
 */
export function wallGrowth(wall: MeshArrays, count: number): Spot<WallKind>[] {
	const next = random(59);
	const at = wall.positions as Float32Array;
	const facing = wall.normals as Float32Array;
	const tone = wall.colors as Float32Array;
	const spots: Spot<WallKind>[] = [];
	const columns = count + 1;
	const rows = at.length / 3 / columns - 1;
	const between = ([least, most]: readonly [number, number], share: number) =>
		math.lerp(least, most, share);
	const index = (row: number, column: number) => (row * columns + ((column + count) % count)) * 3;
	const reach = (v: number) => Math.hypot(at[v] as number, at[v + 2] as number);
	const planted = Array.from({ length: count }, (_, column) => {
		const bearing = Math.atan2(at[column * 3 + 2] as number, at[column * 3] as number);
		return noise.value2(Math.cos(bearing) * 7 + 90, Math.sin(bearing) * 7) > GROWTH.gaps;
	});
	/** Whether the rock carries a plant that reaches a distance to each side of a vertex. */
	const seated = (row: number, column: number, half: number) => {
		const v = index(row, column);
		const [nx, nz] = [facing[v] as number, facing[v + 2] as number];
		const level = Math.hypot(nx, nz);
		if (level < 0.3) return false;
		return [-1, 1].every((step) => {
			for (let k = 1; k <= 40; k++) {
				const w = index(row, column + step * k);
				const [dx, dz] = [
					(at[w] as number) - (at[v] as number),
					(at[w + 2] as number) - (at[v + 2] as number),
				];
				const out = (dx * nx + dz * nz) / level;
				if (out < -SEAT.back || out > SEAT.front) return false;
				if (Math.abs(dx * nz - dz * nx) / level >= half) return true;
			}
			return false;
		});
	};
	/** The share of the light that the rock beside and above a vertex leaves it. */
	const open = (row: number, column: number) => {
		const v = index(row, column);
		const { within, from, to, light } = GROWTH.sheltered;
		const across = Math.ceil((within * count) / (2 * Math.PI * reach(0)));
		let out = 0;
		for (let above = row; above >= 0; above--) {
			if ((at[index(above, column) + 1] as number) - (at[v + 1] as number) > within) break;
			for (let k = -across; k <= across; k++)
				out = Math.max(out, reach(index(above, column + k)) - reach(v));
		}
		return math.lerp(1, light, math.smoothstep(out, from, to));
	};
	/** Roots one plant at a vertex, where the rock carries it and no other stands. */
	const root = (row: number, column: number, size: number) => {
		const v = index(row, column);
		const width = between(GROWTH.width, next());
		const aside = GROWTH.turn * (next() - 0.5);
		if (!seated(row, column, SEAT.half * size * width)) return undefined;
		const [x, y, z] = [at[v] as number, at[v + 1] as number, at[v + 2] as number];
		if (lipShares(x, z).clear > 0) return undefined;
		if (spots.some((s) => Math.hypot(s.x - x, s.y - y, s.z - z) < GROWTH.apart[0]))
			return undefined;
		const depth = (at[index(0, column) + 1] as number) - y;
		const down = math.clamp((depth - GROWTH.depth[0]) / (GROWTH.depth[1] - GROWTH.depth[0]), 0, 1);
		const light = between(GROWTH.light, down) * open(row, column);
		const yaw = Math.atan2(facing[v] as number, facing[v + 2] as number) + aside;
		const spot: Spot<WallKind> = { kind: 'hanger', x, y, z, yaw, size, width, light };
		spots.push(spot);
		return spot;
	};
	/** The columns that a group spans to each side. */
	const beyond = Math.ceil((GROWTH.apart[1] * count) / (2 * Math.PI * reach(0)));
	const groups: { x: number; y: number; z: number; room: number }[] = [];
	for (let row = 2; row <= rows; row++)
		for (let column = 0; column < count; column++) {
			const v = index(row, column);
			const [x, y, z] = [at[v] as number, at[v + 1] as number, at[v + 2] as number];
			const depth = (at[index(0, column) + 1] as number) - y;
			if (depth < GROWTH.depth[0] || depth > GROWTH.depth[1]) continue;
			const chance = next();
			const down = (depth - GROWTH.depth[0]) / (GROWTH.depth[1] - GROWTH.depth[0]);
			if (chance > between(GROWTH.share, Math.sqrt(down))) continue;
			// The moss marks the sides of the gaps. A few of the gaps hold plants all the way down, and the
			// faces between them hold a few near the rim alone.
			const gap = wearsMoss(tone, v) && planted[column];
			const face = reach(v) - reach(index(row - 2, column)) >= GROWTH.ledge && depth < GROWTH.faces;
			if (!gap && !(face && chance < GROWTH.open * GROWTH.share[0])) continue;
			if (groups.some((g) => Math.hypot(g.x - x, g.y - y, g.z - z) < g.room)) continue;
			const longest = between(GROWTH.size, next());
			if (!root(row, column, longest)) continue;
			groups.push({ x, y, z, room: between(GROWTH.room, next()) });
			let others = Math.round(between(GROWTH.others, next()));
			for (let tries = 0; tries < 60 && others > 0; tries++) {
				const beside = Math.min(rows, Math.max(2, row + Math.round(6 * next() - 3)));
				const along = column + Math.round(beyond * (2 * next() - 1));
				const w = index(beside, along);
				const apart = Math.hypot(
					(at[w] as number) - x,
					(at[w + 1] as number) - y,
					(at[w + 2] as number) - z,
				);
				if (apart < GROWTH.apart[0] || apart > GROWTH.apart[1]) continue;
				if (root(beside, along, longest * between(GROWTH.lesser, next()))) others--;
			}
		}
	return spots;
}

/**
 * The plants that hang out of the turf over the cliff's edge, in groups, so they break the line of the
 * rocks there: the least and the greatest room round a group and how many plants it holds; how far the
 * others root from the first, along the edge, in meters; the size of the longest and of the others as a
 * share of it; their widths; how far each roots under the turf's top, in meters; how far each turns aside,
 * in radians; and how much of the turf must stand there.
 */
const DRAPES = {
	room: [1.2, 4.2],
	plants: [2, 5],
	apart: 0.75,
	size: [0.55, 1.15],
	lesser: [0.4, 0.9],
	width: [0.9, 1.6],
	under: 0.05,
	turn: 0.9,
	grown: 0.6,
} as const;

/** Where plants hang out of the turf over the cliff's edge: none beside a fall. */
export function turfGrowth(lips: readonly Lip[]): Spot<WallKind>[] {
	const next = random(61);
	const between = ([least, most]: readonly [number, number]) => math.lerp(least, most, next());
	const spots: Spot<WallKind>[] = [];
	const steps = Math.ceil(DRAPES.apart / SOD.step);
	let wait = between(DRAPES.room);
	let last = lips[lips.length - 1] as Lip;
	lips.forEach((lip, k) => {
		wait -= Math.hypot(lip.x - last.x, lip.z - last.z);
		last = lip;
		if (wait > 0 || lip.grown < DRAPES.grown) return;
		wait = between(DRAPES.room);
		const longest = between(DRAPES.size);
		const count = Math.round(between(DRAPES.plants));
		for (let plant = 0; plant < count; plant++) {
			const aside = plant === 0 ? 0 : Math.round(steps * (2 * next() - 1));
			const { x, y, z, outX, outZ, out, grown } = lips[
				(k + aside + lips.length) % lips.length
			] as Lip;
			const size = longest * (plant === 0 ? 1 : between(DRAPES.lesser));
			const width = between(DRAPES.width);
			const yaw = Math.atan2(outX, outZ) + DRAPES.turn * (next() - 0.5);
			if (grown < DRAPES.grown || lipShares(x, z).clear > 0) continue;
			const [px, pz] = [x + outX * out, z + outZ * out];
			spots.push({ kind: 'hanger', x: px, y: y - DRAPES.under, z: pz, yaw, size, width });
		}
	});
	return spots;
}

/** The rows of the wall that hold every root: those down to the plants' greatest depth, and a few more. */
const GROWTH_ROWS =
	Array.from({ length: ROWS }, (_, row) => row).findIndex(
		(row) => rowDepth(row, -WALL_FOOT) > GROWTH.depth[1],
	) + 4;

/** Moves each plant along its bearing onto a wall's drawn face, which the wall's detail shifts a little. */
export function rootOn(
	wall: MeshArrays,
	count: number,
	spots: readonly Spot<WallKind>[],
): Spot<WallKind>[] {
	const at = wall.positions as Float32Array;
	const columns = count + 1;
	const last = at.length / 3 / columns - 1;
	const first = Math.atan2(at[2] as number, at[0] as number);
	/** How far round from the first column a point lies, in radians. */
	const round = (x: number, z: number) => {
		const turn = Math.atan2(z, x) - first;
		return turn < 0 ? turn + 2 * Math.PI : turn;
	};
	/** How far out one column's face stands at a height. */
	const face = (column: number, y: number) => {
		let row = 0;
		while (row < last - 1 && (at[((row + 1) * columns + column) * 3 + 1] as number) > y) row++;
		const [a, b] = [(row * columns + column) * 3, ((row + 1) * columns + column) * 3];
		const [high, low] = [at[a + 1] as number, at[b + 1] as number];
		const share = math.clamp((high - y) / (high - low), 0, 1);
		return math.lerp(
			Math.hypot(at[a] as number, at[a + 2] as number),
			Math.hypot(at[b] as number, at[b + 2] as number),
			share,
		);
	};
	return spots.map((spot) => {
		const { x, y, z } = spot;
		const turn = round(x, z);
		let [low, high] = [0, count];
		while (high - low > 1) {
			const middle = (low + high) >> 1;
			if (round(at[middle * 3] as number, at[middle * 3 + 2] as number) <= turn) low = middle;
			else high = middle;
		}
		const from = round(at[low * 3] as number, at[low * 3 + 2] as number);
		const to =
			high === count ? 2 * Math.PI : round(at[high * 3] as number, at[high * 3 + 2] as number);
		const reach = math.lerp(face(low, y), face(high, y), (turn - from) / (to - from));
		const share = reach / Math.hypot(x, z);
		return { ...spot, x: x * share, z: z * share };
	});
}

/** Makes the cliff's walls under the land's rim, and gives the places where plants root in them. */
export function createCliff(
	{ scene, geometry, materials }: SketchContext,
	rim: Float32Array,
	scans: Scans,
): Spot<WallKind>[] {
	const wall = wallArrays(rim);
	standRock(scene, geometry.fromArrays(wall), mossyRock(materials, scans, WALL_SURFACE));
	// What stands on the rim and the wall takes its place from one line, whatever the land's detail.
	const line = rimLine();
	const turf = createTurf({ scene, geometry, materials }, line, scans);
	rimFringe({ scene, geometry, materials }, line, scans);
	const growth = wallGrowth(wallArrays(line, GROWTH_ROWS), line.length / 3);
	return [...rootOn(wall, rim.length / 3, growth), ...turfGrowth(turf)];
}
