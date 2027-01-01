// The maps that `hex-tiling-sketch.ts` and `hex-cost-sketch.ts` draw: a periodic stone tile with
// broad light and dark bands, a single bright fleck, and matching normal, roughness and occlusion
// data. Each map has one repeat in its texture.
export const HEX_SIZE = 64;
const TAU = Math.PI * 2;

export type HexMap = 'color' | 'normal' | 'finish' | 'occlusion' | 'anisotropy' | 'cut';

/** A periodic height at (u, v), for the normal and occlusion maps' detail. */
function height(u: number, v: number): number {
	return (
		0.34 * Math.sin(TAU * (u + 0.25 * Math.sin(TAU * v))) +
		0.22 * Math.cos(TAU * (2 * v - 0.2 * u)) +
		0.16 * Math.sin(TAU * (3 * u + 2 * v)) +
		0.12 * Math.cos(TAU * (2 * u - 3 * v))
	);
}

/**
 * The four texels at (x, y) of the tile, in the maps' own units. With `darkOcclusion`, the
 * occlusion map's cracks fall to about 0.31 and its highs rise to about 0.94, spanning the range
 * that the direct shade's ramp reads; without it, the map stays from 0.58 to 0.92.
 */
function texels(x: number, y: number, darkOcclusion = false): Record<HexMap, readonly number[]> {
	const u = (x + 0.5) / HEX_SIZE;
	const v = (y + 0.5) / HEX_SIZE;
	// Broad light and dark bands with finer mottling, all periodic over the tile.
	const light =
		0.5 +
		0.22 * Math.sin(TAU * u + 0.7) +
		0.18 * Math.cos(TAU * 2 * v - 0.4) +
		0.1 * Math.sin(TAU * (3 * u + v));
	const mottle = 0.5 + 0.5 * Math.sin(TAU * (5 * u + 3 * v) + 1.3);
	const warm = 0.5 + 0.5 * Math.cos(TAU * (u - 2 * v) + 0.2);
	const r = Math.round(255 * Math.min(1, Math.max(0, light * (0.72 + 0.18 * warm))));
	const g = Math.round(255 * Math.min(1, Math.max(0, light * (0.64 + 0.12 * mottle))));
	const b = Math.round(255 * Math.min(1, Math.max(0, light * (0.48 + 0.2 * warm))));
	// A single bright fleck in each tile, so a repeating tile is easy to spot.
	const fleck = Math.hypot((u - 0.22) * 1.0, (v - 0.3) * 1.0) < 0.045 ? 1 : 0;
	const color = [
		Math.min(255, r + 150 * fleck),
		Math.min(255, g + 130 * fleck),
		Math.min(255, b + 90 * fleck),
		255,
	];
	// The same color with holes where the bands are dark, for a mask that a turned copy would move.
	const cut = [...color.slice(0, 3), light > 0.45 ? 255 : 0];
	const du = 0.002;
	const dv = 0.002;
	const hx = (height(u + du, v) - height(u - du, v)) / (2 * du);
	const hy = (height(u, v + dv) - height(u, v - dv)) / (2 * dv);
	const len = Math.hypot(hx, hy, 1);
	// Tangent-space normal, with +u along red and +v along green, as the engine reads it.
	const normal = [
		Math.round(((-hx / len) * 0.5 + 0.5) * 255),
		Math.round(((-hy / len) * 0.5 + 0.5) * 255),
		Math.round(((1 / len) * 0.5 + 0.5) * 255),
		255,
	];
	const roughness = Math.round(255 * (0.35 + 0.5 * mottle));
	const metal = Math.round(255 * (0.05 + 0.6 * fleck));
	const finish = [Math.round(255 * (0.75 + 0.2 * light)), roughness, metal, 255];
	const ao = darkOcclusion
		? Math.round(255 * (0.25 + 0.75 * (height(u, v) * 0.5 + 0.5)))
		: Math.round(255 * (0.55 + 0.4 * (height(u, v) * 0.5 + 0.5)));
	const occlusion = [ao, ao, ao, 255];
	// One constant anisotropy direction, pointing along +u, at full map strength.
	const anisotropy = [255, 128, 255, 255];
	return { color, normal, finish, occlusion, anisotropy, cut };
}

/** One map's texels, `HEX_SIZE` by `HEX_SIZE`, four bytes each. */
export function hexMapData(map: HexMap, darkOcclusion = false): Uint8Array {
	const data = new Uint8Array(HEX_SIZE * HEX_SIZE * 4);
	for (let y = 0; y < HEX_SIZE; y++)
		for (let x = 0; x < HEX_SIZE; x++)
			data.set(texels(x, y, darkOcclusion)[map], (y * HEX_SIZE + x) * 4);
	return data;
}
