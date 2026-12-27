// The island's moored boats leave foam in the harbour through the state grid. The held harbour
// frame in the route's low pass is drawn once with the grid and once without it; the boats' foam
// raises the water's green channel where the pushes sit, while ripples alone move it far less.
// Real GPU only: the island loads its models slowly on a software GPU.
import { expect, type Page, test } from '@playwright/test';

/** The route time of its low pass over the harbour, in seconds. */
const HOLD = 29.4;
const [WIDTH, HEIGHT] = [640, 360];
/** A green channel rise, out of 255, that counts as foam brightening the water. */
const GREEN_RISE = 30;
/** The least share of the picture whose green foam raises by GREEN_RISE: 46 pixels of 230,400. */
const LEAST_BRIGHT = 0.0002;
const HOLD_MS = 600_000;

/** The held harbour frame as RGBA bytes, with or without the state grid. */
async function harbour(page: Page, path: 'webgpu' | 'webgl2', state: boolean): Promise<Uint8Array> {
	const sketch = state
		? '/examples/showcase/island/sketch.ts'
		: '/examples/showcase/island/sketch.ts%3Fharbour-state=off';
	await page.goto(
		`image.html?gpu=${path}&hold=${HOLD}&preset=high&size=${WIDTH}x${HEIGHT}&moments=on&sketch=${sketch}`,
	);
	await page.waitForFunction('globalThis.__null3dHold !== undefined', undefined, {
		timeout: HOLD_MS,
	});
	const text = await page.evaluate(() => {
		const held = (globalThis as Record<string, unknown>).__null3dHold as {
			ok: boolean;
			error?: string;
			pixels: Uint8Array;
		};
		if (!held.ok) throw new Error(held.error ?? 'the held frame failed');
		let binary = '';
		for (let at = 0; at < held.pixels.length; at += 0x8000)
			binary += String.fromCharCode(...held.pixels.subarray(at, at + 0x8000));
		return btoa(binary);
	});
	return Uint8Array.from(Buffer.from(text, 'base64'));
}

for (const path of ['webgpu', 'webgl2'] as const)
	test(`the harbour’s boats leave foam that the state grid holds on ${path}`, async ({
		page,
		browserName,
	}) => {
		test.skip(
			browserName !== 'chromium' || test.info().project.name !== 'chrome-real-gpu',
			'the island models load slowly on a software GPU',
		);
		test.setTimeout(2 * HOLD_MS + 60_000);
		const on = await harbour(page, path, true);
		const off = await harbour(page, path, false);
		expect(on.length).toBe(WIDTH * HEIGHT * 4);
		expect(off.length).toBe(on.length);
		let brighter = 0;
		for (let at = 0; at < on.length; at += 4)
			if ((on[at + 1] as number) - (off[at + 1] as number) > GREEN_RISE) brighter++;
		const share = brighter / (WIDTH * HEIGHT);
		console.log(
			`harbour foam brightening on ${path}: ${brighter} pixels, ${(share * 100).toFixed(3)}%`,
		);
		expect(share).toBeGreaterThan(LEAST_BRIGHT);
	});
