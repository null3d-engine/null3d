// A physical light map with a caustic tail goes through the asset tool's encoder, the engine's
// loader and the lit shader, and draws within the 8-bit encoder's rounding of the same EXR held as
// half floats. The spec encodes the committed Cycles EXR twice (packages/cli's lightmap encoder):
// at an explicit scale of 1 as rgba16float, which keeps the EXR's E/pi values, and at an explicit
// scale from the body of the map as rgb8. The page loads both maps, draws them at the documented
// lightMapIntensity of pi, and reads the two frames back (tests/pages/lightmap-physical.ts). The EXR
// carries a single 5000 spike, which the explicit scale clips; the atlas peak would otherwise bound
// the percentile's scale. No reference image is kept.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { lightmapEncode } from '../../packages/cli/src/assets/formats.js';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes. */
interface LightMapPhysicalResult {
	tier: string;
	pixels: number;
	mean: number;
	max: number;
	share: number;
	litShare: number;
	failures: string[];
	error?: string;
}

/** The most that the encoded map's frame may differ from the EXR's, in 8-bit channel steps. */
const MOST_MEAN = 2;
/** The most of the frame's pixels that the encoded map may move, at the change threshold of 4 steps. */
const MOST_SHARE = 0.05;
/** The least of the frame that the EXR lights, so the comparison is not of black frames. */
const LEAST_LIT_SHARE = 0.05;

const EXR = join(import.meta.dirname, '../pages/assets/light/lightmap-bake/radiance.exr');

/** A plane that covers every texel of the atlas through its light map coordinates. */
function atlasMesh() {
	return {
		positions: new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]),
		normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
		uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
		indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
	};
}

/** The metadata and payload of one encoded map, with a payload name of its own. */
function mapFile(
	name: string,
	encoded: ReturnType<typeof lightmapEncode>,
	encoding: 'rgb8' | 'rgba16float',
) {
	const payload = `${name}-radiance.bin`;
	const metadata = {
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width: encoded.width,
		height: encoded.height,
		encoding,
		scale: encoded.scale,
		radianceFile: payload,
	};
	return [
		[`${name}.json`, Buffer.from(JSON.stringify(metadata))],
		[payload, Buffer.from(encoded.radiance)],
	] as const;
}

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

for (const { gpu, tier } of PATHS)
	test(`an encoded physical map draws its EXR on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		const exr = new Uint8Array(readFileSync(EXR));
		const mesh = atlasMesh();
		// The EXR's own values, held as half floats at scale 1: the reference the encoder must match.
		const reference = lightmapEncode(exr, undefined, mesh, {
			encoding: 'rgba16float',
			percentile: 100,
			target: 1,
			scale: 1,
		});
		// The explicit scale keeps the body of the map; the 5000 spike clips. The atlas peak would
		// otherwise bound the percentile's scale.
		const encoded = lightmapEncode(exr, undefined, mesh, {
			encoding: 'rgb8',
			percentile: 99.5,
			target: 0.9,
			scale: 4.5,
		});
		expect(encoded.width).toBe(reference.width);
		expect(encoded.height).toBe(reference.height);
		const files = new Map([
			...mapFile('reference', reference, 'rgba16float'),
			...mapFile('encoded', encoded, 'rgb8'),
		]);
		await page.route('**/physical-bake/*', async (route) => {
			const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
			const body = files.get(name);
			if (!body) {
				await route.fulfill({ status: 404, body: '' });
				return;
			}
			await route.fulfill({
				status: 200,
				contentType: name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
				body,
			});
		});
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-physical.html?gpu=${gpu}&preset=high&prepass=off`);
		const result = await pageResult<LightMapPhysicalResult>(page, 240_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect(result.litShare).toBeGreaterThan(LEAST_LIT_SHARE);
		expect(result.mean).toBeLessThanOrEqual(MOST_MEAN);
		expect(result.share).toBeLessThanOrEqual(MOST_SHARE);
		console.log(
			`LIGHTMAPPHYSICAL ${result.tier}: mean ${result.mean.toFixed(3)} steps, max ${result.max}, ${(result.share * 100).toFixed(2)}% of pixels (lit ${(result.litShare * 100).toFixed(1)}%)`,
		);
	});
