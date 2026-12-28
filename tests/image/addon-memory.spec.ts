// Makes and destroys the things of each add-on that builds meshes, many times over, on each GPU
// path: a lake in the wind, an open sea, waterfalls with spray and cards of far trees. The
// engine gives the room of a destroyed mesh or texture to later ones, so the bytes that it holds must
// stay the same after the first rounds. An add-on that keeps a mesh or a texture of every round makes
// them grow.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

interface MemoryResult {
	error?: string;
	meshes: number[];
	textures: number[];
}

/** The rounds after which the memory must hold: the first ones make the engine's shared buffers. */
const WARM_ROUNDS = 4;
/**
 * The longest that one page may take to make every round. The software GPU makes fewer rounds,
 * with the same warm rounds and three checked rounds after them; the bytes must stay equal over
 * all three.
 */
const PAGE_MS = 180_000;

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const addon of ['water', 'ocean', 'waterfall', 'cards'] as const)
		testInOwnBrowser(
			`making and destroying ${addon} again and again keeps the memory flat, on ${gpu}`,
			async ({ page }) => {
				test.setTimeout(PAGE_MS);
				const rounds = SOFTWARE_GPU ? '&rounds=7' : '';
				await page.goto(`addon-memory.html?gpu=${gpu}&addon=${addon}${rounds}`);
				const result = await pageResult<MemoryResult>(page, PAGE_MS);
				expect(result.error).toBeUndefined();
				expect(result.meshes.length).toBeGreaterThan(WARM_ROUNDS + 1);
				for (const bytes of [result.meshes, result.textures]) {
					const warm = bytes[WARM_ROUNDS - 1] as number;
					expect(warm).toBeGreaterThan(0);
					expect(bytes.slice(WARM_ROUNDS)).toEqual(bytes.slice(WARM_ROUNDS).fill(warm));
				}
			},
		);
