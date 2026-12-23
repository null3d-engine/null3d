// The ground's built-in layers as texels: grass, soil, rock, snow and sand, each a tile of color,
// height and roughness made once from a seed. Shapes that stand on the ground, such as blades and
// pebbles, are drawn onto the tile and wrap at its edges, and noise makes the rest. The color, the
// height and the roughness come from the same shapes, so a layer's maps always agree.
import { Noise, random } from './noise';

/**
 * A layer of the ground that `terrainMaps` makes in code.
 *
 * @category api/terrain
 */
export type TerrainLayerName = 'grass' | 'soil' | 'rock' | 'snow' | 'sand';

/** One layer's texels as fractions, row by row from the tile's first row. */
export interface LayerTile {
	/** The texels along each side. */
	readonly size: number;
	/** Three sRGB values for each texel, from 0 to 1. */
	readonly color: Float32Array;
	/** The height of each texel over the tile's own relief, from 0 to 1. */
	readonly height: Float32Array;
	/** The roughness of each texel, from 0 to 1. */
	readonly rough: Float32Array;
	/** The height that the relief covers, as a share of the tile's width. */
	readonly relief: number;
}

type Color = readonly [number, number, number];

const clamp = (value: number) => Math.min(Math.max(value, 0), 1);
const TAU = Math.PI * 2;

/** The size that the shapes' texel widths are given for. */
const BASE = 512;

/** Makes an empty tile and fills it texel by texel: `texel` gets u, v and the texel's index. */
function tile(
	size: number,
	relief: number,
	texel: (u: number, v: number, i: number, out: LayerTile) => void,
): LayerTile {
	const texels = size * size;
	const out: LayerTile = {
		size,
		color: new Float32Array(texels * 3),
		height: new Float32Array(texels),
		rough: new Float32Array(texels),
		relief,
	};
	for (let i = 0; i < texels; i++)
		texel(((i % size) + 0.5) / size, (Math.floor(i / size) + 0.5) / size, i, out);
	return out;
}

/** Writes one texel's color, scaled by `tone`. */
function paint(out: LayerTile, i: number, color: Color, tone: number): void {
	out.color[i * 3] = color[0] * tone;
	out.color[i * 3 + 1] = color[1] * tone;
	out.color[i * 3 + 2] = color[2] * tone;
}

/** The index of a texel whose column and row may lie past the tile's edges, where it wraps. */
function wrapped(size: number, column: number, row: number): number {
	return (((row % size) + size) % size) * size + (((column % size) + size) % size);
}

/** The colors that a shape mixes between by `t`. */
function mixed(a: Color, b: Color, t: number): Color {
	return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Turf: blades drawn one over another in clumps, over a dark floor, with some gone to straw. */
function grass(size: number, seed: number): LayerTile {
	const noise = new Noise(seed);
	const next = random(seed + 11);
	const out = tile(size, 0.016, (u, v, i, to) => {
		const floor = noise.fbm2(u * 16, v * 16, 4, 16);
		paint(to, i, [0.21, 0.215, 0.15], 0.85 + 0.35 * floor);
		to.height[i] = 0.14 + 0.12 * floor;
		to.rough[i] = 0.95;
	});
	const scale = size / BASE;
	for (let blade = 0; blade < 15000; blade++) {
		const x = next();
		const y = next();
		// Blades crowd on the clumps and thin out between them.
		const clump = clamp(0.55 + 0.9 * noise.fbm2(x * 7, y * 7, 3, 7));
		if (next() > 0.25 + clump) continue;
		const length = (16 + 26 * next()) * scale * (0.6 + 0.6 * clump);
		const lean = next() * TAU;
		const bend = (next() - 0.5) * 1.6;
		const top = 0.35 + 0.6 * clump * (0.55 + 0.45 * next());
		const straw = next() < 0.16 ? 0.35 + 0.5 * next() : 0.12 * next();
		const tip = mixed([0.41, 0.465, 0.29], [0.63, 0.575, 0.41], straw);
		const root = mixed([0.2, 0.245, 0.155], [0.35, 0.305, 0.21], straw);
		const tone = 0.82 + 0.34 * next();
		let px = x * size;
		let py = y * size;
		const steps = Math.ceil(length);
		for (let step = 0; step < steps; step++) {
			const t = step / steps;
			const angle = lean + bend * t;
			px += Math.cos(angle);
			py += Math.sin(angle);
			const width = Math.max(1, Math.round(2.4 * scale * (1 - t * 0.7)));
			// A blade rises from the floor, arches and falls a little toward its tip.
			const height = 0.16 + (top - 0.16) * Math.sin(Math.min(t * 1.25, 1) * Math.PI * 0.5);
			const color = mixed(root, tip, t);
			for (let side = 0; side < width; side++) {
				const i = wrapped(
					size,
					Math.floor(px - Math.sin(angle) * (side - width / 2)),
					Math.floor(py + Math.cos(angle) * (side - width / 2)),
				);
				if ((out.height[i] as number) > height) continue;
				out.height[i] = height;
				paint(out, i, color, tone);
				out.rough[i] = 0.92 - 0.22 * t;
			}
		}
	}
	return out;
}

/** Raises rounded stones out of a tile: `count` of them, from `small` to `large` texels across. */
function stones(
	out: LayerTile,
	seed: number,
	count: number,
	small: number,
	large: number,
	colors: readonly [Color, Color],
): void {
	const { size } = out;
	const next = random(seed);
	const scale = size / BASE;
	for (let stone = 0; stone < count; stone++) {
		const x = next() * size;
		const y = next() * size;
		// Most stones are small.
		const radius = (small + (large - small) * next() ** 4) * scale * 0.5;
		const turn = next() * TAU;
		const flat = 0.6 + 0.4 * next();
		const color = mixed(colors[0], colors[1], next());
		const tone = 0.8 + 0.4 * next();
		const rise = 0.12 + (0.34 * radius) / (large * scale * 0.5);
		const reach = Math.ceil(radius * 1.12);
		const corner = next() * TAU;
		for (let dy = -reach; dy <= reach; dy++)
			for (let dx = -reach; dx <= reach; dx++) {
				const along = (dx * Math.cos(turn) + dy * Math.sin(turn)) / radius;
				const over = (dy * Math.cos(turn) - dx * Math.sin(turn)) / (radius * flat);
				// Broken corners push the round outline in and out.
				const angle = Math.atan2(over, along);
				const outline =
					1 + 0.07 * Math.cos(3 * angle + corner) + 0.045 * Math.cos(5 * angle - 2 * corner);
				const far = (along * along + over * over) / (outline * outline);
				if (far >= 1) continue;
				const i = wrapped(size, Math.floor(x + dx), Math.floor(y + dy));
				// The top is worn flat and the sides fall off steeply.
				const dome = Math.min(Math.sqrt(1 - far) * 1.3, 1);
				const height = Math.min((out.height[i] as number) * 0.4 + 0.2 + rise * dome, 1);
				if (height <= (out.height[i] as number)) continue;
				out.height[i] = height;
				// The stone's foot sits in the dirt.
				paint(out, i, color, tone * (0.72 + 0.28 * Math.min(dome * 1.6, 1)));
				out.rough[i] = 0.8;
			}
	}
}

/** Dry earth: clods and grit, with small stones half sunk in it. */
function soil(size: number, seed: number): LayerTile {
	const noise = new Noise(seed);
	const next = random(seed + 23);
	const out = tile(size, 0.02, (u, v, i, to) => {
		const clods = noise.fbm2(u * 9, v * 9, 5, 9);
		const crumbs = noise.fbm2(u * 44, v * 44, 3, 44);
		const grit = next() - 0.5;
		const high = 0.4 + 0.42 * clods + 0.2 * crumbs + 0.04 * grit;
		const damp = clamp(0.5 - 1.1 * clods);
		paint(
			to,
			i,
			mixed([0.47, 0.375, 0.275], [0.33, 0.255, 0.185], damp),
			0.96 + 0.3 * crumbs + 0.12 * grit,
		);
		to.height[i] = clamp(high);
		to.rough[i] = 0.96 - 0.08 * damp;
	});
	stones(out, seed + 5, 620, 4, 32, [
		[0.52, 0.46, 0.39],
		[0.4, 0.37, 0.34],
	]);
	return out;
}

/** The nearest two of a tile's scattered points to a place, which cut rock into blocks. */
class Cells {
	private readonly points: Float32Array;
	/** The nearest point's cell, and the distance to the edge that it shares with the next. */
	cell = 0;
	edge = 0;
	dx = 0;
	dy = 0;

	constructor(
		readonly count: number,
		seed: number,
	) {
		const next = random(seed);
		this.points = Float32Array.from({ length: count * count * 2 }, () => 0.15 + 0.7 * next());
	}

	/** Finds the nearest points to a place given in cells. */
	find(x: number, y: number): void {
		const { count, points } = this;
		const column = Math.floor(x);
		const row = Math.floor(y);
		let first = 9;
		let second = 9;
		for (let j = row - 1; j <= row + 1; j++)
			for (let k = column - 1; k <= column + 1; k++) {
				const cell = wrapped(count, k, j);
				const dx = x - k - (points[cell * 2] as number);
				const dy = y - j - (points[cell * 2 + 1] as number);
				const far = Math.sqrt(dx * dx + dy * dy);
				if (far < first) {
					second = first;
					first = far;
					this.cell = cell;
					this.dx = dx;
					this.dy = dy;
				} else if (far < second) second = far;
			}
		this.edge = second - first;
	}
}

/** Weathered rock: tilted blocks parted by cracks, with a rough grain and pale and rusty stains. */
function rock(size: number, seed: number): LayerTile {
	const noise = new Noise(seed);
	const next = random(seed + 37);
	const large = new Cells(5, seed + 1);
	const small = new Cells(13, seed + 2);
	const tilts = Float32Array.from({ length: 13 * 13 * 3 }, () => next() - 0.5);
	return tile(size, 0.05, (u, v, i, to) => {
		// The warp bends the blocks' straight edges.
		const warpX = noise.fbm2(u * 6, v * 6, 4, 6) * 0.13;
		const warpY = noise.fbm2(u * 6 + 3, v * 6 + 2, 4, 6) * 0.13;
		const shape = (cells: Cells, tilt: number): number => {
			cells.find((u + warpX) * cells.count, (v + warpY) * cells.count);
			const t = cells.cell * 3;
			return (
				(tilts[t] as number) * 0.6 +
				((tilts[t + 1] as number) * cells.dx + (tilts[t + 2] as number) * cells.dy) * tilt
			);
		};
		const block = shape(large, 2.2);
		// Only some of the blocks' edges have opened into cracks.
		const open = clamp(0.1 + 1.9 * noise.fbm2(u * 5 + 2, v * 5 + 4, 3, 5));
		const crack = clamp(1 - large.edge * 11) * open;
		const chip = shape(small, 1.7);
		const seam = clamp(1 - small.edge * 8) * open * 0.4;
		// Beds of harder and softer rock lie one over another.
		const bed = Math.sin((v * 7 + 1.4 * noise.fbm2(u * 3 + 1, v * 3, 4, 3)) * TAU);
		const swell = noise.fbm2(u * 5, v * 5, 5, 5);
		const grain = noise.fbm2(u * 36, v * 36, 4, 36);
		const height =
			0.54 +
			0.34 * block +
			0.17 * chip +
			0.26 * swell +
			0.14 * grain +
			0.05 * bed -
			0.26 * crack -
			0.12 * seam;
		const pale = clamp(0.5 + 1.2 * noise.fbm2(u * 4 + 1, v * 4 + 3, 4, 4));
		const rust = clamp(1.6 * noise.fbm2(u * 7 + 5, v * 7 + 1, 4, 7) - 0.15);
		const color = mixed(
			mixed([0.4, 0.385, 0.365], [0.555, 0.535, 0.5], pale),
			[0.5, 0.42, 0.33],
			rust * 0.8,
		);
		paint(
			to,
			i,
			color,
			0.97 + 0.34 * grain + 0.2 * chip + 0.045 * bed - 0.34 * crack - 0.12 * seam,
		);
		to.height[i] = clamp(height);
		to.rough[i] = clamp(0.8 + 0.2 * grain + 0.1 * crack - 0.08 * pale);
	});
}

/** Packed snow: soft drifts under a fine grain, glossier where the wind has polished it. */
function snow(size: number, seed: number): LayerTile {
	const noise = new Noise(seed);
	const next = random(seed + 41);
	return tile(size, 0.022, (u, v, i, to) => {
		const drift = noise.fbm2(u * 6, v * 6, 4, 6);
		const crust = noise.fbm2(u * 30, v * 30, 3, 30);
		const grain = next() - 0.5;
		paint(to, i, [0.93, 0.945, 0.965], 0.985 + 0.06 * drift + 0.03 * crust + 0.02 * grain);
		to.height[i] = clamp(0.5 + 0.55 * drift + 0.08 * crust);
		to.rough[i] = clamp(0.66 - 0.25 * drift + 0.12 * crust + 0.1 * grain);
	});
}

/** Dry sand: wind ripples that fork and fade, over a grain of light and dark specks. */
function sand(size: number, seed: number): LayerTile {
	const noise = new Noise(seed);
	const next = random(seed + 53);
	return tile(size, 0.012, (u, v, i, to) => {
		const bend = noise.fbm2(u * 4, v * 4, 4, 4);
		const strength = clamp(0.6 + noise.fbm2(u * 3 + 7, v * 3 + 2, 3, 3));
		const phase = (v * 13 + bend * 1.7) % 1;
		const at = phase < 0 ? phase + 1 : phase;
		// A ripple climbs gently on its windward side and drops on the other.
		const ripple = at < 0.68 ? at / 0.68 : (1 - at) / 0.32;
		const crest = ripple * ripple * (3 - 2 * ripple);
		const grain = next() - 0.5;
		const lumps = noise.fbm2(u * 34, v * 34, 3, 34);
		paint(
			to,
			i,
			mixed([0.7, 0.6, 0.45], [0.82, 0.73, 0.56], clamp(0.35 + 0.5 * crest * strength)),
			0.99 + 0.1 * grain + 0.1 * lumps,
		);
		to.height[i] = clamp(0.28 + 0.44 * crest * strength + 0.18 * bend + 0.1 * lumps);
		to.rough[i] = clamp(0.93 + 0.08 * grain);
	});
}

const LAYERS: Readonly<Record<TerrainLayerName, (size: number, seed: number) => LayerTile>> = {
	grass,
	soil,
	rock,
	snow,
	sand,
};

/** The names of the layers that `layerTile` makes. */
export const LAYER_NAMES = Object.keys(LAYERS) as readonly TerrainLayerName[];

/** Makes one of the built-in layers, `size` texels along each side, from a seed. */
export function layerTile(name: TerrainLayerName, size: number, seed: number): LayerTile {
	return LAYERS[name](size, seed);
}
