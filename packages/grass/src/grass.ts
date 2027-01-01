// GPU grass for null3D: tufts of bent blades over a ground, placed by integer hashes. WebGPU makes
// the blade list in a compute pass, which writes the draw's rows and the count that its near
// shadows read; WebGL2 builds the same rows as an instance batch. The colour hands over to the
// terrain through the blades' own colours, and the per-preset share thins the field.
import {
	type CustomMaterial,
	defineFeature,
	EngineError,
	type InstanceBatch,
	mat4,
	type PerspectiveCamera,
	type QualityPreset,
	quat,
	type RenderPass,
	type ShaderOptions,
	type SketchContext,
	type Texture,
	type Textures,
} from '@null3d/engine';
import type { WindField } from '@null3d/wind';
import grassShader from './grass.wgsl';
import bladesShader from './grass-blades.wgsl';
import { unitAt } from './hash';

declare const __NULL3D_DEV__: boolean | undefined;

/** True in development builds, and whenever no bundler has defined the constant. */
const DEV: boolean = typeof __NULL3D_DEV__ === 'undefined' ? true : __NULL3D_DEV__;

/** The size of a camera, which stands at no scale of its own. */
const ONE = [1, 1, 1] as const;
/** A blade's own swing after a long gust, in hertz, as the blades' shader has it. */
const BLADE_SPRING = 1.4;
/** The share of the damping that would stop a blade's swing at once, as the blades' shader has it. */
const BLADE_DAMPING = 0.3;
/** The share of the High count that each preset draws. */
const PRESET_SHARE: Record<QualityPreset, number> = {
	low: 0.35,
	medium: 0.6,
	high: 1,
	ultra: 1.25,
};
/** The share of the preset's count that the lowest quality tier draws. */
const TIER_SHARE = 0.6;
/** The presets from the thinnest to the thickest. */
const PRESETS: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra'];
/** The width of the squares that group nearby rows, in meters. */
const CELL = 4;
/** The most attempts per tuft, so a ground that mostly refuses grass still ends. */
const ATTEMPTS = 8;
/**
 * How far a blade's lower end reaches under its tuft's root, in meters, so no cut end shows. A blade
 * that grows farther out reaches deeper by as much, since the ground may fall away there.
 */
const SINK = 0.05;
/**
 * The two ways that a tuft grows. `tall` is the share of its triangles that build the tall blades of
 * several segments, and the rest build short blades of one triangle, which hide the soil between
 * them. `width` holds the narrowest and the widest blade, in meters. `dead` is the share of the
 * blades that stand among the green ones as straw, and `straw` the most that a green blade has
 * turned to it: a lawn is watered and mown, so it stays green.
 */
const WILD = {
	tall: 0.5,
	width: [0.01, 0.02],
	short: [0.1, 0.28],
	dead: 0.12,
	straw: 0.35,
} as const;
const LAWN = {
	tall: 0.1,
	width: [0.007, 0.012],
	short: [0.12, 0.3],
	dead: 0.01,
	straw: 0.05,
} as const;
/** The share of the tufts in clumps that raise their seed stem. */
const STEM_TUFTS = 0.35;
/** How far a blade without a shape folds along its middle, as each half's slope. */
const FOLD = 0.45;
/** How far a seed stem has turned to straw. */
const STEM_STRAW = 0.43;
/** The steps to a meter that a tuft's place moves in. */
const PLACE_STEPS = 2048;
/**
 * A place moved to the middle of its step. The blade list's data holds a middle exactly, so every
 * way to draw the grass finds the same root. The shader picks a tuft's stem and tint by the square
 * that its root rounds to, and a middle stands clear of each square's border. So the rounding that
 * a moving camera changes never moves a tuft to the next square.
 */
const stepped = (place: number) => (Math.floor(place * PLACE_STEPS) + 0.5) / PLACE_STEPS;
/** The light that a blade's tip lets through from behind, as a share of what it sends back. */
const TRANSLUCENCY = 0.8;
/** A blade's root's lift above the ground, in meters. */
const LIFT = 0.02;
/** How far a batch's own draw range reaches past the distance limit, as a scale of it. */
const BATCH_REACH = 1.1;
/** The texels across the blade list's tuft data texture. */
const TUFT_COLUMNS = 2048;
/** The numbers that a blade-list pass takes: the camera and its lens, then the count and material. */
const CULL_VALUES = 24;

/**
 * The shape of a cover's blades, which `createGrass` gives every blade in place of its own narrowing
 * strip.
 *
 * @category api/grass
 */
export interface GrassBladeShape {
	/**
	 * The blade's width in meters at a share of its length, from 0 at the root to 1 at the tip. A
	 * width of 0 at the tip closes the blade there.
	 */
	readonly widthAt: (t: number) => number;
	/**
	 * The degrees that each half of the blade rises from its keel. Above 0, a row across the blade
	 * holds a third vertex at the keel and the two halves light apart. At 0 the blade is a flat strip.
	 */
	readonly fold: number;
}

/**
 * What `createGrass` takes: the ground, the area, the count at the High preset, and the seed.
 *
 * @category api/grass
 */
export interface GrassOptions {
	/** The ground's height at a point, in meters. The grass stands on it and avoids steep ground. */
	readonly height: (x: number, z: number) => number;
	/** The square that the grass fills, centered on `x` and `z`, with a side of `size` meters. */
	readonly area: { readonly x: number; readonly z: number; readonly size: number };
	/** The tufts at the High preset. Low, Medium and Ultra draw 0.35, 0.6 and 1.25 of it. */
	readonly count: number;
	/** The seed that places every tuft and grows every blade, the same on every device. */
	readonly seed: number;
	/**
	 * The size of each tuft: the count of tall blades whose triangles it may use. The default is 13.
	 * A tuft gives a part of those triangles to short blades near the ground, which take one each.
	 * A tuft of 1 or 2 is too small to hold a seed stem.
	 */
	readonly blades?: number;
	/** The segments of each blade. The default is 3. */
	readonly segments?: number;
	/** The shapes of tuft, each one draw. The default is 1. */
	readonly shapes?: number;
	/**
	 * Says whether grass grows at a point, as `mask` does, for ground that holds a road or a wall.
	 * A tuft grows only where both allow it. Without either, the slope alone decides.
	 */
	readonly where?: (x: number, z: number) => boolean;
	/** The blades' color, which meets the ground's own at their roots. The default is a fresh green. */
	readonly color?: string;
	/**
	 * The shape that every blade takes: its width along its length and the fold of its keel. Give a
	 * plant's own blade with the plant's own color, so the cover reads as the same grass where the
	 * plant stands in it. Each blade draws it a little narrower or wider. Without it
	 * each blade narrows to a point.
	 */
	readonly blade?: GrassBladeShape;
	/**
	 * The distance between the middles of two clumps, in meters. The tufts of one clump draw toward
	 * its middle and share its height, its lean and its color, as wild grass grows. The default is
	 * 0.5. A mown lawn grows no clumps, so give it 0. It then keeps its color, with no dry tips.
	 */
	readonly clump?: number;
	/**
	 * How much light a blade lets through from behind at its tip, from 0 to 1, as a share of the
	 * light that it sends back. Grass between the camera and a low sun glows by it, in the blade's
	 * own color and more toward the tip. The default is 0.8, and 0 lets none through. The grass reads
	 * it once, when `createGrass` makes it.
	 */
	readonly translucency?: number;
	/** The steepest ground that a tuft grows on, as rise over run. The default is 0.6. */
	readonly maxSlope?: number;
	/**
	 * Where grass may grow. A candidate on ground that the mask refuses is skipped, as water, a rock
	 * or a footprint leaves no grass. The tufts near its edge often stay low. Leave it out to grow
	 * grass wherever the ground is not steep.
	 */
	readonly mask?: (x: number, z: number) => boolean;
	/**
	 * The wind add-on's field, the one that the scene's other swaying things read. The blades bend
	 * in its air, and a page that leaves it out grows grass that stands still.
	 */
	readonly wind?: WindField;
	/** How far a blade bends at its tip for each meter a second of air. The default is 0.04. */
	readonly sway?: number;
	/**
	 * The distance from the camera out to which the blades sway, in meters. Past it they stand
	 * still, so a far shadow cascade that only the grass reaches keeps the layer it holds. The
	 * default, 0, sways at every distance.
	 */
	readonly swayDistance?: number;
	/**
	 * The distance from the camera past which no grass draws, in meters. The tufts shrink into the
	 * ground one after another over the last fifth of it, so no line shows. The default draws as
	 * far as a tuft is taller than about one pixel.
	 */
	readonly drawDistance?: number;
	/**
	 * The distance from the camera past which the grass casts no shadow, in meters, with the same
	 * fade as `drawDistance`. The default casts as far as a tuft is taller than about one texel of
	 * the shadow map. While the `camera` is farther than this from every tuft, the shadow maps
	 * draw nothing of the grass, so its shadows cost nothing.
	 */
	readonly shadowDistance?: number;
	/**
	 * The camera that draws the hill. Give it to cull the tiles outside the view and to thin the
	 * far tufts, which widens their blades so the ground stays covered. The tufts that are too small
	 * to see then draw nothing. Without it every tuft in the preset's share draws at full width, as
	 * on a page that does not draw the hill.
	 */
	readonly camera?: PerspectiveCamera;
	/**
	 * True lets WebGPU build the blade list in a compute pass, and the grass's near shadows follow
	 * its count. The default is true. Give false for a page that drives the rows itself, which
	 * draws an instance batch on both GPU paths.
	 */
	readonly compute?: boolean;
}

/**
 * The grass that `createGrass` made: the draws, and the calls that draw a preset's share and give
 * them the frame's air.
 *
 * @category api/grass
 */
export interface Grass {
	/** The drives, one for each shape: WebGPU's compute list, or WebGL2's instance batch. */
	readonly draws: readonly GrassDraw[];
	/** The instance batches that draw, which is empty when a compute pass fills the rows. */
	readonly batches: readonly InstanceBatch[];
	/** Draws the preset's share of the tufts. */
	fit(preset: QualityPreset): void;
	/**
	 * Changes the distance from the camera out to which the blades sway, in meters. A page that
	 * gives the grass a preset's distance calls it when the preset changes.
	 */
	setSwayDistance(distance: number): void;
	/**
	 * Gives the blades the field's newest state for this frame. Call it once in each frame, before
	 * the frame draws. It also gives the blades the field's new texture and box after a preset change
	 * that makes the field's grid again.
	 */
	setWindLayer(field: WindField): void;
	/**
	 * Removes the grass with its draws, its blade lists, its meshes and its materials. Any call on
	 * the grass after it throws E1101.
	 */
	destroy(): void;
}

/**
 * One shape's tufts: the rows that draw them and the draw that fills them.
 *
 * @category api/grass
 */
export interface GrassDraw {
	/** The instance batch that WebGL2 draws, or undefined when a compute pass fills the rows. */
	readonly batch?: InstanceBatch;
	/** The material that the rows draw with. */
	readonly material: GrassMaterial;
}

/**
 * The part of a grass material that the grass itself sets.
 *
 * @category api/grass
 */
export interface GrassMaterial {
	/** Sets one of the material's uniforms, by the name of its WGSL's field. */
	setUniform(name: string, value: number | readonly [number, number]): void;
	/** Gives the most that the blades' tips move in a second, in meters, as a material takes it. */
	setSwaySpeed(flat: number, perScale?: number): void;
}

/**
 * A tuft's place, turn and traits, as the rows take them. The placement reads only integer
 * hashes, so every device places the same tufts from the same seed.
 *
 * @category api/grass
 */
export interface GrassTuft {
	/** The place on the ground, with the root's lift. */
	readonly x: number;
	readonly y: number;
	readonly z: number;
	/** The turn about up, in radians. */
	readonly turn: number;
	/** The tuft's size, as a scale of its grown shape. */
	readonly size: number;
	/** The height that the tuft's clump gives it, as a scale on top of its size. */
	readonly height: number;
	/** Where the tuft's up direction points along x and along z. Both are 0 for an upright tuft. */
	readonly leanX: number;
	readonly leanZ: number;
	/** A value from 0 to 1 that picks the tuft's tint. */
	readonly tint: number;
}

/** One clump of the grass: its middle on the ground, and what its tufts share. */
interface Clump {
	readonly x: number;
	readonly z: number;
	readonly height: number;
	readonly leanX: number;
	readonly leanZ: number;
}

/** The meters between the middles of two clumps, where the options give none. */
const CLUMP_SPACING = 0.5;
/** The tufts of ground without clumps: they stand upright at their own height. */
const LONE = { height: 1, leanX: 0, leanZ: 0 } as const;
/** The key that sets a clump's choices apart from a tuft's. */
const CLUMP_KEY = 0x636c;
/** The shortest and the tallest clump, as scales of a tuft's grown height. */
export const CLUMP_HEIGHT = [0.35, 1.65] as const;
/** The sine of the steepest angle that a clump leans from upright. */
const CLUMP_LEAN = 0.55;
/** How far a tuft moves from its place toward its clump's middle, as a share of the way. */
const CLUMP_PULL = 0.35;
/** The farthest that a tuft moves so along x and along z, in meters, so wide clumps bare no ground. */
const CLUMP_PULL_MOST = 0.2;
/** How far a tuft's own height goes from its clump's, either way, as a share. */
const CLUMP_LEVEL = 0.2;
/** How far inside the edge of the masked ground the grass grows low, in meters, and how low. */
const EDGE = { width: 0.5, height: 0.5 } as const;

/**
 * Finds the clump that a point belongs to: the nearest of the middles that the seed puts one to a
 * cell of a square grid. Each cell's clump is made once.
 */
function clumpFinder(seed: number, spacing: number): (x: number, z: number) => Clump {
	const columns = new Map<number, Map<number, Clump>>();
	const clumpOf = (column: number, row: number): Clump => {
		let cells = columns.get(column);
		if (!cells) {
			cells = new Map();
			columns.set(column, cells);
		}
		let clump = cells.get(row);
		if (!clump) {
			const pick = (choice: number) => unitAt(seed, CLUMP_KEY, column, row, choice);
			const heading = pick(3) * Math.PI * 2;
			const lean = CLUMP_LEAN * pick(4);
			clump = {
				x: (column + pick(0)) * spacing,
				z: (row + pick(1)) * spacing,
				height: CLUMP_HEIGHT[0] + (CLUMP_HEIGHT[1] - CLUMP_HEIGHT[0]) * pick(2),
				leanX: Math.cos(heading) * lean,
				leanZ: Math.sin(heading) * lean,
			};
			cells.set(row, clump);
		}
		return clump;
	};
	return (x, z) => {
		const column = Math.floor(x / spacing);
		const row = Math.floor(z / spacing);
		let nearest = clumpOf(column, row);
		let least = Number.POSITIVE_INFINITY;
		for (let c = column - 1; c <= column + 1; c++)
			for (let r = row - 1; r <= row + 1; r++) {
				const clump = clumpOf(c, r);
				const away = (clump.x - x) ** 2 + (clump.z - z) ** 2;
				if (away < least) {
					least = away;
					nearest = clump;
				}
			}
		return nearest;
	};
}

/** The meters between the middles of two clumps, or 0 for grass that grows none. */
function spacingOf({ clump = CLUMP_SPACING }: GrassOptions): number {
	return clump > 0 && Number.isFinite(clump) ? clump : 0;
}

/** A distance limit in meters as the shaders take it, where 0 stands for none. */
function limitOf(distance = 0): number {
	return distance > 0 && Number.isFinite(distance) ? distance : 0;
}

/** A share from 0 to 1 as the shader takes it. A value that is no number stands for none. */
function shareOf(share: number): number {
	return share > 0 ? Math.min(1, share) : 0;
}

/** `place` moved toward a clump's `middle`, and kept within `half` of the area's own middle. */
function drawnTo(place: number, middle: number, about: number, half: number): number {
	const inside = Math.min(about + half, Math.max(about - half, middle));
	const way = (inside - place) * CLUMP_PULL;
	return place + Math.min(CLUMP_PULL_MOST, Math.max(-CLUMP_PULL_MOST, way));
}

/**
 * Places the tufts of one shape on the ground, by integer hash, and skips the ground steeper than
 * the option allows and the ground that the mask refuses. The tufts of one clump draw together and
 * share its height and lean, and every shape grows in the same clumps. The calls with one seed,
 * shape and count give the same list on every device.
 *
 * @category api/grass
 */
export function placeTufts(options: GrassOptions, shape: number, count: number): GrassTuft[] {
	const { area, seed, height, mask } = options;
	const maxSlope = options.maxSlope ?? 0.6;
	const step = 0.25;
	const spacing = spacingOf(options);
	const clumpNear = spacing > 0 ? clumpFinder(seed, spacing) : undefined;
	const tufts: GrassTuft[] = [];
	for (let i = 0; tufts.length < count && i < count * ATTEMPTS; i++) {
		let x = area.x + (unitAt(seed, i, shape, 0) - 0.5) * area.size;
		let z = area.z + (unitAt(seed, i, shape, 1) - 0.5) * area.size;
		const clump = clumpNear?.(x, z);
		if (clump) {
			x = drawnTo(x, clump.x, area.x, area.size / 2);
			z = drawnTo(z, clump.z, area.z, area.size / 2);
		}
		x = stepped(x);
		z = stepped(z);
		if (mask && !mask(x, z)) continue;
		// A tuft looks once, a random way out. The nearer it stands to the edge, the more often it
		// sees bare ground and stays low, so a patch ends in a ragged low rim.
		let grown = (clump ?? LONE).height;
		if (clump) {
			const way = unitAt(seed, i, shape, 6) * Math.PI * 2;
			const out = EDGE.width * unitAt(seed, i, shape, 7);
			const seen = [x + Math.cos(way) * out, z + Math.sin(way) * out] as const;
			const inside = Math.max(Math.abs(seen[0] - area.x), Math.abs(seen[1] - area.z));
			const rim = inside <= area.size / 2 && mask?.(...seen) === false;
			grown *= (1 + CLUMP_LEVEL * (2 * unitAt(seed, i, shape, 8) - 1)) * (rim ? EDGE.height : 1);
		}
		const y = height(x, z);
		const dx = (height(x + step, z) - height(x - step, z)) / (2 * step);
		const dz = (height(x, z + step) - height(x, z - step)) / (2 * step);
		if (Math.hypot(dx, dz) > maxSlope || options.where?.(x, z) === false) continue;
		tufts.push({
			x,
			y: y - LIFT,
			z,
			turn: unitAt(seed, i, shape, 2) * Math.PI * 2,
			size: 0.9 + 0.3 * unitAt(seed, i, shape, 3),
			height: grown,
			leanX: (clump ?? LONE).leanX,
			leanZ: (clump ?? LONE).leanZ,
			tint: unitAt(seed, i, shape, 5),
		});
	}
	return tufts;
}

/**
 * One tuft's mesh arrays, which `scene.geometry.fromArrays` takes.
 *
 * @category api/grass
 */
export interface TuftMesh {
	readonly positions: Float32Array;
	readonly normals: Float32Array;
	/**
	 * How far each vertex stands from the middle of its blade along x and z, in meters, plus 0.5,
	 * in red and green. The shader widens the blades of far tufts by it.
	 * Blue is 1 on a seed stem and 0 on a blade.
	 */
	readonly colors: Float32Array;
	/**
	 * The place across the blade in u, and along it from its root in v, both from 0 to 1.
	 */
	readonly uvs: Float32Array;
	/**
	 * In u, how far the blade has turned to straw, from 0 for a green blade to 1 for a dead one. One
	 * blade holds one value, so a sample past the blade's edge, as at a smoothed outline, reads the
	 * blade's own. V is 1 for a lawn, whose green the shader leaves alone, and 0 for wild grass.
	 */
	readonly uvs1: Float32Array;
	readonly indices: number[];
}

/**
 * One tuft's mesh: blades that start close together, fan out and curve over. The outer blades are
 * shorter and droop more. Each blade's own height, width and bend differ, and its lower end stands
 * under the ground. A few blades are dead. One is a thin seed stem that stands clear above the
 * rest, and the shader raises it in some tufts. Short blades of one triangle fill the space between
 * them. A lawn has narrower blades, nearly all of them short and green. Each blade is a strip whose
 * normal leans up so it lights like the ground. A blade narrows to a point, or takes the width and
 * the keel that a blade shape gives it.
 *
 * @category api/grass
 */
export function tuftMesh(
	seed: number,
	blades: number,
	segments: number,
	blade?: GrassBladeShape,
	lawn = false,
): TuftMesh {
	let index = 0;
	const next = () => unitAt(seed, index++);
	// A shape with a fold shows its keel: the two halves rise from the midrib by the fold, so a row
	// of its cross-section holds a vertex at the midrib between the two sides.
	const across = blade && blade.fold > 0 ? 3 : 2;
	const growth = lawn ? LAWN : WILD;
	const mown = lawn ? 1 : 0;
	// A blade of one segment takes one triangle for the two of each further segment.
	const cost = 2 * segments - 1;
	const tall = segments > 1 ? Math.max(1, Math.round(blades * growth.tall)) : blades;
	const total = tall + (blades - tall) * cost;
	const vertices = tall * (segments * across + 1) + (total - tall) * (across + 1);
	const positions = new Float32Array(vertices * 3);
	const normals = new Float32Array(vertices * 3);
	const colors = new Float32Array(vertices * 3);
	const uvs = new Float32Array(vertices * 2);
	const uvs1 = new Float32Array(vertices * 2);
	const indices: number[] = [];
	for (let b = 0, first = 0; b < total; b++) {
		const short = b >= tall;
		const rows = short ? 1 : segments;
		const angle = next() * Math.PI * 2;
		const [ox, oz] = [Math.cos(angle), Math.sin(angle)];
		// How far out in the tuft the blade grows, which sets its lean and its droop.
		const outer = next();
		const root = 0.008 + 0.07 * outer;
		const stem = b > 0 && b === tall - 1;
		const dead = !stem && next() < growth.dead;
		const height = stem
			? 0.42 + 0.06 * next()
			: short
				? between(growth.short, next())
				: (0.14 + 0.3 * next() ** 1.5) * (1 - 0.3 * outer) * (dead ? 0.7 : 1);
		const lean = (stem ? 0.08 + 0.25 * outer : 0.12 + 0.75 * outer) * height;
		const droop = stem ? 0.05 : 0.08 + 0.3 * outer;
		// A shaped blade takes a scale of its shape's width.
		const width =
			(blade ? 0.75 + 0.35 * next() : between(growth.width, next())) * (stem ? 0.55 : 1);
		// Each green blade is yellow in its own measure.
		const straw = dead ? 1 : stem ? STEM_STRAW * (1 - mown) : growth.straw * next() ** 2;
		const twist = angle + Math.PI / 2 + (next() - 0.5) * 0.8;
		const [sx, sz] = [Math.cos(twist), Math.sin(twist)];
		// The face's normal, across the strip, leaned up by two thirds.
		const [fx, fz] = [-sz, sx];
		const length = Math.hypot(fx * 0.35, 1, fz * 0.35);
		const [nx, ny, nz] = [(fx * 0.35) / length, 1 / length, (fz * 0.35) / length];
		// A keel turns each half's normal away from the flat face by the fold, so the two halves
		// light apart as a keeled blade does. The across direction, square to the face, is the
		// axis the normal turns about.
		const fold = across === 3 && blade ? radians(blade.fold) : 0;
		const [sinFold, cosFold] = [Math.sin(fold), Math.cos(fold)];
		const along = sx * nx + sz * nz;
		const [ax, ay, az] = [sx - nx * along, -ny * along, sz - nz * along];
		const axis = Math.hypot(ax, ay, az) || 1;
		for (let j = 0; j <= rows; j++) {
			const t = j / rows;
			const cx = ox * (root + lean * t * t);
			const cz = oz * (root + lean * t * t);
			const cy = height * (t - droop * t * t) - (j === 0 ? SINK + root : 0);
			// A blade without a shape is narrow at its root, widest above it, and closes in a point.
			const half =
				(width / 2) *
				(blade ? blade.widthAt(t) : (1 - t) ** 0.9 * (0.7 + 0.3 * Math.min(1, t * 3)));
			// A keel lifts each side of the cross-section, and the tip closes on one vertex.
			const rise = across === 3 && blade ? half * Math.sin(radians(blade.fold)) : 0;
			if (j === rows) {
				const v = first + rows * across;
				positions.set([cx, cy, cz], v * 3);
				normals.set([nx, ny, nz], v * 3);
				colors.set([0.5, 0.5, stem ? 1 : 0], v * 3);
				uvs.set([0.5, t], v * 2);
				uvs1.set([straw, mown], v * 2);
				continue;
			}
			for (let s = 0; s < across; s++) {
				const side = across === 2 ? s * 2 - 1 : s - 1;
				const v = first + j * across + s;
				positions.set(
					[cx + sx * half * side, cy + Math.abs(side) * rise, cz + sz * half * side],
					v * 3,
				);
				const [tx, ty, tz] = [
					nx * cosFold - side * (ax / axis) * sinFold,
					ny * cosFold - side * (ay / axis) * sinFold,
					nz * cosFold - side * (az / axis) * sinFold,
				];
				const turn = Math.hypot(tx, ty, tz) || 1;
				normals.set([tx / turn, ty / turn, tz / turn], v * 3);
				colors.set([0.5 + sx * half * side, 0.5 + sz * half * side, stem ? 1 : 0], v * 3);
				uvs.set([s / (across - 1), t], v * 2);
				uvs1.set([straw, mown], v * 2);
			}
		}
		for (let j = 0; j < rows - 1; j++) {
			for (let s = 0; s < across - 1; s++) {
				const a = first + j * across + s;
				const b = first + (j + 1) * across + s;
				indices.push(a, a + 1, b, a + 1, b + 1, b);
			}
		}
		// The last row closes in the tip's one vertex.
		const last = first + (rows - 1) * across;
		const tip = first + rows * across;
		for (let s = 0; s < across - 1; s++) indices.push(last + s, last + s + 1, tip);
		first = tip + 1;
	}
	return { positions, normals, colors, uvs, uvs1, indices };
}

/** The value a share of the way from one end of a range to the other. */
function between([least, most]: readonly [number, number], share: number): number {
	return least + (most - least) * share;
}

/** The box round the roots of one draw's tufts, and the switch of the draw's shadows. */
interface Caster {
	readonly low: readonly number[];
	readonly high: readonly number[];
	casts: boolean;
	set(casts: boolean): void;
}

/** The box round the roots of a draw's tufts, as its lowest and its highest corner. */
function boxOf(tufts: readonly GrassTuft[]): Pick<Caster, 'low' | 'high'> {
	const low = [Infinity, Infinity, Infinity];
	const high = [-Infinity, -Infinity, -Infinity];
	for (const { x, y, z } of tufts)
		[x, y, z].forEach((at, axis) => {
			low[axis] = Math.min(low[axis] as number, at);
			high[axis] = Math.max(high[axis] as number, at);
		});
	return { low, high };
}

/** An angle in degrees as radians. */
function radians(degrees: number): number {
	return (degrees * Math.PI) / 180;
}

/** Scratch quaternions for each tuft's turn and its lean. */
const spin = quat.create();
const tilt = quat.create();
/** The up direction of an upright tuft. */
const UP = [0, 1, 0] as const;

/** The rotation that turns a tuft about up and then leans it, in `out`. */
function tuftRotation(out: typeof spin, tuft: GrassTuft): typeof spin {
	const { leanX, leanZ } = tuft;
	quat.rotationTo(tilt, UP, [leanX, Math.sqrt(1 - leanX * leanX - leanZ * leanZ), leanZ]);
	return quat.multiply(out, tilt, quat.fromEuler(out, 0, tuft.turn, 0));
}

/**
 * Orders a draw's tufts so each preset's share is spread over the hill and nearby rows sit
 * together, which lets the engine's culling skip groups of 64 rows that are out of view.
 */
function ordered(tufts: readonly GrassTuft[], high: number): GrassTuft[] {
	const key = (t: GrassTuft) => Math.floor(t.x / CELL) * 1000 + Math.floor(t.z / CELL);
	const bands: GrassTuft[] = [];
	let from = 0;
	for (const preset of PRESETS) {
		const to = Math.min(tufts.length, Math.ceil(high * PRESET_SHARE[preset]));
		for (const tuft of tufts.slice(from, to).sort((a, b) => key(a) - key(b))) bands.push(tuft);
		from = to;
	}
	return bands;
}

/**
 * Makes the grass: one draw for each tuft shape, filled with the placed tufts, and the calls that
 * draw a preset's share and give the blades the frame's air. A page awaits it in its setup.
 *
 * @param ctx The sketch's context.
 * @param options The ground, the area, the count and the seed.
 * @returns The grass's draws, ready to draw.
 * @category api/grass
 */
export async function createGrass(ctx: SketchContext, options: GrassOptions): Promise<Grass> {
	const shapes = Math.max(1, Math.floor(options.shapes ?? 1));
	const blades = Math.max(1, Math.floor(options.blades ?? 13));
	const segments = Math.max(1, Math.floor(options.segments ?? 3));
	const drawDistance = limitOf(options.drawDistance);
	const shadowDistance = limitOf(options.shadowDistance);
	// The lowest quality tier's weak GPUs draw the blades with the plain builds, without the light
	// that shines through their tips. A page that names its own share keeps it.
	const lowest = ctx.quality?.governor?.lowest === true;
	const translucency = shareOf(options.translucency ?? (lowest ? 0 : TRANSLUCENCY));
	/** The field's settings as the settings texture holds them, so a change costs one upload. */
	const held = options.wind ? readingData(options.wind.air) : undefined;
	const airSettings = held
		? readingTexture(ctx.textures, held)
		: stillTextures(ctx.textures).airSettings;
	const sway = options.sway ?? 0.04;
	/** The field's texture that the newest material took. */
	let taken: Texture | undefined;
	const takeTextures = () => {
		taken = options.wind?.texture;
		return taken ? { wind: taken, airSettings } : stillTextures(ctx.textures);
	};
	const takeUniforms = () => ({
		windOrigin: options.wind?.origin ?? [0, 0],
		windBox: options.wind?.size ?? 0,
		windStrength: options.wind ? 1 : 0,
		windLayer: 0,
		sway,
		swayDistance: options.swayDistance ?? 0,
		cull: options.camera ? 1 : 0,
		stems: spacingOf(options) ? STEM_TUFTS : 0,
		fold: options.blade ? Math.tan(radians(options.blade.fold)) : FOLD,
		keel: options.blade ? Math.tan(radians(options.blade.fold)) : 0,
		translucency,
		drawDistance,
		shadowDistance,
	});
	const look = {
		color: options.color ?? '#5f9a2a',
		// The mesh's colors hold numbers for the vertex offset, not a color.
		vertexColors: false,
		roughness: 0.75,
		specularIntensity: 0.4,
		doubleSided: true,
		// A material without the option draws the engine's plain builds, so a share of 0 costs nothing.
		...(translucency > 0 && { diffuseTransmission: translucency }),
		contactShadows: false,
		swayDistance: options.swayDistance ?? 0,
	} satisfies Omit<ShaderOptions, 'wgsl'>;
	const draws: GrassDraw[] = [];
	/** The materials of the draws, each with the field's texture that it reads, for a wind's grass. */
	const readers: { material: CustomMaterial<typeof grassShader>; texture: Texture | undefined }[] =
		[];
	const shares: number[] = [];
	const capacities: number[] = [];
	const passes: GradedPass[] = [];
	/** What the grass made, oldest first, so each part goes after the parts that were made before it. */
	const own: { destroy(): void }[] = [];
	let freed = false;
	const free = (): void => {
		if (freed) return;
		freed = true;
		// A pass reads its draw's buffers and its tufts' texture, so the passes go first.
		for (const { pass } of passes) ctx.render.removePass(pass);
		// Newest first, so a draw goes before the texture and the buffers that it reads.
		for (let k = own.length - 1; k >= 0; k--) own[k]?.destroy();
		// The settings of still air belong to every grass that no wind moves.
		if (held) airSettings.destroy();
	};
	const compute = options.compute !== false && ctx.engine.capabilities.tier !== 'webgl2';
	// The camera's basis and lens, which a shape's blade list culls and thins by. The world matrix is
	// the frame before's, and all zeros before the first frame. So a camera with no parent, whose own
	// place and turn are the world's, gives those, which are this frame's. For a camera under a
	// parent the cull lags one frame, and the tile's radius covers the hill that the lag moves past
	// the view's edge.
	const world = new Float64Array(16);
	const turn: [number, number, number, number] = [0, 0, 0, 1];
	const at: [number, number, number] = [0, 0, 0];
	// The camera that the blade list follows, until the page destroys it. The list then keeps the
	// last view that it was given.
	let followed = options.camera;
	const readCamera = (camera: PerspectiveCamera): boolean => {
		try {
			// A destroyed camera throws here in every build, so it is read first.
			camera.getWorldMatrix(world);
			if (!camera.getParent()) {
				camera.getPosition(at);
				camera.getRotation(turn);
				mat4.compose(world, at, turn, ONE);
			}
			return true;
		} catch (error) {
			if ((error as { code?: string }).code !== 'E1101') throw error;
			followed = undefined;
			if (DEV)
				console.warn(
					'null3D grass: the camera that createGrass() got was destroyed. The grass keeps the last view that it had, so it may miss from other views. Keep that camera, and move it, for as long as the grass draws.',
				);
			return false;
		}
	};
	const casters: Caster[] = [];
	/**
	 * Takes a draw out of the shadow maps while every tuft of it stands past the shadow limit, where
	 * the shader has shrunk its shadows away. The maps then draw none of its triangles.
	 */
	const limitShadows = (caster: Caster | undefined): void => {
		if (!caster || shadowDistance === 0) return;
		let square = 0;
		for (let axis = 0; axis < 3; axis++) {
			const at = world[12 + axis] as number;
			const gap = Math.max(
				(caster.low[axis] as number) - at,
				at - (caster.high[axis] as number),
				0,
			);
			square += gap * gap;
		}
		const casts = square < shadowDistance * shadowDistance;
		if (casts === caster.casts) return;
		caster.casts = casts;
		caster.set(casts);
	};
	const followCamera = (camera: PerspectiveCamera, shape: number): void => {
		const { pass, values } = passes[shape] as GradedPass;
		if (!readCamera(camera)) return;
		limitShadows(casters[shape]);
		const tanY = Math.tan((camera.fov * Math.PI) / 360);
		const view = ctx.engine.viewport;
		const aspect = view.width / Math.max(1, view.height);
		values[0] = world[12] as number;
		values[1] = world[13] as number;
		values[2] = world[14] as number;
		values[3] = 1;
		values[4] = world[0] as number;
		values[5] = world[1] as number;
		values[6] = world[2] as number;
		values[7] = tanY;
		values[8] = world[4] as number;
		values[9] = world[5] as number;
		values[10] = world[6] as number;
		values[11] = aspect;
		// The camera looks down its own -z, which is the world matrix's third column.
		values[12] = -(world[8] as number);
		values[13] = -(world[9] as number);
		values[14] = -(world[10] as number);
		values[15] = camera.near;
		values[19] = camera.far;
		// The middle of a shifted view, across and up per unit along the view.
		const shift = camera.lensShift;
		values[20] = 2 * shift[0] * tanY * aspect;
		values[21] = 2 * shift[1] * tanY;
		ctx.render.setPassUniforms(pass, values);
	};
	const high = Math.max(1, Math.floor(options.count));
	const makeShape = async (shape: number): Promise<void> => {
		const shapeHigh = Math.ceil(high / shapes);
		const wanted = Math.ceil(shapeHigh * PRESET_SHARE.ultra);
		const place = () => ordered(placeTufts(options, shape, wanted), shapeHigh);
		const rows = place();
		const capacity = rows.length;
		capacities.push(capacity);
		if (compute) {
			// The texture is made before the draw that reads it, so the draw is freed first.
			const texture = tuftTexture(ctx.textures, rows, place);
			own.push(texture);
			const draw = await ctx.scene.addComputeInstances(
				defineFeature({
					name: `grass-blades-${shape}`,
					frame: 'opaque',
					kind: 'draw',
					band: 'normal',
					views: ['main'],
					// The engine asks this once before each frame, so the blade list follows the camera
					// with no call from the page.
					...(options.camera && {
						ready: () => {
							if (passes[shape] && followed) followCamera(followed, shape);
							return true;
						},
					}),
				}),
				{
					...look,
					// The engine makes the material once the draw's code has arrived. The field's grid may
					// change until then, so the engine asks for the field's texture and box at that moment.
					get textures() {
						return takeTextures();
					},
					get uniforms() {
						return takeUniforms();
					},
					shader: grassShader,
					vertices: tuftMesh(
						101 + shape,
						blades,
						segments,
						options.blade,
						spacingOf(options) === 0,
					),
					capacity,
					count: 0,
				},
			);
			own.push(draw);
			draw.object.setCastShadows(true);
			casters.push({
				...boxOf(rows),
				casts: true,
				set: (casts) => draw.object.setCastShadows(casts),
			});
			draw.object.setReceiveShadows(true);
			// The pass's values: the camera's place and flag, its right, up and forward with its
			// lens, then the tufts that the preset draws, the material's index, the data texture's
			// width and the distance limit.
			const values = new Array<number>(CULL_VALUES).fill(0);
			values[16] = Math.min(capacity, shapeHigh);
			values[17] = draw.materialIndex;
			values[18] = TUFT_COLUMNS;
			values[22] = drawDistance;
			passes.push({
				values,
				pass: ctx.render.addPass({
					kind: 'compute',
					description: defineFeature({
						name: `grass-blades-${shape}-fill`,
						frame: 'opaque',
						kind: 'compute',
						band: 'before',
					}),
					wgsl: bladesShader,
					buffers: [draw.counts, draw.instances],
					textures: [texture],
					dispatch: [1, 1, 1],
					values,
				}),
			});
			readers.push({ material: draw.material, texture: taken });
			draws.push({ material: draw.material });
		} else {
			const material = ctx.materials.shader({
				...look,
				textures: takeTextures(),
				uniforms: takeUniforms(),
				wgsl: grassShader,
			});
			own.push(material);
			// The wind bends the blades in the shader, and the field thins by distance itself.
			const mesh = ctx.geometry.fromArrays({
				...tuftMesh(101 + shape, blades, segments, options.blade, spacingOf(options) === 0),
				levels: false,
			});
			own.push(mesh);
			const batch = ctx.scene.createInstances(mesh, rows.length, {
				material,
				castShadows: true,
				receiveShadows: true,
			});
			own.push(batch);
			const positions = batch.positions;
			const rotations = batch.rotations;
			const scales = batch.scales;
			rows.forEach((tuft, row) => {
				positions.set([tuft.x, tuft.y, tuft.z], row * 3);
				rotations.set(tuftRotation(spin, tuft), row * 4);
				scales.set([tuft.size, tuft.size * tuft.height, tuft.size], row * 3);
			});
			batch.markDirty();
			casters.push({ ...boxOf(rows), casts: true, set: (casts) => batch.setCastShadows(casts) });
			// The engine then skips whole groups of rows past the limit. Its own fade starts where the
			// shader has shrunk every tuft away.
			if (drawDistance > 0) batch.setDrawRange(0, drawDistance * BATCH_REACH);
			readers.push({ material, texture: taken });
			draws.push({ batch, material });
		}
		shares.push(shapeHigh);
	};
	try {
		for (let shape = 0; shape < shapes; shape++) await makeShape(shape);
	} catch (error) {
		// A page may destroy the wind while a draw's code arrives. The shapes before it go too.
		free();
		throw error;
	}
	let destroyed = false;
	/** Throws E1101 for a call that reaches the grass after its destroy. */
	const live = (call: string) => {
		if (destroyed)
			throw new EngineError(
				'E1101',
				`${call}() was called on grass that was destroyed. Make new grass with createGrass().`,
			);
	};
	const fit = (preset: QualityPreset) => {
		live('grass.fit');
		const share = PRESET_SHARE[preset] * (ctx.quality?.governor?.lowest === true ? TIER_SHARE : 1);
		draws.forEach((entry, index) => {
			const active = Math.min(
				capacities[index] as number,
				Math.ceil((shares[index] as number) * share),
			);
			entry.batch?.setActiveCount(active);
			const filled = passes[index];
			if (filled) {
				filled.values[16] = active;
				ctx.render.setPassUniforms(filled.pass, filled.values);
			}
		});
	};
	fit(ctx.quality.preset);
	const setWindLayer = (field: WindField) => {
		live('grass.setWindLayer');
		// A compute pass's draw reads the camera before each frame, and a batch reads it here.
		if (!compute && shadowDistance > 0 && followed && readCamera(followed))
			casters.forEach(limitShadows);
		// A preset change may make the field's grid again, with a new texture, or keep no grid.
		for (const reader of readers) {
			if (!reader.texture || reader.texture === field.texture) continue;
			reader.texture = field.texture;
			reader.material.setMaps({ wind: field.texture });
			reader.material.setUniform('windBox', field.size);
		}
		for (const entry of draws) {
			entry.material.setUniform('windLayer', field.texture.layer);
			entry.material.setUniform('windOrigin', field.origin);
		}
		// The base wind, the long gusts and a sent gust travel through the steady field, which the
		// settings carry. They go up when any changes, so a page's controls reach the blades at once.
		if (held && writeReading(field.air, held)) airSettings.update(held);
		if (held) setPace(field);
	};
	// Tells the engine how fast the tips may move now, so the far shadow maps keep their turns while
	// the blades' shadows move by less than their texels. A tip bends across by the air's speed, and
	// sinks by the square of that bend. Grass that reads no wind stands still.
	const pace: [number, number] = [0, 0];
	const setPace = (field?: WindField) => {
		field?.pace(BLADE_SPRING, BLADE_DAMPING, pace);
		const [speed, change] = pace;
		const tips = sway * change * (1 + 0.8 * sway * speed);
		for (const entry of draws) entry.material.setSwaySpeed(0, tips);
	};
	setPace(options.wind);
	const setSwayDistance = (distance: number) => {
		live('grass.setSwayDistance');
		for (const entry of draws) entry.material.setUniform('swayDistance', distance);
	};
	return {
		draws,
		batches: draws.flatMap((entry) => (entry.batch ? [entry.batch] : [])),
		fit,
		setSwayDistance,
		setWindLayer,
		destroy() {
			live('grass.destroy');
			destroyed = true;
			free();
		},
	};
}

/** A shape's blade-list pass, which draws the preset's share of its hill. */
interface GradedPass {
	readonly pass: RenderPass;
	/** The pass's values, which the camera's movement changes each frame. */
	readonly values: number[];
}

/** The texels that hold one tuft in the data of the blade list's pass. */
const TUFT_TEXELS = 3;

/**
 * The tuft data that the blade list's pass reads: three texels for each tuft, the first with its
 * place rounded to whole meters and its turn, the second with the rest of the place and its size,
 * and the third with its clump's height and lean.
 * The rounding keeps a half float's precision under a millimetre, where a whole place in meters
 * would land centimeters from the tuft that the CPU path would place.
 */
function tuftTexture(
	textures: Textures,
	tufts: readonly GrassTuft[],
	again: () => readonly GrassTuft[],
): Texture {
	const data = tuftTexels(tufts);
	return textures.fromData({
		width: TUFT_COLUMNS,
		height: data.length / (TUFT_COLUMNS * 4),
		format: 'rgba16float',
		colorSpace: 'linear',
		filter: 'nearest',
		data,
		remake: () => tuftTexels(again()),
	});
}

/** The numbers of the tuft data, as `tuftTexture` describes them. */
function tuftTexels(tufts: readonly GrassTuft[]): Float32Array {
	const texels = Math.max(1, tufts.length) * TUFT_TEXELS;
	const height = Math.ceil(texels / TUFT_COLUMNS);
	const data = new Float32Array(TUFT_COLUMNS * height * 4);
	tufts.forEach((tuft, k) => {
		const x = Math.round(tuft.x);
		const y = Math.round(tuft.y);
		const z = Math.round(tuft.z);
		data.set([x, y, z, tuft.turn], k * TUFT_TEXELS * 4);
		data.set([tuft.x - x, tuft.y - y, tuft.z - z, tuft.size], (k * TUFT_TEXELS + 1) * 4);
		data.set([tuft.height, tuft.leanX, tuft.leanZ, 0], (k * TUFT_TEXELS + 2) * 4);
	});
	return data;
}

/** The texels of the field's settings: the air, the gust, the swirl, the sent gust and the long gusts. */
const READING_TEXELS = 5;

/** The field's settings as the texture holds them, one vector to a texel. */
function readingData(air: WindField['air']): Float32Array {
	const data = new Float32Array(READING_TEXELS * 4);
	writeReading(air, data);
	return data;
}

/**
 * Writes one of the field's vectors into texel `k` of `out`, and answers whether it changed. The
 * texture holds the numbers as 32-bit floats at most, so the check compares at that precision, or
 * a value that the texture rounds would look changed in every frame.
 */
function writeTexel(v: ArrayLike<number>, out: Float32Array, k: number): boolean {
	let changed = false;
	for (let c = 0; c < 4; c++) {
		const n = Math.fround((v[c] ?? 0) as number);
		if (out[k * 4 + c] !== n) {
			out[k * 4 + c] = n;
			changed = true;
		}
	}
	return changed;
}

/**
 * The steps, in seconds, that split the time at which a gust was sent. The texture's half floats
 * hold both the whole steps and the rest of the wind add-on's times exactly, for hours.
 */
const SENT_STEP = 32;
/** The swirl and the sent gust as the texture takes them, kept so that a frame allocates nothing. */
const swirlTexel = new Float64Array(4);
const sentTexel = new Float64Array(4);

/**
 * Writes the field's settings into `out`, and answers whether any of them changed. The sent gust's
 * texel holds the time it was sent in whole steps, and the swirl's last number, which the field
 * leaves free, holds the rest.
 */
function writeReading(air: WindField['air'], out: Float32Array): boolean {
	// Each write runs, so a change to an early vector does not leave a later one behind.
	const base = writeTexel(air.base, out, 0);
	const gust = writeTexel(air.gust, out, 1);
	for (let c = 0; c < 3; c++) {
		swirlTexel[c] = air.swirl[c] ?? 0;
		sentTexel[c] = air.sent[c] ?? 0;
	}
	const sentAt = air.sent[3] ?? 0;
	sentTexel[3] = Math.round(sentAt / SENT_STEP) * SENT_STEP;
	swirlTexel[3] = sentAt - (sentTexel[3] as number);
	const swirl = writeTexel(swirlTexel, out, 2);
	const sent = writeTexel(sentTexel, out, 3);
	const surge = writeTexel(air.surge, out, 4);
	return base || gust || swirl || sent || surge;
}

/** The texture that holds the field's settings, one texel for each of its vectors. */
function readingTexture(textures: Textures, data: Float32Array): Texture {
	return textures.fromData({
		width: READING_TEXELS,
		height: 1,
		format: 'rgba16float',
		data,
		remake: () => data,
	});
}

/** A still field's textures, for grass that names no wind field. */
const STILL = new WeakMap<Textures, { wind: Texture; airSettings: Texture }>();

function stillTextures(textures: Textures): { wind: Texture; airSettings: Texture } {
	const held = STILL.get(textures);
	if (held) return held;
	const black = new Float32Array(4);
	const made = {
		wind: textures.fromData({
			width: 1,
			height: 1,
			depth: 1,
			format: 'rgba16float',
			data: black,
			remake: () => black,
		}),
		airSettings: textures.fromData({
			width: 1,
			height: 1,
			format: 'rgba16float',
			data: black,
			remake: () => black,
		}),
	};
	STILL.set(textures, made);
	return made;
}
