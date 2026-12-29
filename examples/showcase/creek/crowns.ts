// The trees' crowns as the bake of the bounce light meets them. A leaf card is a thin sheet, which a
// bake's ray would take for a wall, so each crown stands here as a cloud of small balls in its place:
// rays pass between them as light passes between the leaves. A ray that meets one brings the color of
// the leaves, lit from above and through, where it would else bring the blue of an open sky. The balls
// stand in the scene for the bake alone, so no visitor's page makes them.
import { math, type SketchContext, vec3 } from '@null3d/engine';
import { random } from '../../lib/procedural';
import { type LeafColor, MAPLE_TINTS } from './cover';
import { standing } from './plants';
import { type PlantKind, SIZES, type Spot, type TreeKind, type Valley } from './valley';

type Triple = readonly [number, number, number];

/**
 * A crown at scale 1: its middle over the foot and its half sizes, in meters, and the share of the
 * sky that shows through it from below.
 */
interface Crown {
	readonly middle: Triple;
	readonly half: Triple;
	readonly open: number;
	/** Its balls' radius, in meters, near the size of a spray of its leaves. */
	readonly ball: number;
	/** The linear color of its leaves, where the plant names none of its own. */
	readonly color: Triple;
}

/** The balls' radius in a tree's crown at scale 1, in meters. */
const BALL = 0.38;
/** The pines' needles as light finds them, in linear shares. */
const NEEDLES = [0.07, 0.095, 0.035] as const;
/** The trees' crowns. */
const CROWNS: Record<TreeKind, Crown> = {
	maple: {
		middle: [0.05, 3.43, -0.32],
		half: [3.7, 1.7, 3.3],
		open: 0.1,
		ball: BALL,
		color: MAPLE_TINTS.red,
	},
	'pine-tall': {
		middle: [-0.75, 4.85, 0.29],
		half: [3.5, 2.1, 2.8],
		open: 0.45,
		ball: BALL,
		color: NEEDLES,
	},
	'pine-narrow': {
		middle: [0.02, 4.91, -0.38],
		half: [3.1, 2.3, 1.9],
		open: 0.45,
		ball: BALL,
		color: NEEDLES,
	},
	'pine-low': {
		middle: [0.57, 2.33, 0.62],
		half: [1.5, 1.3, 1.5],
		open: 0.45,
		ball: BALL,
		color: NEEDLES,
	},
};

/** The low plants that shade the ground under them, whose leaves reach from the ground to their top. */
type ShrubKind = 'rim-conifer' | 'clipped-shrub' | 'azalea' | 'autumn-clump' | 'low-shrub';
const shrub = (kind: ShrubKind, color: Triple): Crown => {
	const { height, reach, depth } = SIZES[kind];
	return {
		middle: [0, height / 2, 0],
		half: [reach, height / 2, depth],
		open: 0.25,
		ball: 0.2,
		color,
	};
};
const SHRUBS: Record<ShrubKind, Crown> = {
	'rim-conifer': shrub('rim-conifer', NEEDLES),
	'clipped-shrub': shrub('clipped-shrub', [0.13, 0.145, 0.03]),
	azalea: shrub('azalea', [0.21, 0.09, 0.026]),
	'autumn-clump': shrub('autumn-clump', [0.33, 0.14, 0.025]),
	'low-shrub': shrub('low-shrub', [0.25, 0.13, 0.03]),
};
/**
 * What the leaves send back: the share of their color on the side that the light meets, and on their
 * underside, which light passes through. The underside sees little of the sky itself, so its share
 * makes up for that. The light of a lantern or of a later bounce reaches it from below, so there it
 * keeps its own color.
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
export function crownBalls({ trees, plants }: Pick<Valley, 'trees' | 'plants'>): CrownBall[] {
	const next = random(417);
	const out: CrownBall[] = [];
	const leafy = (plant: Spot<TreeKind | PlantKind>): Crown | undefined =>
		plant.color === 'bare'
			? undefined
			: (CROWNS[plant.kind as TreeKind] ?? SHRUBS[plant.kind as ShrubKind]);
	for (const plant of [...trees, ...plants]) {
		const crown = leafy(plant);
		if (!crown) continue;
		const { middle, half, open, ball } = crown;
		const color = crownLight(plant.color ? MAPLE_TINTS[plant.color as LeafColor] : crown.color);
		const turn = standing(plant);
		const wide = plant.width ?? 1;
		const count = Math.round((-Math.log(open) * half[0] * half[2]) / ball ** 2);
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
					plant.x + from[0] * plant.size,
					plant.y + from[1] * plant.size,
					plant.z + from[2] * plant.size,
				],
				radius: ball * plant.size,
				color,
			});
		}
	}
	return out;
}

/** The crowns in the scene of a bake, and the color that each ball sends back by how far it faces up. */
export interface BakedCrowns {
	readonly body: object;
	colorOf(ball: number, up: number, fromSky: boolean): Triple;
}

/** Stands the crowns of a valley's trees and shrubs in the scene, for a bake to meet. */
export function standCrowns(
	{ scene, geometry, materials }: SketchContext,
	valley: Pick<Valley, 'trees' | 'plants'>,
): BakedCrowns {
	const balls = crownBalls(valley);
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
		colorOf(ball, up, fromSky) {
			const share = up < 0 && fromSky ? LEAF_LIGHT.below : LEAF_LIGHT.above;
			const [r, g, b] = (balls[ball] as CrownBall).color;
			return [r * share, g * share, b * share];
		},
	};
}
