// The texture memory figures of engine.measure() on both GPU paths, against the bytes that this test
// sums on its own from each texture's size, format and mip levels. The sketch makes a data map, a
// KTX2 file, a directional light map, a cube background and a grading table, and the figures must
// grow by exactly their bytes, by kind. The resident figure adds the free layers of the arrays that
// the new textures start, and the texture store's figures return to their start once the sketch
// destroys them.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Figures {
	usedBytes: number;
	residentBytes: number;
	budgetBytes: number;
	kinds: { maps: number; environment: number; volumes: number };
	gpuBytes: number;
}

interface Made {
	format: string;
	width: number;
	height: number;
}

interface TextureMemoryResult {
	error?: string;
	tier: string;
	made: { data: Made; file: Made; light: Made };
	before: Figures;
	after: Figures;
	paused: { frames: number; textures: Figures | null };
	destroyed: Figures;
}

/** The texture memory budget that the sketch sets, in MiB. */
const BUDGET_MIB = 384;
/** The KTX2 file's mip levels: 512 x 512 texels down to 1 x 1. */
const FILE_LEVELS = 10;
/** An array that textures share starts with room for this many, at most 8 MiB of them. */
const FIRST_LAYERS = 4;
const FIRST_ARRAY_BYTES = 8 * 1024 * 1024;

/** Bytes of a 4 x 4 block of each compressed format. */
const BLOCK_BYTES: Record<string, number> = {
	'astc-4x4-unorm': 16,
	'bc7-rgba-unorm': 16,
	'etc2-rgb8unorm': 8,
	'etc2-rgba8unorm': 16,
};

/** Bytes of one layer of `levels` mip levels, from `side` texels down, in `format`. */
function layerBytes(format: string, side: number, levels: number): number {
	const block = BLOCK_BYTES[format];
	let bytes = 0;
	for (let level = 0; level < levels; level++) {
		const across = Math.max(1, side >> level);
		bytes += block === undefined ? across * across * 4 : Math.ceil(across / 4) ** 2 * block;
	}
	return bytes;
}

/** The free layers of a new array that textures share, which holds one texture of `bytes`. */
function freeLayers(bytes: number): number {
	return Math.min(FIRST_LAYERS, Math.max(1, Math.floor(FIRST_ARRAY_BYTES / bytes))) - 1;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`engine.measure() reports the texture memory that the test sums, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(90_000);
		await page.goto(`texture-memory.html?gpu=${gpu}`);
		const result = await pageResult<TextureMemoryResult>(page, 80_000);
		expect(result.error).toBeUndefined();
		expect(result.tier.startsWith(gpu)).toBe(true);
		const { made, before, after, destroyed } = result;
		expect(made.data).toMatchObject({ width: 1024, height: 1024 });
		expect(made.file).toMatchObject({ width: 512, height: 512 });
		expect(made.light).toMatchObject({ width: 64, height: 64 });

		// The data map holds every level of 1024 x 1024 texels, and the light map its radiance and
		// its direction at half the side. The file holds its levels in the format the device took.
		const data = layerBytes('rgba8unorm', 1024, 11);
		const file = layerBytes(made.file.format, 512, FILE_LEVELS);
		const light = layerBytes('rgba8unorm', 64, 2);
		const cube = 6 * layerBytes('rgba8unorm', 32, 1);
		const volume = 8 * layerBytes('rgba8unorm', 8, 1);
		const maps = data + file + light;
		const summed = { maps, environment: cube, volumes: volume, used: maps + cube + volume };
		// A compressed texture has an array of its own; the others start arrays with free layers.
		const compressed = made.file.format in BLOCK_BYTES;
		// A format that the sums do not know fails here, rather than counting as four bytes a texel.
		expect(compressed || made.file.format.startsWith('rgba8')).toBe(true);
		const free =
			freeLayers(data) * data +
			(compressed ? 0 : freeLayers(file) * file) +
			freeLayers(light) * light;

		const grown = {
			maps: after.kinds.maps - before.kinds.maps,
			environment: after.kinds.environment - before.kinds.environment,
			volumes: after.kinds.volumes - before.kinds.volumes,
			used: after.usedBytes - before.usedBytes,
		};
		console.log(
			`${gpu}: the test sums ${summed.used} bytes (maps ${maps}, environment ${cube}, volumes ${volume}, KTX2 as ${made.file.format}); measure() grew by ${grown.used} (maps ${grown.maps}, environment ${grown.environment}, volumes ${grown.volumes}); resident grew by ${after.residentBytes - before.residentBytes}, the sum and ${free} bytes of free layers`,
		);
		expect(grown).toEqual(summed);
		expect(after.usedBytes).toBe(after.kinds.maps + after.kinds.environment + after.kinds.volumes);
		expect(after.residentBytes - before.residentBytes).toBe(summed.used + free);
		for (const figures of [before, after, destroyed]) {
			expect(figures.residentBytes).toBeGreaterThanOrEqual(figures.usedBytes);
			expect(figures.budgetBytes).toBe(BUDGET_MIB * 1024 * 1024);
			expect(figures.gpuBytes).toBeGreaterThanOrEqual(figures.residentBytes);
		}

		// Destroyed textures and their arrays' GPU textures leave the texture store's figures as they
		// started. The GPU's own figure also counts the engine's other textures, which come and go
		// with its work, and on WebGL2 the spare texture that mip levels pass through, which stays for
		// the next textures of its format. So the test checks only that it falls by at least half of
		// what the store frees.
		const store = ({ usedBytes, residentBytes, budgetBytes, kinds }: Figures) => ({
			usedBytes,
			residentBytes,
			budgetBytes,
			kinds,
		});
		expect(store(destroyed)).toEqual(store(before));
		// A measurement of the paused engine gives the figures of a frame that it saw, or null when
		// it saw none: never zeros or another time's figures.
		const { paused } = result;
		if (paused.frames === 0) expect(paused.textures).toBeNull();
		if (paused.textures) expect(store(paused.textures)).toEqual(store(after));
		console.log(
			`${gpu}: paused, the measurement saw ${paused.frames} frames, and textures ${paused.textures ? `used ${paused.textures.usedBytes} bytes` : 'is null'}`,
		);
		const freed = after.residentBytes - destroyed.residentBytes;
		expect(after.gpuBytes - destroyed.gpuBytes).toBeGreaterThan(freed / 2);
	});
