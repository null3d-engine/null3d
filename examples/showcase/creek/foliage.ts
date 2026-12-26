// The pictures that the garden's leaves wear, drawn in code: the broad leaves of the low shrubs and
// the sedges, with their veins, their relief and their uneven edges, and the needles of the small
// conifers on the rim. Each picture is a square of two by two cells.
import { math, type SketchContext, type Texture } from '@null3d/engine';
import { Noise, random } from '../../lib/procedural';

const { clamp, lerp, smoothstep } = math;

/** The texels along each side of a picture, and of one of its cells. */
const SIDE = 512;
const CELL = SIDE / 2;

/** The cells of the leaves' picture: two shrub leaves, the sedge's blade, and plain white. */
export type LeafCell = 'shrub' | 'worn' | 'blade' | 'plain';
const CELLS: Record<LeafCell, readonly [number, number]> = {
	shrub: [0, 0],
	worn: [1, 0],
	blade: [0, 1],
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

/** What a shrub's leaf keeps along one row of its picture: the half width of each side, and its midrib's. */
interface LeafRow {
	readonly near: number;
	readonly far: number;
	readonly midrib: number;
}

/** The toothed, uneven edge of a shrub's leaf at a place along it. */
function shrubRow(look: LeafLook, noise: Noise, along: number): LeafRow {
	const tooth = 0.5 - 0.5 * Math.cos(((along * look.teeth) % 1) ** 0.6 * Math.PI * 2);
	const width = leafWidth(along, look.widest) * (1 - look.cut * tooth);
	const edge = (side: number) => width * (1 + 0.05 * noise.value2(along * 6 + 3, side * 5));
	return { near: edge(-1), far: edge(1), midrib: 0.05 * (1.15 - along) };
}

/** How far a side vein has bent toward the tip at a distance from the midrib, before the leaf's slant. */
const veinBend = (away: number) => away ** 0.8 * (1 - 0.35 * away);

/**
 * A shrub's leaf at a point: a midrib, side veins that bend toward the tip, and a toothed edge.
 *
 * @param bend The veins' bend at `across`, from `veinBend`.
 */
function shrubLeaf(
	look: LeafLook,
	noise: Noise,
	row: LeafRow,
	along: number,
	across: number,
	bend: number,
): LeafPoint {
	const away = Math.abs(across);
	const width = across < 0 ? row.near : row.far;
	const veins = (along - look.slant * bend) * look.veins;
	const line = veins - Math.round(veins);
	const side = ridge(line, 0.09) * smoothstep(away, 0, 0.05) * (1 - 0.6 * away);
	const middle = ridge(across, row.midrib);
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

/** A sedge's blade at a point: veins that run from its root to its tip, side by side with the edge. */
function sedgeBlade(noise: Noise, along: number, across: number): LeafPoint {
	const away = Math.abs(across);
	const ribs = away * 3;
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

/** Fills a picture with one color. */
function fillTexels(data: Uint8Array, texel: readonly [number, number, number, number]): void {
	data.set(texel);
	// Each copy doubles the part that is filled.
	for (let done = 4; done < data.length; done *= 2) data.copyWithin(done, 0, done);
}

/** The leaves' picture and the relief that goes with it: colors near white over each leaf's own. */
export function leafTexels(): { color: Uint8Array; relief: Uint8Array } {
	const color = new Uint8Array(SIDE * SIDE * 4).fill(255);
	const relief = new Uint8Array(SIDE * SIDE * 4);
	fillTexels(relief, [128, 128, 255, 255]);
	const noise = new Noise(311);
	const heights = new Float32Array(CELL * CELL);
	const spread = (texel: number) => 0.5 + ((texel + 0.5) / CELL - 0.5) / LEAF_FILL;
	const acrossAt = Float64Array.from({ length: CELL }, (_, i) => 2 * spread(i) - 1);
	const bendAt = acrossAt.map((across) => veinBend(Math.abs(across)));
	for (const cell of ['shrub', 'worn', 'blade'] as const) {
		const [column, row] = CELLS[cell];
		for (let j = 0; j < CELL; j++) {
			const along = spread(j);
			const edge = cell === 'blade' ? undefined : shrubRow(LOOKS[cell], noise, along);
			for (let i = 0; i < CELL; i++) {
				const across = acrossAt[i] as number;
				const leaf =
					cell === 'blade' || !edge
						? sedgeBlade(noise, along, across)
						: shrubLeaf(LOOKS[cell], noise, edge, along, across, bendAt[i] as number);
				heights[j * CELL + i] = leaf.height;
				const k = ((row * CELL + j) * SIDE + column * CELL + i) * 4;
				// Clear texels keep the leaf's color, so its edge takes no dark or bright line.
				for (let c = 0; c < 3; c++)
					color[k + c] = 255 * clamp(leaf.light * lerp(1, WITHERED[c] as number, leaf.dry), 0, 1);
				color[k + 3] = 255 * leaf.cover;
			}
		}
		for (let j = 0; j < CELL; j++) {
			const [low, high] = [Math.max(j - 1, 0) * CELL, Math.min(j + 1, CELL - 1) * CELL];
			for (let i = 0; i < CELL; i++) {
				const [left, right] = [j * CELL + Math.max(i - 1, 0), j * CELL + Math.min(i + 1, CELL - 1)];
				const x = ((heights[left] as number) - (heights[right] as number)) * RELIEF;
				const y = ((heights[low + i] as number) - (heights[high + i] as number)) * RELIEF;
				const scale = 127.5 / Math.sqrt(x * x + y * y + 1);
				const k = ((row * CELL + j) * SIDE + column * CELL + i) * 4;
				relief[k] = 127.5 + x * scale;
				relief[k + 1] = 127.5 + y * scale;
				relief[k + 2] = 127.5 + scale;
			}
		}
	}
	return { color, relief };
}

/**
 * The conifer's sprays. Each cell holds one: a stem that leans and bends up the cell, and side twigs
 * that leave it, each as its place along the stem, its turn from the stem and its length. Needles grow
 * along the outer part of every twig, `spacing` apart, by turns on each side; `lean` is their turn from the
 * twig, from the first to the last at its tip. Then a needle's least and greatest length; its half
 * width at its middle; how far it bends over its length, from least to most; the share of the needles
 * whose tips have browned; and the share that has dried whole. Lengths are shares of a cell.
 */
const NEEDLES = {
	sprays: [
		{
			lean: 0.12,
			bend: -0.3,
			long: 0.82,
			twigs: [
				[0.05, -1.1, 0.4],
				[0.12, 1, 0.38],
				[0.32, -0.75, 0.46],
				[0.44, 0.75, 0.42],
				[0.64, -0.6, 0.24],
			],
		},
		{
			lean: -0.2,
			bend: 0.35,
			long: 0.8,
			twigs: [
				[0.05, 1.05, 0.42],
				[0.14, -1, 0.37],
				[0.28, 0.8, 0.44],
				[0.46, -0.7, 0.34],
				[0.62, 0.6, 0.26],
			],
		},
		{
			lean: 0.05,
			bend: 0.2,
			long: 0.78,
			twigs: [
				[0.04, 1.1, 0.39],
				[0.1, -0.95, 0.42],
				[0.3, 0.8, 0.46],
				[0.42, -0.65, 0.44],
				[0.62, 0.7, 0.24],
			],
		},
	],
	spacing: 0.0105,
	bare: 0.12,
	lean: [1.05, 0.3],
	long: [0.11, 0.19],
	half: 0.0062,
	bend: [0.1, 0.5],
	browned: 0.35,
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
 * with bent, ribbed needles along every twig. The last cell stays clear.
 */
export function coniferTexels(): Uint8Array {
	const data = new Uint8Array(SIDE * SIDE * 4);
	fillTexels(data, [88, 92, 46, 0]);
	// The color of the stroke that is being laid, which its steps share.
	const tone = new Float64Array(3);
	const next = random(317);
	for (const [index, [column, row]] of (
		[
			[0, 1],
			[1, 1],
			[0, 0],
		] as const
	).entries()) {
		/**
		 * Lays a round spot of a stroke on the cell, `x` and `y` up from its foot, over what is there. A
		 * spot with a `light` has a pale rib down its middle, and a dark side and a light one, across the
		 * stroke's own direction, `side`.
		 */
		const spot = (
			x: number,
			y: number,
			half: number,
			light: number,
			sideX: number,
			sideY: number,
		) => {
			const [px, py] = [x * CELL, y * CELL];
			const reach = Math.ceil(half + 1);
			const [left, right] = [
				Math.max(1, Math.floor(px) - reach),
				Math.min(CELL - 2, Math.floor(px + reach)),
			];
			const [foot, top] = [
				Math.max(0, Math.floor(py) - reach),
				Math.min(CELL - 2, Math.floor(py + reach)),
			];
			for (let j = foot; j <= top; j++)
				for (let i = left; i <= right; i++) {
					const dx = i + 0.5 - px;
					const dy = j + 0.5 - py;
					const cover = Math.min(1, half - Math.sqrt(dx * dx + dy * dy) + 0.5);
					if (cover <= 0) continue;
					const share = (dx * sideX + dy * sideY) / Math.max(half, 0.5);
					const rib = light === 0 ? 1 : light * (0.88 + 0.22 * share + 0.34 * ridge(share, 0.35));
					const k = ((row * CELL + CELL - 1 - j) * SIDE + column * CELL + i) * 4;
					const under = (data[k + 3] as number) / 255;
					const over = under === 0 ? 1 : cover;
					for (let c = 0; c < 3; c++)
						data[k + c] = lerp(
							data[k + c] as number,
							255 * clamp(rib * (tone[c] as number), 0, 1),
							over,
						);
					data[k + 3] = 255 * Math.max(under, cover);
				}
		};
		/** Lays one needle from a point on a twig, headed `angle`, which bends toward `side`. */
		const needle = (x: number, y: number, angle: number, side: number, light: number) => {
			const length = lerp(NEEDLES.long[0], NEEDLES.long[1], next()) * CELL;
			const bend = -side * lerp(NEEDLES.bend[0], NEEDLES.bend[1], next());
			const green = NEEDLE_TONES.green[next() < 0.5 ? 0 : 1];
			const withers = next();
			const blade = withers < NEEDLES.dried ? NEEDLE_TONES.dry : green;
			const brown = withers < NEEDLES.browned ? 0.72 + 0.2 * next() : 2;
			let [px, py] = [x, y];
			for (let step = 0; step < length; step++) {
				const s = step / length;
				const heading = angle + bend * s * s;
				px += Math.cos(heading) / CELL;
				py += Math.sin(heading) / CELL;
				const half = NEEDLES.half * CELL * Math.min(1, 0.6 + 3 * s) * (1 - 0.85 * s ** 3);
				const age = smoothstep(s, brown, brown + 0.1);
				const deep = light * (0.6 + 0.55 * Math.min(1, 1.6 * s));
				for (let c = 0; c < 3; c++)
					tone[c] = lerp(blade[c] as number, NEEDLE_TONES.tip[c] as number, age);
				spot(px, py, half, deep, Math.sin(heading), -Math.cos(heading));
			}
		};
		/** Grows a twig from a point, with its needles, and gives the points and headings along it. */
		const grow = (x: number, y: number, angle: number, bend: number, long: number) => {
			const steps = Math.ceil(long * CELL);
			const path: [number, number, number][] = [];
			let [px, py] = [x, y];
			tone.set(NEEDLE_TONES.twig);
			for (let step = 0; step <= steps; step++) {
				const s = step / steps;
				const heading = angle + bend * s;
				path.push([px, py, heading]);
				spot(px, py, 0.008 * CELL * (1 - 0.6 * s), 0, 1, 0);
				px += Math.cos(heading) / CELL;
				py += Math.sin(heading) / CELL;
			}
			const light = 0.85 + 0.3 * next();
			const count = Math.round((long * (1 - NEEDLES.bare)) / NEEDLES.spacing);
			for (let k = 0; k < count; k++) {
				const s = NEEDLES.bare + ((1 - NEEDLES.bare) * (k + next())) / count;
				const [nx, ny, heading] = path[Math.min(steps, Math.floor(s * steps))] as [
					number,
					number,
					number,
				];
				const side = k % 2 === 0 ? 1 : -1;
				const lean = lerp(NEEDLES.lean[0], NEEDLES.lean[1], s) * (0.7 + 0.6 * next());
				needle(nx, ny, heading + side * lean, side, light * (0.8 + 0.4 * next()));
			}
			return path;
		};
		const spray = NEEDLES.sprays[index] as (typeof NEEDLES.sprays)[number];
		const stem = grow(0.5, 0, Math.PI / 2 - spray.lean, spray.bend, spray.long);
		for (const [at, turn, long] of spray.twigs) {
			const [x, y, heading] = stem[Math.round(at * (stem.length - 1))] as [number, number, number];
			grow(x, y, heading - turn, 0.35 * Math.sign(turn), long);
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

/** The share of the leaves' roughness that the palest parts of their picture lose: young leaves shine. */
const SHINE = 0.45;

/** The leaves' roughness, as a map's green: the pale veins and the young leaves shine, the worn ones are dull. */
export function leafRoughness(color: Uint8Array): Uint8Array {
	const data = new Uint8Array(color.length).fill(255);
	for (let k = 0; k < color.length; k += 4)
		data[k + 1] = 255 - SHINE * Math.max(color[k] as number, color[k + 1] as number);
	return data;
}

/** The leaves' picture, relief and roughness, as the plants' material reads them. */
export function leafMaps({ textures }: SketchContext): {
	map: Texture;
	normalMap: Texture;
	ormMap: Texture;
} {
	const { color, relief } = leafTexels();
	return {
		map: picture(textures, color, true),
		normalMap: picture(textures, relief, false),
		ormMap: picture(textures, leafRoughness(color), false),
	};
}

/** The conifer's needles, for its cards. */
export const coniferMap = ({ textures }: SketchContext): Texture =>
	picture(textures, coniferTexels(), true);
