// The temporal resolve on a camera that drags. The scene holds a one-texel checker floor at a
// grazing angle and a row of pickets thinner than a pixel in the distance, so a moving view
// shimmers without the resolve. The sketch turns the camera by a fixed step for 21 frames and then
// holds, from the frame number alone, so every run draws the same drag. The resolve must at least
// halve the mean difference between frames that follow one another, leave no ghost beyond the
// stated threshold once the camera stops, and draw a still frame byte-identically in two runs. The
// same holds for a drag that tilts the camera, which moves the floor down the image.
//
// WebGL2 counts rows from the bottom, so its build of the resolve turns the image's rows, and
// below the whole render scale it finds the drawn corner in the target's last rows. A still view
// that the resolve settles must therefore look the same on WebGL2 as on WebGPU, at the whole scale
// and below it. Each path's figure is its mean over one cycle of the jitter, because the two paths
// may reach a sketch frame at different places in the cycle.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

// Each test opens its own page, so the file runs in parallel and its tests can spread over shards.
test.describe.configure({ mode: 'parallel' });

/** The most mean change, in 8-bit luma levels, that a still frame may keep after the drag stops. */
const GHOST_LEVELS = 3;

/** The most mean difference, in 8-bit luma levels, between the settled views of the two paths. */
const PATH_LEVELS = 2;

interface MotionResult {
	error?: string;
	mode: string;
	taa: boolean;
	pairs: number;
	motion: number;
	ghost: number;
	stillFrames: number[];
}

interface StillResult {
	error?: string;
	mode: string;
	taa: boolean;
	firstFrame: number;
	secondFrame: number;
	firstHash: string;
	secondHash: string;
	stillChange: number;
	settled: string;
}

/**
 * The drag's measurement with the resolve in the state that `taa` asks for, turning the camera or,
 * with `pitch`, tilting it.
 */
async function motion(
	page: import('@playwright/test').Page,
	gpu: string,
	taa: boolean,
	pitch = false,
) {
	const tilt = pitch ? '&pitch=1' : '';
	await page.goto(`taa-motion.html?gpu=${gpu}&taa=${taa ? 1 : 0}&mode=motion&fps=2${tilt}`);
	const result = await pageResult<MotionResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	return result;
}

/** One still run's frame hashes and settled view, at render scale `scale`. */
async function still(page: import('@playwright/test').Page, gpu: string, scale = 1) {
	await page.goto(`taa-motion.html?gpu=${gpu}&taa=1&mode=still&fps=2&scale=${scale}`);
	const result = await pageResult<StillResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	return result;
}

/** The mean difference of two settled views' luma, in 8-bit levels, over every pixel. */
function lumaDifference(a: string, b: string): number {
	const lumas = (text: string) => {
		const bytes = Buffer.from(text, 'base64');
		return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
	};
	const first = lumas(a);
	const second = lumas(b);
	expect(second.length).toBe(first.length);
	let sum = 0;
	for (let i = 0; i < first.length; i++)
		sum += Math.abs((first[i] as number) - (second[i] as number));
	return sum / first.length;
}

/** Checks that the settled views of the two paths look the same at render scale `scale`. */
function expectSettledAlike(webgpu: string, webgl2: string, scale: number): void {
	const difference = lumaDifference(webgpu, webgl2);
	console.log(
		`TAA paths at render scale ${scale}: WebGL2's settled view is ${difference.toFixed(3)} levels from WebGPU's`,
	);
	expect(difference).toBeLessThanOrEqual(PATH_LEVELS);
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	for (const pitch of [false, true])
		test(`the resolve at least halves the frame change of a camera that ${pitch ? 'tilts' : 'turns'}, on ${gpu}`, async ({
			page,
		}) => {
			// The tilt guards WebGL2's turned rows, which WebGPU does not have.
			test.skip(
				SOFTWARE_GPU && pitch && gpu === 'webgpu',
				'the software GPU tilts on WebGL2 alone',
			);
			test.setTimeout(240_000);
			const off = await motion(page, gpu, false, pitch);
			const on = await motion(page, gpu, true, pitch);
			expect(off.pairs).toBeGreaterThanOrEqual(20);
			expect(on.pairs).toBeGreaterThanOrEqual(20);
			console.log(
				`TAA motion on ${gpu}, ${pitch ? 'tilting' : 'turning'}: ${off.motion.toFixed(2)} without the resolve, ${on.motion.toFixed(2)} with it; ghost ${on.ghost.toFixed(2)} levels`,
			);
			expect(
				on.motion,
				'the resolve at least halves the mean frame-to-frame change',
			).toBeLessThanOrEqual(off.motion * 0.5);
			// Once the camera holds, the resolve's history must catch up rather than leave a trail.
			expect(on.ghost, `no ghost beyond ${GHOST_LEVELS} levels`).toBeLessThanOrEqual(GHOST_LEVELS);
		});
}

test('a still frame is byte-identical in two runs of the resolve on each path, and settles on WebGL2 as on WebGPU', async ({
	page,
}) => {
	test.setTimeout(510_000);
	const settled: string[] = [];
	for (const gpu of ['webgpu', 'webgl2']) {
		const first = await still(page, gpu);
		const second = await still(page, gpu);
		console.log(
			`TAA still ${gpu}: change ${first.stillChange.toFixed(2)} levels, hashes ${first.firstHash}/${first.secondHash} then ${second.firstHash}/${second.secondHash}`,
		);
		// The same sketch frame, so the comparison holds the same offsets.
		expect(first.firstFrame, gpu).toBe(60);
		expect(second.firstFrame, gpu).toBe(60);
		expect(second.firstHash, gpu).toBe(first.firstHash);
		expect(second.secondHash, gpu).toBe(first.secondHash);
		settled.push(first.settled);
	}
	expectSettledAlike(settled[0] as string, settled[1] as string, 1);
});

test('the resolve settles a still view on WebGL2 as on WebGPU, at render scale 0.5', async ({
	page,
}) => {
	test.setTimeout(240_000);
	const webgpu = await still(page, 'webgpu', 0.5);
	const webgl2 = await still(page, 'webgl2', 0.5);
	expectSettledAlike(webgpu.settled, webgl2.settled, 0.5);
});
