// A river runs on to the edge of its fall: before the last half meter the fall changes nothing, and it
// hides neither the bed nor the river's own look. Past the edge the fall's water shows. On each GPU path.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const [WIDTH, HEIGHT] = SOFTWARE_GPU ? [480, 270] : [960, 540];
/** The longest that one picture page may take. */
const PAGE_MS = 60_000;
/** Pixels to the meter at the water's height, and the lip's place across the picture. */
const METER = HEIGHT / (2 * 3 * Math.tan((20 * Math.PI) / 180));
const LIP = WIDTH / 2 + 0.7 * METER;

async function draw(page: Page, tier: Tier, query: string): Promise<Buffer> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/water-fall-seam-sketch.ts${query}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, PAGE_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return Buffer.from(result.pixels as string, 'base64');
}

/** The share of pixels that differ clearly between two pictures, from one place past the lip to another. */
function changed(a: Buffer, b: Buffer, from: number, to: number): number {
	const [left, right] = [Math.round(LIP + from * METER), Math.round(LIP + to * METER)];
	let count = 0;
	for (let y = 0; y < HEIGHT; y++)
		for (let x = left; x < right; x++) {
			const k = (y * WIDTH + x) * 4 + 1;
			if (Math.abs((a[k] as number) - (b[k] as number)) > 12) count++;
		}
	return count / (HEIGHT * (right - left));
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	for (const lip of ['notched', 'straight'])
		testInOwnBrowser(
			`a fall leaves the river before it in sight, on ${tier}, ${lip}`,
			async ({ page }) => {
				test.setTimeout(2 * PAGE_MS);
				const river = await draw(page, tier, `?${lip}&without`);
				const both = await draw(page, tier, `?${lip}`);
				const [upstream, past] = [
					changed(river, both, -0.9, -0.45),
					changed(river, both, 0.05, 0.15),
				];
				console.log(
					`${tier}, ${lip}: the fall changes ${(upstream * 100).toFixed(1)}% of the river before the edge and ${(past * 100).toFixed(1)}% past it`,
				);
				expect(upstream).toBeLessThan(0.02);
				expect(past).toBeGreaterThan(0.6);
			},
		);
