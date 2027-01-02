// The light shafts demo's scenery: an old beech wood on gently rolling ground, with a path down the
// middle. The beeches stand tall on bare trunks with their crowns high up, so a low sun shines between
// them. Roots spread at their feet over scanned leaf litter and moss, ferns grow in drifts, and
// boulders and fallen trunks wear moss on their upper sides.
import { math, type PerspectiveCamera, type SketchContext, type Vec3Like } from '@null3d/engine';
import { createTerrain } from '@null3d/terrain';
import { createWind } from '@null3d/wind';
import { loadFlora } from '../lib/flora';
import { Noise } from '../lib/procedural';
import { loadGardenScans } from '../lib/scans';
import { createSway } from '../lib/sway';
import { GROUND_LAYERS, groundMaps, mossyStone, scatter, standRocks, standWood } from '../lib/wild';

const noise = new Noise(7);
const { smoothstep } = math;

/** The x of the path's middle at z. */
export const pathX = (z: number) => Math.sin(z * 0.12) * 1.1;
/** How far a place lies from the path's middle, in meters. */
const offPath = (x: number, z: number) => Math.abs(x - pathX(z));

/** The ground's height at a point: gentle rolls that flatten toward the path, which lies a little worn in. */
export const height = (x: number, z: number) =>
	2.6 * noise.fbm2(x * 0.045, z * 0.045, 4) * smoothstep(offPath(x, z), 1.2, 9) +
	16 * smoothstep(Math.hypot(x, z + 30), 90, 300) -
	0.09 * (1 - smoothstep(offPath(x, z), 0.5, 1.3));

/** How much of the wood stands at a place: it ends ahead at a meadow, with a far row of trees behind. */
const wooded = (x: number, z: number) => {
	const edge = -30 + 5 * noise.fbm2(x * 0.06, 3, 2);
	return Math.max(smoothstep(z, edge - 2, edge + 3), 1 - smoothstep(z, -152, -140));
};

/** The moss, the leaf litter, the bare stone and the path's gravel at a place. */
function layers(x: number, z: number, out: number[]): void {
	const patch = noise.fbm2(x * 0.17, z * 0.17, 4);
	const path = (1 - smoothstep(offPath(x, z) + 0.7 * patch, 0.35, 1.05)) * 0.8;
	const moss = smoothstep(patch, 0.02, 0.2) * (1 - path);
	out[0] = moss;
	out[1] = Math.max(1 - moss - path, 0);
	out[2] = 0;
	out[3] = path;
}

/** The wood in a demo's frame: the ground that the camera's place feeds, and the wind's step. */
export interface Wood {
	readonly ready: Promise<void>;
	update(eye: Vec3Like): void;
}

/** Builds the wood. */
export async function createWood(ctx: SketchContext, camera: PerspectiveCamera): Promise<Wood> {
	const wind = createWind(ctx, { camera, box: 96, air: { speed: 1.4, heading: 0.7 } });
	const sway = createSway(ctx, { wind, swayDistance: 45 });
	const [scans, flora] = await Promise.all([
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['beech', 'fern', 'shrub'], { closeBark: true }),
	]);
	const terrain = createTerrain(ctx, {
		size: 640,
		height,
		resolution: 768,
		splat: layers,
		splatResolution: 512,
		maps: groundMaps(scans),
		layers: [...GROUND_LAYERS],
		variation: { scale: 14, brightness: 0.25 },
		maxLevel: 6,
		camera,
	});

	const land = { from: [-60, -170], to: [60, 26], ground: height } as const;
	const trees = scatter({
		...land,
		seed: 13,
		tries: 5200,
		// The meadow lets the low sun shine in under the crowns, between the trunks.
		chance: (x, z) => 0.62 * smoothstep(offPath(x, z), 2.3, 3) * wooded(x, z),
		size: [1.55, 2.25],
		sink: 0.12,
		room: 6.4,
	});
	flora.stand('beech', trees);
	const stone = mossyStone(ctx, scans);
	const old = mossyStone(ctx, scans, {
		color: [0.085, 0.066, 0.05],
		relief: 1.2,
		hue: 0.2,
		tile: 1.1,
		top: { scan: 'moss', color: [0.06, 0.09, 0.018], amount: 0.8 },
	});
	const near = ({ x, z }: { x: number; z: number }) => offPath(x, z) < 26 && z > -40;
	standWood(
		ctx,
		'roots',
		old,
		trees.filter(near).map((stand) => ({ ...stand, y: stand.y + 0.1 })),
	);
	standWood(
		ctx,
		'logs',
		old,
		scatter({
			...land,
			seed: 31,
			tries: 260,
			chance: (x, z) => 0.16 * smoothstep(offPath(x, z), 3.4, 4.4),
			size: [4, 9],
			sink: -0.032,
			room: 9,
			lean: 0.05,
		}),
	);
	standRocks(
		ctx,
		stone,
		scatter({
			...land,
			seed: 5,
			tries: 900,
			chance: (x, z) => 0.25 * smoothstep(offPath(x, z), 1.5, 2.2),
			size: [0.18, 0.95],
			sink: 0.3,
			room: 2.2,
			lean: 0.4,
		}),
		{ reach: 80 },
	);
	const drifts = (x: number, z: number) =>
		smoothstep(noise.fbm2(x * 0.08 + 20, z * 0.08, 3), -0.1, 0.1);
	flora.stand(
		'fern',
		scatter({
			...land,
			seed: 8,
			tries: 9000,
			chance: (x, z) => 0.85 * drifts(x, z) * smoothstep(offPath(x, z), 1.1, 1.8),
			size: [0.35, 0.72],
			room: 0.6,
		}),
		{ reach: 60 },
	);
	flora.stand(
		'shrub',
		scatter({
			...land,
			seed: 10,
			tries: 900,
			chance: (x, z) => 0.4 * smoothstep(offPath(x, z), 5, 9),
			size: [0.8, 1.7],
			sink: 0.16,
			room: 3,
		}),
		{ reach: 90 },
	);
	return {
		ready: terrain.ready,
		update(eye) {
			terrain.update(eye);
			// The field's box follows the camera, and a gust and a push fade, so it steps every frame.
			wind.update();
			sway.update();
		},
	};
}
