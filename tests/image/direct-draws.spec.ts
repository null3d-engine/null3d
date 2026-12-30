// The direct-draw path must draw the same frame as the indirect one (D-174). This draws one scene
// twice in one browser, once with ?direct=on and once with ?direct=off, and compares the two frames
// with each other. It needs no references, so a divergence in either path fails here even on a
// device whose pictures were never saved.
import { expect, type Page, test } from '@playwright/test';
import { differentShare } from '../lib/images.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

/** The scene: crates with spot shadows, an environment, ambient occlusion and bloom, held at 1 s. */
const SCENE = '/examples/objects/sketch.ts';
/** The page of the two runs: the sketch test's image page on WebGPU, held at one second. */
const PAGE = `image.html?gpu=webgpu&hold=1&preset=high&size=320x180&sketch=${SCENE}`;
/**
 * A page whose frame holds a feature-instance draw, whose count the GPU writes. The draw needs the
 * frame's indirect arguments, so the builder takes the indirect path even when the probe chose the
 * direct one. Both runs must draw the same picture.
 */
const FEATURE_PAGE = `image.html?gpu=webgpu&hold=0&size=320x180&sketch=/tests/pages/sketches/feature-instances-sketch.ts`;
/**
 * The scenes whose draws arrive after the first frame, when the builder keeps the path that it has:
 * a draw that the GPU counts alone, and grass, cards and particles with shadows and a mirror. A held
 * page waits for no late draw, so these run live.
 */
const LATE_DRAW = 'feature-instances-compute-sketch.ts?late=1';
const LATE_SCENE = 'late-draws-sketch.ts';
/** The part of the late scene's width, from its left, that holds no moving particle. */
const STILL_SHARE = 0.7;
/**
 * The largest share of pixels that may differ. The two paths read one scene and must draw one
 * frame; this allows a pixel of rounding where a culling sphere lies on a plane.
 */
const MAX_DIFF_RATIO = 0.001;
/**
 * How far a pixel moves, in levels of 255, when it loses its shadow. Kept maps have texels a
 * thirty-second part larger, which moves the edge of a shadow by less: 0.001% of the late scene's
 * pixels pass this on a software GPU, and 0.68% do once its seven cards cast no shadow. The last
 * card's shadow lies mostly outside the compared part and has the smallest share, 0.045%, so the
 * limit is less than half of that.
 */
const SHADOW_LEVELS = 40;
const MAX_SHADOW_RATIO = 0.0002;
/** The wait for one page of a two-page comparison: a heavy scene on the software GPU. */
const PAIR_PAGE_MS = 150_000;
/** The wait for one page of the late scene, which loads three times. */
const LATE_PAGE_MS = 100_000;

/** A held frame, as the page publishes it, with the engine's choice of draw path. */
interface HeldFrame {
	ok: boolean;
	error?: string;
	tier: string;
	width: number;
	height: number;
	directDraws: boolean;
	/** The frame's pixels, base64 of RGBA rows. */
	pixels: string;
}

/** Draws the scene at `address` with the direct path forced on or off, and gives its held frame. */
async function held(
	page: Page,
	direct: 'on' | 'off',
	address = PAGE,
	waitMs = PAIR_PAGE_MS,
): Promise<HeldFrame> {
	await page.goto(`${address}&direct=${direct}`);
	await page.waitForFunction('globalThis.__null3dHold !== undefined', undefined, {
		timeout: waitMs,
	});
	return page.evaluate(() => {
		const globe = globalThis as Record<string, unknown>;
		const hold = globe.__null3dHold as {
			ok: boolean;
			error?: string;
			tier: string;
			width: number;
			height: number;
			directDraws: boolean;
			pixels: Uint8Array;
		};
		let binary = '';
		for (let at = 0; at < hold.pixels.length; at += 0x8000)
			binary += String.fromCharCode(...hold.pixels.subarray(at, at + 0x8000));
		return {
			ok: hold.ok,
			error: hold.error,
			tier: hold.tier,
			width: hold.width,
			height: hold.height,
			directDraws: hold.directDraws,
			pixels: btoa(binary),
		};
	});
}

/** What the live page reports once its scene has settled. */
interface LiveFrame {
	/** The message of a page that failed. */
	error?: string;
	directDraws: boolean;
	width: number;
	height: number;
	/** The frame's pixels, base64 of RGBA rows. */
	pixels: string;
	/** The messages of the errors that the engine reported. */
	errors: string[];
}

/** Runs `sketch` live with the direct path forced on or off, and gives a frame once it settled. */
async function live(
	page: Page,
	direct: 'on' | 'off',
	sketch: string,
	waitMs = PAIR_PAGE_MS,
): Promise<LiveFrame> {
	const query = `gpu=webgpu&preset=high&direct=${direct}&sketch=${encodeURIComponent(sketch)}`;
	await page.goto(`late-draws.html?${query}`);
	const frame = await pageResult<LiveFrame>(page, waitMs);
	expect(frame.error).toBeUndefined();
	expect(frame.errors).toEqual([]);
	// The switch must have forced the path each run measured the other against.
	expect(frame.directDraws).toBe(direct === 'on');
	return frame;
}

/** The columns of a frame's pixels between two shares of its width, as RGBA rows of their own. */
function columns({ pixels, width, height }: LiveFrame, from: number, to: number): Buffer {
	const all = Buffer.from(pixels, 'base64');
	const [first, end] = [Math.floor(width * from), Math.floor(width * to)];
	return Buffer.concat(
		Array.from({ length: height }, (_, row) =>
			all.subarray((row * width + first) * 4, (row * width + end) * 4),
		),
	);
}

/** Expects at most the allowed share of pixels to differ between the frames of the two paths. */
function expectSame(direct: Buffer, indirect: Buffer): void {
	const share = differentShare(direct, indirect, 0.1);
	expect(
		share,
		`${(share * 100).toFixed(4)}% of the pixels differ between ?direct=on and ?direct=off, and at most ${(MAX_DIFF_RATIO * 100).toFixed(1)}% may`,
	).toBeLessThanOrEqual(MAX_DIFF_RATIO);
}

/** Draws the held scene at `address` on both paths, and expects one picture. */
async function expectSameFrame(page: Page, address: string): Promise<void> {
	const direct = await held(page, 'on', address);
	const indirect = await held(page, 'off', address);
	expect([direct.error, indirect.error]).toEqual([undefined, undefined]);
	expect([direct.ok, indirect.ok]).toEqual([true, true]);
	expect(direct.tier).toBe('webgpu');
	// The switch must have forced the path each run measured the other against.
	expect([direct.directDraws, indirect.directDraws]).toEqual([true, false]);
	expect([direct.width, direct.height]).toEqual([indirect.width, indirect.height]);
	expectSame(Buffer.from(direct.pixels, 'base64'), Buffer.from(indirect.pixels, 'base64'));
}

testInOwnBrowser('the direct and indirect draw paths draw the same frame', async ({ page }) => {
	// The test draws two held frames, and each may take its own wait on a software GPU: the default
	// minute of a test cuts the first of them short, so a slow page fails as a timeout instead of as
	// a difference.
	test.setTimeout(2 * PAIR_PAGE_MS);
	await expectSameFrame(page, PAGE);
});

testInOwnBrowser('a feature-instance draw draws the same frame on both paths', async ({ page }) => {
	// The probe may choose the direct path on this device, and the builder takes the indirect one
	// for the session because the draw's count comes from GPU memory (D-174, D-229). Both runs
	// must draw one picture, so the routing is visible here.
	test.setTimeout(2 * PAIR_PAGE_MS);
	await expectSameFrame(page, FEATURE_PAGE);
});

testInOwnBrowser(
	'a feature-instance draw that arrives late draws the same frame on both paths',
	async ({ page }) => {
		test.setTimeout(2 * PAIR_PAGE_MS);
		const direct = columns(await live(page, 'on', LATE_DRAW), 0, 1);
		expectSame(direct, columns(await live(page, 'off', LATE_DRAW), 0, 1));
		let blue = 0;
		for (let at = 2; at < direct.length; at += 4) if ((direct[at] as number) > 60) blue++;
		expect(blue, 'the discs that the GPU counts show').toBeGreaterThan(500);
	},
);

testInOwnBrowser(
	'grass, cards and particles that arrive late draw the same frame on both paths',
	async ({ page }) => {
		test.setTimeout(3 * LATE_PAGE_MS);
		const direct = await live(page, 'on', LATE_SCENE, LATE_PAGE_MS);
		const indirect = await live(page, 'off', LATE_SCENE, LATE_PAGE_MS);
		const bare = await live(page, 'on', `${LATE_SCENE}?bare=1`, LATE_PAGE_MS);
		expectSame(columns(direct, 0, STILL_SHARE), columns(indirect, 0, STILL_SHARE));
		const added = (from: number, to: number): number =>
			differentShare(columns(direct, from, to), columns(bare, from, to), 0.1);
		expect(added(0, STILL_SHARE), 'the late grass and cards show').toBeGreaterThan(0.1);
		expect(added(STILL_SHARE, 1), 'the late particles show').toBeGreaterThan(0.005);
	},
);

testInOwnBrowser(
	'cards that arrive late cast their shadows where the lights keep maps of still casters',
	async ({ page }) => {
		test.setTimeout(2 * LATE_PAGE_MS);
		const kept = await live(page, 'off', `${LATE_SCENE}?kept=1`, LATE_PAGE_MS);
		const drawn = await live(page, 'off', LATE_SCENE, LATE_PAGE_MS);
		const share = differentShare(
			columns(kept, 0, STILL_SHARE),
			columns(drawn, 0, STILL_SHARE),
			SHADOW_LEVELS,
		);
		expect(share, 'the share of pixels that lost or gained a shadow').toBeLessThanOrEqual(
			MAX_SHADOW_RATIO,
		);
	},
);
