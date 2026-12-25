// The trees' crowns as the bake of the bounce light meets them. A leaf card is a thin sheet, which a
// bake's ray would take for a wall, so each crown stands here as a cloud of small balls in its place:
// rays pass between them as light passes between the leaves. A ray that meets one brings the color of
// the leaves, lit from above and through, where it would else bring the blue of an open sky. The balls
// stand in the scene for the bake alone, so no visitor's page makes them.
import { math, type SketchContext, vec3 } from '@null3d/engine';
import { random } from '../../lib/procedural';
import { type LeafColor, MAPLE_TINTS } from './cover';
import { standing } from './plants';
import type { Spot, TreeKind } from './valley';

type Triple = readonly [number, number, number];

/**
 * Each tree's crown at scale 1: its middle over the foot and its half sizes, in meters, and the share
 * of the sky that shows through it from below.
 */
const CROWNS: Record<TreeKind, { middle: Triple; half: Triple; open: number }> = {
	maple: { middle: [0.05, 3.43, -0.32], half: [3.7, 1.7, 3.3], open: 0.1 },
	'pine-tall': { middle: [-0.75, 4.85, 0.29], half: [3.5, 2.1, 2.8], open: 0.45 },
	'pine-narrow': { middle: [0.02, 4.91, -0.38], half: [3.1, 2.3, 1.9], open: 0.45 },
	'pine-low': { middle: [0.57, 2.33, 0.62], half: [1.5, 1.3, 1.5], open: 0.45 },
};
/** The balls' radius at scale 1, in meters, near the size of a spray of leaves. */
const BALL = 0.38;
/** The pines' needles as light finds them, in linear shares. */
const NEEDLES = [0.07, 0.095, 0.035] as const;
/**
 * What the leaves send back: the share of their color on the side that the light meets, and on their
 * underside, which light passes through. The underside sees little of the sky itself, so its share
 * makes up for that.
 */
const LEAF_LIGHT = { above: 1, below: 4 } as const;
/**
 * How far the light of a crown turns from its leaves' own color toward a warm pale one, and that
 * color as factors on the leaves' brightness: light meets leaves, twigs and gaps on its way.
 */
const MIXED = { share: 0.6, warm: [1.6, 1.05, 0.55] } as const;

/** One ball of a crown: its middle, its radius and its leaves' linear color. */
export interface CrownBall {
	readonly at: Triple;
	readonly radius: number;
	readonly color: Triple;
}

/** The color of the light that a crown of leaves of that `color` sends on. */
function crownLight([r, g, b]: Triple): Triple {
	const brightness = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	const { share, warm } = MIXED;
	return [
		math.lerp(r, warm[0] * brightness, share),
		math.lerp(g, warm[1] * brightness, share),
		math.lerp(b, warm[2] * brightness, share),
	];
}

/**
 * The balls of every crown that bears leaves. They lie at random in the crown's rounded body, as many
 * as leave its open share of the sky free: each ball that falls on a disc hides its own share of what
 * the balls before it left.
 */
export function crownBalls(trees: readonly Spot<TreeKind>[]): CrownBall[] {
	const next = random(417);
	const out: CrownBall[] = [];
	for (const tree of trees) {
		if (tree.color === 'bare') continue;
		const { middle, half, open } = CROWNS[tree.kind];
		const color = crownLight(tree.color ? MAPLE_TINTS[tree.color as LeafColor] : NEEDLES);
		const turn = standing(tree);
		const wide = tree.width ?? 1;
		const count = Math.round((-Math.log(open) * half[0] * half[2]) / BALL ** 2);
		for (let k = 0; k < count; k++) {
			// An even direction and the cube root of an even number fill a ball evenly.
			const up = 2 * next() - 1;
			const about = 2 * Math.PI * next();
			const reach = Math.cbrt(next());
			const flat = Math.sqrt(1 - up * up) * reach;
			const from = vec3.transformQuat(
				vec3.create(),
				[
					(middle[0] + half[0] * flat * Math.cos(about)) * wide,
					middle[1] + half[1] * up * reach,
					middle[2] + half[2] * flat * Math.sin(about),
				],
				turn,
			);
			out.push({
				at: [
					tree.x + from[0] * tree.size,
					tree.y + from[1] * tree.size,
					tree.z + from[2] * tree.size,
				],
				radius: BALL * tree.size,
				color,
			});
		}
	}
	return out;
}

/** The crowns in the scene of a bake, and the color that each ball sends back by how far it faces up. */
export interface BakedCrowns {
	readonly body: object;
	colorOf(ball: number, up: number): Triple;
}

/** Stands the crowns of `trees` in the scene, for a bake to meet. */
export function standCrowns(
	{ scene, geometry, materials }: SketchContext,
	trees: readonly Spot<TreeKind>[],
): BakedCrowns {
	const balls = crownBalls(trees);
	const body = scene.createInstances(
		geometry.sphere({ radius: 1, widthSegments: 10, heightSegments: 6 }),
		balls.length,
		{ material: materials.unlit() },
	);
	balls.forEach(({ at, radius }, row) => {
		body.positions.set(at, row * 3);
		body.scales.set([radius, radius, radius], row * 3);
		body.rotations.set([0, 0, 0, 1], row * 4);
	});
	body.markDirty();
	return {
		body,
		colorOf(ball, up) {
			const share = up < 0 ? LEAF_LIGHT.below : LEAF_LIGHT.above;
			const [r, g, b] = (balls[ball] as CrownBall).color;
			return [r * share, g * share, b * share];
		},
	};
}
