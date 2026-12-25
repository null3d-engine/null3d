// The leaves that the maples drop: they fall in their own tree's color, slide until the ground holds
// them, and gather against the stones and the trunks. Those that land on the creek ride its current
// and go over the falls. Under them lies the painted litter of older leaves.
import type { SketchContext } from '@null3d/engine';
import { createLeaves, type LeafCrown, type LeafStone, type Leaves } from '@null3d/particles';
import type { Water } from '@null3d/water';
import type { WindField } from '@null3d/wind';
import { type LeafColor, MAPLE_TINTS } from './cover';
import { gardenPlaces } from './garden';
import { groundHeight, LEAF_LAYER, onTop } from './land';
import { rockPlaces } from './stones';
import { SIZES, type Spot, TRUNK, type TreeKind, type Valley } from './valley';

/**
 * The leaves in all and those that move at once, how many fall each second, their length in meters,
 * how high they lie over the soil on the moss, in meters, and the side of the square that holds the
 * whole garden.
 */
const FALLEN = {
	count: 2500,
	moving: 384,
	rate: 5,
	size: [0.06, 0.11],
	rise: 0.02,
	side: 56,
} as const;
/**
 * The colors that each maple sheds, in linear shares: its crown's own, and leaves that turned
 * earlier or later, so no two that lie side by side need match.
 */
const SHED: Record<LeafColor, readonly (readonly [number, number, number])[]> = {
	red: [MAPLE_TINTS.red, [0.34, 0.012, 0.014], [0.7, 0.09, 0.02], [0.46, 0.03, 0.02]],
	orange: [MAPLE_TINTS.orange, [0.62, 0.07, 0.018], [0.85, 0.3, 0.03], [0.4, 0.09, 0.02]],
	yellow: [MAPLE_TINTS.yellow, [0.82, 0.27, 0.025], [0.7, 0.45, 0.06], [0.5, 0.2, 0.03]],
};
/** The middle of a maple's crown, as a share of its height. */
const CROWN_MIDDLE = 0.62;
/** How far a stone reaches at the ground, as a share of its size, and how high its top stands. */
const STONE = { reach: 0.85, top: 0.8 } as const;
/** How high a trunk, a lantern or a post stops a leaf, in meters over its foot. */
const POST = 2;

/** The crowns that the leaves fall from: each maple that still has some, in its own color. */
export function leafCrowns(trees: readonly Spot<TreeKind>[]): LeafCrown[] {
	return trees.flatMap(({ kind, x, y, z, size, color }) =>
		kind !== 'maple' || !color || color === 'bare'
			? []
			: [
					{
						at: [x, y + SIZES.maple.height * size * CROWN_MIDDLE, z] as const,
						radius: SIZES.maple.reach * size,
						colors: SHED[color],
					},
				],
	);
}

/** What the leaves gather against: the creek's and the garden's stones, the lanterns and the trunks. */
export function leafStones(trees: readonly Spot<TreeKind>[]): LeafStone[] {
	const { lanterns, rocks, ring } = gardenPlaces();
	return [
		...rockPlaces().map(({ x, z, size }) => ({
			at: [x, groundHeight(x, z) + size * STONE.top, z] as const,
			radius: size * STONE.reach,
		})),
		...[...lanterns, ...rocks, ...ring].map(({ x, y, z, reach }) => ({
			at: [x, y + POST, z] as const,
			radius: reach * STONE.reach,
		})),
		...trees.map(({ x, y, z, size }) => ({
			at: [x, y + POST, z] as const,
			radius: Math.max(0.05, TRUNK * size),
		})),
	];
}

/** The ground that holds leaves: none past the cliff's edge, so a leaf that blows over it is gone. */
export const leafGround = (x: number, z: number): number =>
	onTop(x, z) ? groundHeight(x, z) : Number.NaN;

/** Lets the maples drop their leaves over the garden and the creek. */
export function createSettledLeaves(
	ctx: SketchContext,
	{ trees }: Valley,
	water: Water,
	wind: WindField,
): Promise<Leaves> {
	return createLeaves(ctx, {
		from: leafCrowns(trees),
		ground: { size: FALLEN.side, height: leafGround },
		water,
		wind,
		stones: leafStones(trees),
		count: FALLEN.count,
		moving: FALLEN.moving,
		rate: FALLEN.rate,
		size: FALLEN.size,
		rise: FALLEN.rise,
		layers: LEAF_LAYER,
		seed: 71,
	});
}
