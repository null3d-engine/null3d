// The smooth noise that varies the ground over wide distances: one small tiling texture whose four
// channels hold noise of their own. The ground reads it magnified, so a few dozen texels to a patch
// are enough, and every patch blends into the next.
import type { SketchContext, Texture } from '@null3d/engine';
import { Noise } from './noise';

/** The patches along each side of the noise before it repeats. */
export const NOISE_CELLS = 8;
/** The texels along each side of the noise. */
export const PATCH_TEXELS = 128;
/** The octaves of each channel. The channel that shifts maps stays smooth, so its steps stay wide. */
const OCTAVES = [4, 4, 2, 4] as const;

/** Makes the noise's texels: each channel fills the range from 0 to 255. */
export function patchTexels(seed: number): Uint8Array {
	const data = new Uint8Array(PATCH_TEXELS * PATCH_TEXELS * 4);
	const values = new Float32Array(PATCH_TEXELS * PATCH_TEXELS);
	OCTAVES.forEach((octaves, channel) => {
		const noise = new Noise(seed + channel * 17);
		let low = Number.POSITIVE_INFINITY;
		let high = Number.NEGATIVE_INFINITY;
		for (let i = 0; i < values.length; i++) {
			const u = ((i % PATCH_TEXELS) / PATCH_TEXELS) * NOISE_CELLS;
			const v = (Math.floor(i / PATCH_TEXELS) / PATCH_TEXELS) * NOISE_CELLS;
			const value = noise.fbm2(u, v, octaves, NOISE_CELLS);
			values[i] = value;
			low = Math.min(low, value);
			high = Math.max(high, value);
		}
		for (let i = 0; i < values.length; i++)
			data[i * 4 + channel] = Math.round((((values[i] as number) - low) / (high - low)) * 255);
	});
	return data;
}

/** Makes the noise as a texture that repeats. */
export function patchTexture(textures: SketchContext['textures']): Texture {
	return textures.fromData({
		width: PATCH_TEXELS,
		height: PATCH_TEXELS,
		data: patchTexels(1),
		remake: () => patchTexels(1),
		colorSpace: 'linear',
		wrap: 'repeat',
		mipmaps: true,
	});
}
