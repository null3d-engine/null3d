// The wind scene's land and stand: a meadow in a ring of wooded hills, and a grove of oaks, birches
// and beeches with shrubs, ferns and flowers at its feet. Each kind bends as its build lets it: an
// oak's trunk is stiff while its crown moves, a birch is whippy, and a fern gives along its whole
// length. A ring of the same trees on the hills gives the view its depth. It stands past the sway
// distance and casts no shadows, so it costs little.
import { math, type PerspectiveCamera, type SketchContext, type Vec3Like } from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import { createTerrain } from '@null3d/terrain';
import type { Wind } from '@null3d/wind';
import { addressFlight } from '../lib/cinematic';
import { loadFlora } from '../lib/flora';
import { Noise } from '../lib/procedural';
import { loadGardenScans } from '../lib/scans';
import type { Sway } from '../lib/sway';
import { GROUND_LAYERS, groundMaps, mossyStone, scatter, standRocks } from '../lib/wild';

const { smoothstep } = math;
const noise = new Noise(9);

/** The land's height: a nearly level meadow, and hills that rise in a ring past the grove. */
export function land(x: number, z: number) {
	const away = Math.hypot(x, z);
	const roll = 0.5 * Math.sin(x * 0.07) * Math.cos(z * 0.05) + 0.35 * Math.sin((x - z) * 0.033);
	const ridge = 34 + 74 * noise.fbm2(x * 0.0042 + 9, z * 0.0042, 4);
	return roll + smoothstep(away, 100, 520) * Math.max(ridge, 6);
}

/** The square that the meadow's grass fills, in meters. */
const GRASS_AREA = { x: 0, z: -4, size: 96 } as const;

/**
 * What the page address sets: the camera's flight with `?route=`, the hour of the day that lights
 * the scene with `?hour=`, the brightness as a share of the hour's own with `?exposure=`, and grass
 * thick enough to hide the ground with `?grass=thick`.
 */
export function addressOptions(params: URLSearchParams) {
	const thick = params.get('grass') === 'thick';
	return {
		flight: addressFlight(params),
		hour: Number(params.get('hour')) || 16.6,
		exposure: Number(params.get('exposure')) || 2.9,
		tufts: {
			area: GRASS_AREA,
			// The default meadow uses fewer blades per tuft, with two segments on the tall ones,
			// to keep the ground covered at a lower triangle count.
			...(thick
				? { count: Number(params.get('n')) || 700_000, blades: Number(params.get('b')) || 28 }
				: { count: 80_000, blades: 9, segments: 2 }),
		},
	};
}

/** The grove's trees: x, z and size. The first of each kind stands nearest to the camera. */
const GROVE = {
	oak: [
		[-15, -7, 1.55],
		[17, -17, 1.76],
		[-5, -31, 1.62],
		[31, -5, 1.42],
		[-34, -22, 1.82],
		[7, -48, 1.76],
		[37, -33, 1.89],
	],
	birch: [
		[10.5, -1, 1.42],
		[12.8, -3.4, 1.15],
		[8.6, -4.4, 1.28],
		[-11, -15, 1.49],
		[-8, -13.6, 1.22],
		[23, -26, 1.49],
		[-24, -39, 1.62],
	],
	beech: [
		[-21, -58, 2.03],
		[19, -62, 2.16],
		[45, -52, 2.03],
		[-46, -46, 2.16],
		[0, -72, 2.16],
	],
} as const;
const TREES = Object.values(GROVE).flat();
/** How far a place lies from the nearest trunk, in meters. */
const offTrunks = (x: number, z: number) =>
	TREES.reduce((least, [tx, tz]) => Math.min(least, Math.hypot(tx - x, tz - z)), 1e3);
/** How much of the grove's shade lies on a place, from 0 to 1. */
const shade = (x: number, z: number) => 1 - smoothstep(offTrunks(x, z), 2.5, 7.5);

/** The moss under the grass, the leaf litter under the trees, and bare stone on the steep hills. */
function layers(x: number, z: number, out: number[]): void {
	const patch = noise.fbm2(x * 0.13, z * 0.13, 4);
	const litter = 0.75 * smoothstep(shade(x, z) + 0.8 * patch, 0.5, 0.95);
	out[0] = 1 - litter;
	out[1] = litter;
	out[2] = 0;
	out[3] = 0;
}

/** Plants the grove, its undergrowth, the meadow and the wooded hills. */
export async function plantStand(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	wind: Wind,
	sway: Sway,
	swayDistance: number,
	tufts: ReturnType<typeof addressOptions>['tufts'],
): Promise<{ ready: Promise<void>; update(eye: Vec3Like): void }> {
	const [scans, flora] = await Promise.all([
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['oak', 'birch', 'beech', 'fern', 'flowers', 'shrub'], {
			closeBark: true,
		}),
	]);
	const terrain = createTerrain(ctx, {
		size: 1800,
		height: land,
		resolution: 768,
		splat: layers,
		splatResolution: 768,
		maps: groundMaps(scans),
		layers: [...GROUND_LAYERS],
		variation: { scale: 30, brightness: 0.25 },
		maxLevel: 7,
		camera,
	});
	const lie = { ground: land } as const;
	const hills = scatter({
		...lie,
		seed: 5,
		tries: 1000,
		from: [-420, -480],
		to: [420, 120],
		chance: (x, z) => 0.8 * smoothstep(Math.hypot(x, z + 20), 84, 110),
		size: [1.2, 2],
		sink: 0.3,
		room: 22,
	});
	(['oak', 'birch', 'beech'] as const).forEach((name, k) => {
		const stands = GROVE[name].map(([x, z, size], row) => ({
			x,
			y: land(x, z) - 0.12,
			z,
			yaw: row * 2.4 + k,
			size,
		}));
		flora.stand(name, stands);
		flora.stand(
			name,
			hills.filter(({ shape }) => shape % 3 === k),
			{ shadows: false },
		);
	});
	const grove = { ...lie, from: [-52, -72], to: [52, 26] } as const;
	flora.stand(
		'fern',
		scatter({
			...grove,
			seed: 8,
			tries: 3200,
			chance: (x, z) => 0.8 * shade(x, z) * smoothstep(offTrunks(x, z), 0.7, 1.4),
			size: [0.5, 1.05],
			room: 1.0,
		}),
		{ reach: 55 },
	);
	flora.stand(
		'shrub',
		scatter({
			...grove,
			seed: 10,
			tries: 900,
			chance: (x, z) =>
				0.45 * smoothstep(shade(x, z), 0, 0.5) * smoothstep(offTrunks(x, z), 1.5, 3),
			size: [0.7, 1.6],
			sink: 0.16,
			room: 2.4,
		}),
	);
	const beds = (x: number, z: number) => noise.fbm2(x * 0.09, z * 0.09 + 31, 3);
	flora.stand(
		'flowers',
		scatter({
			...grove,
			seed: 12,
			tries: 3500,
			chance: (x, z) => smoothstep(beds(x, z), 0.04, 0.14) * (1 - shade(x, z)),
			size: [0.9, 1.4],
			room: 0.7,
		}),
		{ shadows: false, reach: 40 },
	);
	const stones = scatter({
		...grove,
		seed: 3,
		tries: 160,
		chance: (x, z) => 0.3 * smoothstep(offTrunks(x, z), 1.2, 2),
		size: [0.25, 1],
		sink: 0.3,
		room: 3,
	});
	standRocks(ctx, mossyStone(ctx, scans), stones);
	// The meadow's grass bends in the same air. The grass add-on keeps its tufts on the GPU. They
	// grow in clumps, and keep clear of the trunks and the stones.
	const grass = await createGrass(ctx, {
		height: land,
		...tufts,
		seed: 11,
		clump: 0.75,
		where: (x, z) =>
			offTrunks(x, z) > 1.1 &&
			stones.every((stone) => Math.hypot(stone.x - x, stone.z - z) > stone.size * 0.8),
		wind: wind.field,
		camera,
		swayDistance,
	});
	return {
		ready: terrain.ready,
		update(eye) {
			terrain.update(eye);
			grass.setWindLayer(wind.field);
		},
	};
}
