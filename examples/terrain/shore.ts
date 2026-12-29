// What grows and lies in the Terrain demo's valley: tufts of grass between the gravel and the slopes,
// birches and low juniper along the shore, and boulders from the crag, which wear moss.
import {
	type InstanceBatch,
	math,
	type PerspectiveCamera,
	type SketchContext,
} from '@null3d/engine';
import { createGrass, swayDistanceFor } from '@null3d/grass';
import { createWind } from '@null3d/wind';
import { loadFlora } from '../lib/flora';
import { Noise } from '../lib/procedural';
import { loadGardenScans } from '../lib/scans';
import { createSway } from '../lib/sway';
import { LOW_LAYER, mossyStone, type ScatterOptions, scatter, standRocks } from '../lib/wild';
import { besideLake, ground, inland } from './valley';

const { smoothstep } = math;
const noise = new Noise(19);
/** How steep the ground is at a place, as its rise for each meter. */
const slope = (x: number, z: number) =>
	Math.hypot(ground(x + 1, z) - ground(x - 1, z), ground(x, z + 1) - ground(x, z - 1)) / 2;
/** How green a place is: past the shore's gravel, and off the steep ground. */
const green = (x: number, z: number) => {
	const above = smoothstep(ground(x, z), 1.5, 2.6);
	return above > 0 ? above * (1 - smoothstep(slope(x, z), 0.4, 0.62)) : 0;
};

/** Stands the plants and the boulders. The result steps their wind once in each frame. */
export async function dressShore(
	ctx: SketchContext,
	camera: PerspectiveCamera,
): Promise<() => void> {
	const wind = createWind(ctx, { camera, box: 160, air: { speed: 3, heading: 2 } });
	const sway = createSway(ctx, { wind, swayDistance: 60 });
	// Low, which phones draw, does without the shrubs and the flowers. They load with the first preset
	// above it, beside the trees where the page starts with one.
	const { quality } = ctx;
	let loaded: ReturnType<typeof loadFlora<'shrub' | 'flowers'>> | undefined;
	const loadBushes = () => {
		loaded ??= loadFlora(ctx, sway, ['shrub', 'flowers']);
		// A load that fails starts again with the next preset.
		loaded.catch(() => {
			loaded = undefined;
		});
		return loaded;
	};
	const [scans, flora] = await Promise.all([
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['birch', 'juniper']),
		quality.preset !== 'low' && loadBushes(),
	]);
	const valley = (
		reach: number,
		options: Pick<ScatterOptions, 'seed' | 'tries' | 'chance' | 'size'> & Partial<ScatterOptions>,
	) => scatter({ from: [-reach, -reach], to: [reach, reach], ground, ...options });
	const groves = (x: number, z: number) =>
		smoothstep(noise.fbm2(x * 0.02, z * 0.02, 3), 0.02, 0.14);

	// Boulders from the crag, thickest near the shore. Past 200 m the ground may draw a coarser shape,
	// over which they would hang.
	const stones = valley(430, {
		seed: 5,
		tries: 26_000,
		chance: (x, z) => {
			const from = inland(x, z);
			return from < -14
				? 0
				: 0.05 + 0.4 * (1 - smoothstep(from, 0, 26)) + 0.3 * smoothstep(slope(x, z), 0.5, 0.9);
		},
		size: [0.12, 2.1],
		sink: 0.24,
		room: 2.4,
		lean: 0.5,
	});
	standRocks(
		ctx,
		mossyStone(ctx, scans, { top: { scan: 'moss', color: [0.07, 0.085, 0.024], amount: 0.6 } }),
		stones,
		{ reach: 200 },
	);
	flora.stand(
		'birch',
		valley(260, {
			seed: 7,
			tries: 2600,
			chance: (x, z) =>
				0.7 *
				groves(x, z) *
				green(x, z) *
				(1 - smoothstep(ground(x, z), 26, 44)) *
				smoothstep(inland(x, z), 19, 24),
			size: [0.55, 1.05],
			sink: 0.1,
			room: 6,
		}),
	);
	flora.stand(
		'juniper',
		valley(260, {
			seed: 9,
			tries: 9000,
			chance: (x, z) => 0.22 * green(x, z) * (1 - smoothstep(ground(x, z), 50, 74)),
			size: [0.4, 0.95],
			room: 3,
		}),
		{ reach: 260 },
	);
	const beds = await Promise.all(
		// Four beds along the camera's circle, so the far ones cost nothing.
		[0, 1, 2, 3].map((k) => {
			const [x, z] = besideLake(3.9 + (k * Math.PI) / 2, 6);
			return createGrass(ctx, {
				height: ground,
				area: { x, z, size: 230 },
				count: 40_000,
				clump: 0.8,
				seed: 40 + k,
				where: (px, pz) =>
					Math.abs(inland(px, pz) - 22) < 26 &&
					// Each place belongs to its nearest bed, so no two beds overlap. The question that
					// takes the most time comes last.
					Math.floor(
						((Math.atan2(pz, px) - 3.9 + Math.PI / 4 + 4 * Math.PI) / (Math.PI / 2)) % 4,
					) === k &&
					green(px, pz) > 0.35 + 0.5 * noise.value2(px * 0.4, pz * 0.4),
				color: '#5d6b2f',
				wind: wind.field,
				camera,
				swayDistance: swayDistanceFor(ctx.quality.preset),
				drawDistance: 80,
				shadowDistance: 25,
			});
		}),
	);
	for (const bed of beds) for (const batch of bed.batches) batch.setLayers(LOW_LAYER);
	const bushes: InstanceBatch[] = [];
	const fit = async () => {
		for (const bed of beds) bed.setSwayDistance(swayDistanceFor(quality.preset));
		const low = quality.preset !== 'low' && (await loadBushes());
		if (low && bushes.length === 0) {
			bushes.push(
				...low.stand(
					'shrub',
					valley(230, {
						seed: 11,
						tries: 7000,
						chance: (x, z) => 0.3 * green(x, z) * groves(x, z),
						size: [0.6, 1.2],
						sink: 0.16,
						room: 2.4,
					}),
					{ reach: 160, layers: LOW_LAYER },
				),
				...low.stand(
					'flowers',
					valley(210, {
						seed: 13,
						tries: 30_000,
						chance: (x, z) =>
							0.5 * green(x, z) * smoothstep(noise.fbm2(x * 0.08, z * 0.08 + 9, 3), 0.02, 0.12),
						size: [0.7, 1.2],
						room: 0.8,
					}),
					{ shadows: false, reach: 45, layers: LOW_LAYER },
				),
			);
		}
		const lush = quality.preset !== 'low';
		for (const batch of bushes) batch.setActiveCount(lush ? batch.count : 0);
	};
	await fit();
	quality.onChange(() => {
		fit().catch((error: unknown) => console.warn('The bushes did not load:', error));
	});
	return () => {
		wind.update();
		sway.update();
		for (const bed of beds) bed.setWindLayer(wind.field);
	};
}
