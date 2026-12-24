// The pictures that the garden's leaves wear, drawn in code: the broad leaves of the low shrubs and
// the hostas, with their veins, their relief and their uneven edges, and the needles of the small
// conifers on the rim. Each picture is a square of two by two cells.
import { math, type SketchContext, type Texture } from '@null3d/engine';
import { Noise, random } from '../../lib/procedural';

const { clamp, lerp, smoothstep } = math;

/** The texels along each side of a picture, and of one of its cells. */
const SIDE = 512;
const CELL = SIDE / 2;

/** The cells of the leaves' picture: two shrub leaves, the hosta's blade, and plain white. */
export type LeafCell = 'shrub' | 'worn' | 'hosta' | 'plain';
const CELLS: Record<LeafCell, readonly [number, number]> = {
	shrub: [0, 0],
	worn: [1, 0],
	hosta: [0, 1],
	plain: [1, 1],
};
/** The share of a cell's width and length that its leaf fills, so no leaf touches the next cell. */
export const LEAF_FILL = 0.9;

/**
 * Where a point of a leaf lies in the leaves' picture: `along` the leaf from 0 at its root to 1 at
 * its tip, and `across` it from -1 to 1 at its widest.
 */
export function leafPlace(cell: LeafCell, along: number, across: number): [number, number] {
	const [column, row] = CELLS[cell];
	const at = (share: number) => 0.5 + (share - 0.5) * LEAF_FILL;
	return [(column + at(0.5 + across / 2)) / 2, (row + at(along)) / 2];
}

/** How a broad leaf is drawn. */
interface LeafLook {
	/** Where the leaf is widest, from its root to its tip. */
	readonly widest: number;
	/** The side veins on each half, and how far they slant toward the tip, as a share of the leaf. */
	readonly veins: number;
	readonly slant: number;
	/** The teeth along each edge and how deep they cut, as a share of the half width. */
	readonly teeth: number;
	readonly cut: number;
	/** How far the edge has withered, from 0 to 1. */
	readonly withered: number;
}
const LOOKS: Record<'shrub' | 'worn', LeafLook> = {
	shrub: { widest: 0.4, veins: 7, slant: 0.3, teeth: 13, cut: 0.06, withered: 0.12 },
	worn: { widest: 0.45, veins: 6, slant: 0.34, teeth: 9, cut: 0.11, withered: 0.6 },
};

/** A leaf's half width at a place along it, as a share of its widest: round, and pointed at the tip. */
function leafWidth(along: number, widest: number): number {
	const s = clamp(along, 0, 1);
	const power = 1.1;
	const root = (power * widest) / (1 - widest);
	const peak = widest ** root * (1 - widest) ** power;
	return (s ** root * (1 - s) ** power) / peak;
}

/** What a leaf shows at one point: its cover, its light, how withered it is, and its height. */
interface LeafPoint {
	cover: number;
	light: number;
	dry: number;
	height: number;
}

/** A vein's ridge: 1 on its line and 0 past its `width`. */
const ridge = (away: number, width: number) => 1 - smoothstep(Math.abs(away), 0, width);

/** A shrub's leaf at a point: a midrib, side veins that bend toward the tip, and a toothed edge. */
function shrubLeaf(look: LeafLook, noise: Noise, along: number, across: number): LeafPoint {
	const away = Math.abs(across);
	const tooth = 0.5 - 0.5 * Math.cos(((along * look.teeth) % 1) ** 0.6 * Math.PI * 2);
	const width =
		leafWidth(along, look.widest) *
		(1 - look.cut * tooth) *
		(1 + 0.05 * noise.value2(along * 6 + 3, Math.sign(across) * 5));
	const veins = (along - look.slant * away ** 0.8 * (1 - 0.35 * away)) * look.veins;
	const line = veins - Math.round(veins);
	const side = ridge(line, 0.09) * smoothstep(away, 0, 0.05) * (1 - 0.6 * away);
	const middle = ridge(across, 0.05 * (1.15 - along));
	const vein = Math.max(middle, 0.75 * side);
	const mottle = noise.fbm2(along * 9, across * 7 + 21, 2);
	const share = width > 0.001 ? away / width : 2;
	const dry =
		look.withered * smoothstep(share + 0.5 * mottle + 0.25 * smoothstep(along, 0.6, 1), 0.72, 1.05);
	return {
		cover: clamp((width - away) * CELL * 0.5 * LEAF_FILL + 0.5, 0, 1),
		light: 0.8 + 0.18 * mottle + 0.2 * vein - 0.1 * smoothstep(share, 0.8, 1),
		dry,
		// The leaf swells between its veins, and its veins lie in grooves.
		height: 0.5 * Math.cos(line * Math.PI) * (1 - away) + 0.1 * mottle - 0.45 * middle,
	};
}

/** A hosta's blade at a point: veins that run from its root to its tip, side by side with the edge. */
function hostaLeaf(noise: Noise, along: number, across: number): LeafPoint {
	const away = Math.abs(across);
	const ribs = away * 7;
	const line = ribs - Math.round(ribs);
	const mottle = noise.fbm2(along * 7 + 40, across * 9, 2);
	const vein = Math.max(ridge(across, 0.05), 0.6 * ridge(line, 0.16));
	return {
		cover: 1,
		light: 0.8 + 0.14 * mottle + 0.18 * vein,
		dry: 0.6 * smoothstep(away + 0.5 * mottle, 0.93, 1.1),
		height: 0.55 * Math.cos(line * Math.PI) - 0.4 * ridge(across, 0.08),
	};
}

/** The color of a leaf's withered edge, as a share of the leaf's own. */
const WITHERED = [0.95, 0.7, 0.48] as const;
/** How steep the leaves' relief reads: the slope that one step of height over one texel makes. */
const RELIEF = 3;

/** The leaves' picture and the relief that goes with it: colors near white over each leaf's own. */
export function leafTexels(): { color: Uint8Array; relief: Uint8Array } {
	const color = new Uint8Array(SIDE * SIDE * 4).fill(255);
	const relief = new Uint8Array(SIDE * SIDE * 4);
	for (let k = 0; k < relief.length; k += 4) relief.set([128, 128, 255, 255], k);
	const noise = new Noise(311);
	const heights = new Float32Array(CELL * CELL);
	for (const cell of ['shrub', 'worn', 'hosta'] as const) {
		const [column, row] = CELLS[cell];
		const place = (texel: number) => (texel + 0.5) / CELL;
		const spread = (share: number) => 0.5 + (share - 0.5) / LEAF_FILL;
		for (let j = 0; j < CELL; j++)
			for (let i = 0; i < CELL; i++) {
				const along = spread(place(j));
				const across = 2 * spread(place(i)) - 1;
				const leaf =
					cell === 'hosta'
						? hostaLeaf(noise, along, across)
						: shrubLeaf(LOOKS[cell], noise, along, across);
				heights[j * CELL + i] = leaf.height;
				const k = ((row * CELL + j) * SIDE + column * CELL + i) * 4;
				// Clear texels keep the leaf's color, so its edge takes no dark or bright line.
				for (let c = 0; c < 3; c++)
					color[k + c] = 255 * clamp(leaf.light * lerp(1, WITHERED[c] as number, leaf.dry), 0, 1);
				color[k + 3] = 255 * leaf.cover;
			}
		for (let j = 0; j < CELL; j++)
			for (let i = 0; i < CELL; i++) {
				const at = (x: number, y: number) =>
					heights[clamp(y, 0, CELL - 1) * CELL + clamp(x, 0, CELL - 1)] as number;
				const x = -(at(i + 1, j) - at(i - 1, j)) * RELIEF;
				const y = -(at(i, j + 1) - at(i, j - 1)) * RELIEF;
				const size = Math.hypot(x, y, 1);
				const k = ((row * CELL + j) * SIDE + column * CELL + i) * 4;
				relief.set(
					[x, y, 1].map((part) => 127.5 + (127.5 * part) / size),
					k,
				);
			}
	}
	return { color, relief };
}

/**
 * The conifer's needles: the fans in each cell, as each one's place, its turn from upright, how many
 * needles it spreads and how long they are; how far the fan opens to each side; how far back along the
 * twig its outermost needles grow; a needle's half width
 * at its middle; how far it bends down over its length, from least to most; the share of the needles
 * whose tips have browned; and the share that has dried whole. Lengths are shares of a cell.
 */
const NEEDLES = {
	fans: [
		[0.5, 0.4, 0, 17, 0.56],
		[0.3, 0.1, 0.65, 13, 0.5],
		[0.7, 0.12, -0.65, 13, 0.5],
	],
	open: 1.25,
	along: 0.17,
	half: 0.0078,
	bend: [0.15, 0.6],
	browned: 0.45,
	dried: 0.07,
} as const;
/** The needles' colors, as the picture stores them: two greens, the brown tips, dry needles and twig. */
const NEEDLE_TONES = {
	green: [
		[0.34, 0.37, 0.18],
		[0.42, 0.42, 0.2],
	],
	tip: [0.4, 0.26, 0.13],
	dry: [0.5, 0.36, 0.19],
	twig: [0.25, 0.2, 0.15],
} as const;

/**
 * The conifer's picture, in the cells that its cards read: a branched twig up each of three cells,
 * with a fan of bent, ribbed needles at each twig's end. The last cell stays clear.
 */
export function coniferTexels(): Uint8Array {
	const data = new Uint8Array(SIDE * SIDE * 4);
	for (let k = 0; k < data.length; k += 4) data.set([88, 92, 46, 0], k);
	const next = random(317);
	for (const [column, row] of [
		[0, 1],
		[1, 1],
		[0, 0],
	] as const) {
		/** Lays a round spot of a stroke on the cell, `x` and `y` up from its foot, over what is there. */
		const spot = (
			x: number,
			y: number,
			half: number,
			toneOf: (share: number) => readonly number[],
			side: readonly [number, number],
		) => {
			const [px, py] = [x * CELL, y * CELL];
			const reach = Math.ceil(half + 1);
			for (let j = Math.floor(py) - reach; j <= py + reach; j++)
				for (let i = Math.floor(px) - reach; i <= px + reach; i++) {
					if (i < 1 || j < 0 || i >= CELL - 1 || j >= CELL - 1) continue;
					const [dx, dy] = [i + 0.5 - px, j + 0.5 - py];
					const cover = clamp(half - Math.hypot(dx, dy) + 0.5, 0, 1);
					if (cover === 0) continue;
					const tone = toneOf((dx * side[0] + dy * side[1]) / Math.max(half, 0.5));
					const k = ((row * CELL + CELL - 1 - j) * SIDE + column * CELL + i) * 4;
					const under = (data[k + 3] as number) / 255;
					const over = under === 0 ? 1 : cover;
					for (let c = 0; c < 3; c++)
						data[k + c] = lerp(data[k + c] as number, 255 * clamp(tone[c] as number, 0, 1), over);
					data[k + 3] = 255 * Math.max(under, cover);
				}
		};
		for (const [fx, fy, turned, count, reach] of NEEDLES.fans) {
			const [x, y] = [fx + 0.05 * (next() - 0.5), fy + 0.04 * (next() - 0.5)];
			const turn = turned + 0.2 * (next() - 0.5);
			const long = Math.hypot(x - 0.5, y) * CELL;
			for (let step = 0; step <= long; step++)
				spot(
					lerp(0.5, x, step / long),
					(y * step) / long,
					0.009 * CELL,
					() => NEEDLE_TONES.twig,
					[1, 0],
				);
			const fan = 0.85 + 0.3 * next();
			for (let needle = 0; needle < count; needle++) {
				const spread = (2 * (needle + 0.2 + 0.6 * next())) / count - 1;
				const angle = Math.PI / 2 + turn + NEEDLES.open * spread;
				const length = reach * (0.68 + 0.32 * next()) * CELL;
				// A needle bends down, more the farther it leans out.
				const bend =
					Math.sign(Math.cos(angle)) *
					-lerp(NEEDLES.bend[0], NEEDLES.bend[1], next()) *
					Math.abs(Math.cos(angle));
				const green = NEEDLE_TONES.green[needle % 2] as readonly number[];
				const light = fan * (0.8 + 0.4 * next());
				const withers = next();
				const dry = withers < NEEDLES.dried;
				const brown = withers < NEEDLES.browned ? 0.72 + 0.2 * next() : 2;
				// The outer needles grow further back on the twig, so a fan has no single root.
				const back = NEEDLES.along * Math.abs(spread) * (0.6 + 0.4 * next());
				let [px, py] = [x + back * Math.sin(turn), Math.max(0.02, y - back * Math.cos(turn))];
				for (let step = 0; step < length; step++) {
					const s = step / length;
					const heading = angle + bend * s * s;
					px += Math.cos(heading) / CELL;
					py += Math.sin(heading) / CELL;
					const half = NEEDLES.half * CELL * Math.min(1, 0.55 + 3 * s) * (1 - 0.85 * s ** 3);
					const age = smoothstep(s, brown, brown + 0.1);
					const deep = light * (0.62 + 0.55 * Math.min(1, 1.6 * s));
					// A pale rib runs down the middle, with a dark side and a light one.
					spot(
						px,
						py,
						half,
						(share) => {
							const rib = deep * (0.88 + 0.22 * share + 0.34 * ridge(share, 0.35));
							return green.map(
								(part, c) =>
									rib *
									lerp(
										dry ? (NEEDLE_TONES.dry[c] as number) : part,
										NEEDLE_TONES.tip[c] as number,
										age,
									),
							);
						},
						[Math.sin(heading), -Math.cos(heading)],
					);
				}
			}
		}
	}
	return data;
}

/** One picture of the leaves as a texture, which keeps its detail on a leaf seen from its side. */
const picture = (textures: SketchContext['textures'], data: Uint8Array, colors: boolean): Texture =>
	textures.fromData({
		width: SIDE,
		height: SIDE,
		data,
		...(colors && { colorSpace: 'srgb' as const }),
		mipmaps: true,
		anisotropy: 8,
	});

/** The leaves' picture and relief, as the plants' material reads them. */
export function leafMaps({ textures }: SketchContext): { map: Texture; normalMap: Texture } {
	const { color, relief } = leafTexels();
	return { map: picture(textures, color, true), normalMap: picture(textures, relief, false) };
}

/** The conifer's needles, for its cards. */
export const coniferMap = ({ textures }: SketchContext): Texture =>
	picture(textures, coniferTexels(), true);
