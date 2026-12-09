// Writes light maps in the engine's baked-light format for the asset tool's light-map tests: the
// metadata file and its payloads, from a function that gives each texel's light.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toHalfFloat } from '../../packages/engine/baked-light/half-float.js';

export interface LightMapSpec {
	width: number;
	height: number;
	encoding?: 'rgb8' | 'rgba16float';
	/** The texel's light: three sRGB bytes for rgb8, three linear values for rgba16float; none is zero. */
	lit: (x: number, y: number) => number[] | null;
	/** The direction file: its sides and each texel's three signed bytes. */
	direction?: { width: number; height: number; at: (x: number, y: number) => number[] };
	/** Members that replace the metadata's own. */
	metadata?: Record<string, unknown>;
	/** Bytes that replace the radiance file's. */
	radianceBytes?: Uint8Array;
}

/**
 * Writes a light map's metadata and payloads into `folder`, each file named after `name`, and
 * returns the metadata's path.
 */
export function writeLightMap(folder: string, name: string, spec: LightMapSpec): string {
	const { width, height, encoding = 'rgb8' } = spec;
	const texelBytes = encoding === 'rgb8' ? 3 : 8;
	const radiance = new Uint8Array(width * height * texelBytes);
	const halves = new DataView(radiance.buffer);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const value = spec.lit(x, y);
			if (!value) continue;
			const at = (y * width + x) * texelBytes;
			if (encoding === 'rgb8') radiance.set(value, at);
			else {
				for (let c = 0; c < 3; c++) halves.setUint16(at + c * 2, toHalfFloat(value[c] ?? 0), true);
				halves.setUint16(at + 6, toHalfFloat(1), true);
			}
		}
	writeFileSync(join(folder, `${name}-radiance.bin`), spec.radianceBytes ?? radiance);
	const metadata: Record<string, unknown> = {
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width,
		height,
		encoding,
		scale: 1,
		radianceFile: `${name}-radiance.bin`,
	};
	if (spec.direction) {
		const { width: dw, height: dh, at } = spec.direction;
		const bytes = new Int8Array(dw * dh * 3);
		for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) bytes.set(at(x, y), (y * dw + x) * 3);
		writeFileSync(join(folder, `${name}-direction.bin`), bytes);
		Object.assign(metadata, {
			directionFile: `${name}-direction.bin`,
			directionWidth: dw,
			directionHeight: dh,
		});
	}
	const path = join(folder, `${name}.json`);
	writeFileSync(path, JSON.stringify({ ...metadata, ...spec.metadata }));
	return path;
}
