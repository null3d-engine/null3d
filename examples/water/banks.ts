// What grows and lies along the Water demo's river and lake: the scanned ground's layers, mossy
// boulders, a strand of cobbles, reeds in the shallows, and groves of oak, birch and beech with ferns
// at their feet.
import { math, type PerspectiveCamera, type SketchContext, type Vec3Like } from '@null3d/engine';
import { createGrass, swayDistanceFor } from '@null3d/grass';
import { createTerrain, type Terrain } from '@null3d/terrain';
import { createWind } from '@null3d/wind';
import { loadFlora } from '../lib/flora';
import { Noise } from '../lib/procedural';
import { loadGardenScans } from '../lib/scans';
import { createSway } from '../lib/sway';
import {
	GROUND_LAYERS,
	groundMaps,
	LOW_LAYER,
	mossyStone,
	scatter,
	standReeds,
	standRocks,
} from '../lib/wild';
import { fromWater, ground, ROCKS_FROM, SHOTS, STONES } from './valley';

const { smoothstep } = math;
const noise = new Noise(14);
/** How thick the woods stand at a place, from 0 to 1: groves with glades between them. */
const woods = (x: number, z: number) =>
	smoothstep(noise.fbm2(x * 0.021 + 3, z * 0.021, 3), -0.1, 0.06) *
	smoothstep(fromWater(x, z), 2, 4.5);
/** The room that the camera's tour keeps from the trunks and the reeds, in meters. */
const clear = (x: number, z: number, room: number) =>
	SHOTS.every(({ position }, k) => {
		const to = (SHOTS[(k + 1) % SHOTS.length] as (typeof SHOTS)[number]).position;
		const [dx, dz] = [to[0] - position[0], to[2] - position[2]];
		const t = math.clamp(
			((x - position[0]) * dx + (z - position[2]) * dz) / (dx * dx + dz * dz),
			0,
			1,
		);
		return Math.hypot(x - position[0] - dx * t, z - position[2] - dz * t) > room;
	});

/** How much moss, leaf litter, rock and gravel shows at a place. */
function layers(x: number, z: number, out: number[]): void {
	const from = fromWater(x, z);
	const patch = noise.fbm2(x * 0.11, z * 0.11, 4);
	const strand = 1 - smoothstep(from + 0.5 * patch, 0.06, 0.34);
	const slope =
		Math.hypot(ground(x + 1, z) - ground(x - 1, z), ground(x, z + 1) - ground(x, z - 1)) / 2;
	const bare = smoothstep(slope + 0.5 * patch, 0.55, 0.8) * (1 - strand);
	const litter =
		0.7 *
		smoothstep(woods(x, z), 0.7, 1) *
		smoothstep(patch, 0.02, 0.16) *
		(1 - bare) *
		(1 - strand);
	out[0] = Math.max(1 - strand - bare - litter, 0);
	out[1] = litter;
	out[2] = bare;
	out[3] = strand;
}

/** The banks of a demo's frame: the terrain that the camera's place feeds, and the wind's step. */
export interface Banks {
	readonly terrain: Terrain;
	update(eye: Vec3Like): void;
}

/** Builds the ground, and stands the rocks and the plants on it. */
export async function createBanks(ctx: SketchContext, camera: PerspectiveCamera): Promise<Banks> {
	const { quality } = ctx;
	const wind = createWind(ctx, { camera, box: 160, air: { speed: 2.4, heading: 0.4 } });
	const swayDistance = 70;
	const sway = createSway(ctx, { wind, swayDistance });
	const [scans, flora] = await Promise.all([
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['oak', 'birch', 'beech', 'fern', 'shrub', 'flowers']),
	]);
	const terrain = createTerrain(ctx, {
		size: 520,
		height: ground,
		// A height for each meter or so, which follows the river's narrow banks.
		resolution: 512,
		splat: layers,
		splatResolution: 512,
		maps: groundMaps(scans),
		layers: [...GROUND_LAYERS],
		variation: { scale: 26, brightness: 0.22 },
		wetness: { height: 0, band: 0.13, roughness: 0.35 },
		steepFaces: true,
		maxLevel: 6,
		camera,
	});

	// The boulders that break the water, then smaller stones about them and along both edges.
	const stone = mossyStone(ctx, scans, {
		foot: { color: [0.03, 0.028, 0.02], climb: 0.3, base: -0.1 },
	});
	standRocks(
		ctx,
		stone,
		STONES.map(({ x, z, r }, k) => ({
			x,
			y: -r * 0.3,
			z,
			yaw: k * 2.4,
			size: r * 1.15,
			lean: ((k % 5) - 2) * 0.12,
			shape: k,
		})),
	);
	const along = { from: [ROCKS_FROM, -30], to: [110, 30], ground } as const;
	const edge = (x: number, z: number) =>
		1 - smoothstep(Math.abs(fromWater(x, z) - 0.08), 0.1, 0.34);
	standRocks(
		ctx,
		stone,
		scatter({
			...along,
			seed: 3,
			tries: 26000,
			chance: (x, z) => 0.4 * edge(x, z),
			size: [0.05, 0.3],
			sink: 0.25,
			room: 0.35,
			lean: 0.4,
		}),
		{ reach: 90 },
	);
	standReeds(
		ctx,
		sway,
		scatter({
			...along,
			seed: 11,
			tries: 24000,
			chance: (x, z) =>
				smoothstep(noise.fbm2(x * 0.06, z * 0.06 + 7, 3), 0.02, 0.1) *
				(1 - smoothstep(Math.abs(fromWater(x, z) + 0.06), 0.08, 0.26)) *
				(clear(x, z, 3.2) ? 1 : 0),
			size: [1.1, 1.9],
			sink: 0.1,
			room: 0.4,
		}),
	);

	const land = { from: [-150, -88], to: [150, 88], ground } as const;
	const trees = scatter({
		...land,
		seed: 21,
		tries: 5200,
		chance: (x, z) => (clear(x, z, 6) ? 0.55 * woods(x, z) : 0),
		size: [0.75, 1.25],
		sink: 0.1,
		room: 6.2,
	});
	flora.stand(
		'oak',
		trees.filter(({ shape }) => shape % 5 < 2),
	);
	flora.stand(
		'birch',
		trees.filter(({ shape }) => shape % 5 === 2 || shape % 5 === 3),
	);
	flora.stand(
		'beech',
		trees.filter(({ shape }) => shape % 5 === 4),
	);
	const under = { ...land, from: [-120, -50], to: [120, 50] } as const;
	flora.stand(
		'fern',
		scatter({
			...under,
			seed: 5,
			tries: 9000,
			chance: (x, z) =>
				0.8 * woods(x, z) +
				0.1 * smoothstep(1.4 - fromWater(x, z), 0, 1) * smoothstep(fromWater(x, z), 0.4, 0.7),
			size: [0.6, 1.15],
			room: 0.9,
		}),
		{ reach: 70, layers: LOW_LAYER },
	);
	flora.stand(
		'shrub',
		scatter({
			...under,
			seed: 6,
			tries: 2600,
			chance: (x, z) =>
				clear(x, z, 3) ? 0.3 * smoothstep(fromWater(x, z), 0.8, 1.6) * (1 - 0.6 * woods(x, z)) : 0,
			size: [0.7, 1.4],
			sink: 0.16,
			room: 2.4,
		}),
	);
	flora.stand(
		'flowers',
		scatter({
			...under,
			seed: 8,
			tries: 7000,
			chance: (x, z) =>
				smoothstep(noise.fbm2(x * 0.09, z * 0.09 + 31, 3), 0.05, 0.16) *
				smoothstep(fromWater(x, z), 0.5, 1) *
				(1 - woods(x, z)),
			size: [0.8, 1.3],
			room: 0.5,
		}),
		{ shadows: false, reach: 45, layers: LOW_LAYER },
	);
	const grass = await createGrass(ctx, {
		height: ground,
		area: { x: 6, z: 4, size: 128 },
		count: 130_000,
		seed: 17,
		where: (x, z) => fromWater(x, z) > 0.3 + 0.3 * noise.value2(x * 0.6, z * 0.6),
		wind: wind.field,
		camera,
		swayDistance: swayDistanceFor(quality.preset),
		drawDistance: 75,
		shadowDistance: 25,
	});
	for (const batch of grass.batches) batch.setLayers(LOW_LAYER);
	return {
		terrain,
		update(eye) {
			terrain.update(eye);
			wind.update();
			sway.update();
			grass.setWindLayer(wind.field);
		},
	};
}
