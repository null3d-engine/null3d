// The Terrain demo's valley: a mountain lake in a basin, a beach that climbs out of it, a crag that
// drops toward the water, and hills that rise to snow. It gives the ground's height, how much of
// each layer shows, the lake's shore, and the boulders.
import { type MeshArrays, math } from '@null3d/engine';
import type { TerrainTextures } from '@null3d/terrain';
import { Noise, rock, type TexelSample } from '../lib/procedural';

/** The ground's width and depth, in meters. The lake's surface lies at a height of 0. */
export const SIZE = 1200;

const { smoothstep } = math;
const noise = new Noise(12);

/** How far the lake reaches from the middle at a bearing, in meters. */
const reach = (bearing: number) =>
	132 +
	26 * Math.sin(bearing * 2 + 0.6) +
	12 * Math.sin(bearing * 3 + 2) +
	5 * Math.sin(bearing * 7);

/** The place at a bearing from the middle, and so many meters inland of the shore. */
export function besideLake(bearing: number, from: number): [number, number] {
	const far = reach(bearing) + from;
	return [Math.cos(bearing) * far, Math.sin(bearing) * far];
}

/** The meters from a point to the shore: negative over the water. */
const inland = (x: number, z: number) => Math.hypot(x, z) - reach(Math.atan2(z, x));

/** The lake's outline, a little past the shore, so the ground and not the outline cuts the water. */
export const SHORE = Array.from({ length: 96 }, (_, i) => besideLake((i / 96) * Math.PI * 2, 10));

/** The height of the ground at a point. */
export function ground(x: number, z: number): number {
	const from = inland(x, z);
	const rolling = noise.fbm2(x * 0.006, z * 0.006, 5);
	const folds = noise.fbm2(x * 0.045, z * 0.045, 3);
	if (from < 0) return Math.max(from * 0.13, -12) + folds * 0.9 * Math.min(1, -from / 20);
	const beach = 2.6 * (1 - Math.exp(-from / 26));
	const rise = smoothstep(from, 12, 430);
	const hills = rise * (118 + 150 * rolling) + folds * 5 * smoothstep(from, 8, 60);
	// The crag stands on part of the shore and steps up in two ledges, whose lines wander.
	const bearing = Math.atan2(z, x);
	const stands = smoothstep(Math.cos(bearing - 0.75), 0.35, 0.8);
	const line = from - 46 - 34 * rolling - 9 * folds;
	const ledge = (at: number) => 1 / (1 + Math.exp(-(line - at) * 0.62));
	const crag = stands * (24 * ledge(0) + 17 * ledge(30)) * (1 - 0.6 * smoothstep(from, 90, 300));
	return beach + hills + crag;
}

/** How much grass, gravel, rock and snow shows at a point. */
export function layerWeights(x: number, z: number, out: number[]): void {
	const y = ground(x, z);
	const slope =
		Math.hypot(ground(x + 1, z) - ground(x - 1, z), ground(x, z + 1) - ground(x, z - 1)) / 2;
	const patch = noise.fbm2(x * 0.03 + 9, z * 0.03, 4);
	const snow = smoothstep(y + 26 * patch, 96, 118) * (1 - smoothstep(slope, 0.85, 1.2));
	const crag = smoothstep(slope + 0.35 * patch, 0.72, 1.05) * (1 - snow);
	const shore = 1 - smoothstep(y + 1.6 * patch, 1.1, 2.2);
	const scree = smoothstep(slope + 0.6 * patch, 0.42, 0.68);
	const gravel = Math.max(shore, scree) * (1 - crag) * (1 - snow);
	out[0] = Math.max(0, 1 - gravel - crag - snow);
	out[1] = gravel;
	out[2] = crag;
	out[3] = snow;
}

/** The ground's layers from color maps alone: grass, gravel, rock and snow. */
export const plainLayers = ({ grass, soil, rock: cliff, snow }: TerrainTextures) => [
	{ map: grass, tile: 6, heightFrom: 'alpha' as const },
	{ map: soil, tile: 11, heightFrom: 'alpha' as const },
	{ map: cliff, tile: 7, roughness: 0.85, heightFrom: 'alpha' as const },
	{ map: snow, tile: 14, roughness: 0.7, heightFrom: 'alpha' as const },
];

/** One texel of the boulders' stone: a mottled gray with a rough grain and pale lichen. */
export function stoneTexel(u: number, v: number, out: TexelSample): void {
	const mottle = noise.fbm2(u * 6, v * 6, 4, 6);
	const grain = noise.fbm2(u * 32, v * 32, 3, 32);
	const lichen = smoothstep(noise.fbm2(u * 9 + 4, v * 9, 4, 9), 0.14, 0.24);
	const tone = 0.43 + 0.16 * mottle + 0.13 * grain;
	out.r = tone + 0.1 * lichen;
	out.g = tone * 0.97 + 0.1 * lichen;
	out.b = tone * 0.92 + 0.02 * lichen;
	out.height = 5 * mottle + 3 * grain;
	out.roughness = 0.86 + 0.1 * grain;
	out.occlusion = Math.min(1, 0.9 + 0.3 * mottle);
}

/** The boulders' shapes, from broken blocks to a worn cobble. */
export const BOULDER_SHAPES: readonly MeshArrays[] = [
	rock(3, 2, [1, 0.75, 0.85], 0.14),
	rock(8, 2, [0.8, 0.9, 1.05], 0.1),
	rock(21, 2, [1.1, 0.55, 0.9], 0.04),
];

/** The boulders: each one's place, turn, size and shape, thickest near the shore and the crag. */
export const BOULDERS = (() => {
	math.seed(5);
	const placed: { x: number; y: number; z: number; turn: number; size: number; shape: number }[] =
		[];
	while (placed.length < 900) {
		const bearing = math.randFloat(0, Math.PI * 2);
		const from = -14 + 300 * math.randFloat(0, 1) ** 2.2;
		const [x, z] = besideLake(bearing, from);
		const size = 0.2 + 1.1 * math.randFloat(0, 1) ** 4;
		placed.push({
			x,
			y: ground(x, z) - size * 0.12,
			z,
			turn: math.randFloat(0, Math.PI * 2),
			size,
			shape: placed.length % BOULDER_SHAPES.length,
		});
	}
	return placed;
})();
