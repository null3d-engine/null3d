// Custom effects whose joining cannot load a file it needs: the shaders that the effects join, or
// the code that joins them. The effects must then draw one pass each, as with joining off. The
// group and the fold into the final pass fail together, so a lost notice of one of them leaves the
// canvas blank, and a file that never arrives must not hold the first frame.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';

interface JoinMissingResult {
	error?: string;
	tier: string;
	failed: number;
	framesAfter: number;
	skippedDraws: number;
	picture: number;
	litShare: number;
	failures: string[];
}

/** The longest that a page may take, in ms, and a test with its pages. A software GPU is slow. */
const PAGE_LIMIT_MS = 120_000;
const TEST_LIMIT_MS = 400_000;

const FILES = { shaders: /shaders-effect-groups/, joiner: /effect-joiner/ } as const;

async function drawn(page: Page, query: string): Promise<JoinMissingResult> {
	await page.goto(`effect-join-missing.html?${query}`);
	const result = await pageResult<JoinMissingResult>(page, PAGE_LIMIT_MS);
	console.log(`joined effects, ${query}: ${JSON.stringify(result)}`);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	return result;
}

for (const tier of ['webgpu', 'webgl2'])
	for (const [when, added] of [
		['at the start', ''],
		['during play', '&later'],
	] as const)
		test(`effects added ${when} draw alone on ${tier} when a file that joins them is missing`, async ({
			page,
		}) => {
			test.setTimeout(TEST_LIMIT_MS);
			const warnings: string[] = [];
			page.on('console', (message) => {
				if (message.text().includes('draw one pass each')) warnings.push(message.text());
			});
			const apart = await drawn(page, `gpu=${tier}&join=off`);
			expect(apart.tier).toBe(tier);
			expect(apart.litShare).toBeGreaterThan(0.5);
			for (const [file, address] of Object.entries(FILES)) {
				let asked = 0;
				await routeUntilEnded(page.context(), address, (route) => {
					asked++;
					return route.abort();
				});
				warnings.length = 0;
				const missing = await drawn(page, `gpu=${tier}${added}&picture=${apart.picture}`);
				endRoutes(page);
				console.log(`joined effects, requests for the missing ${file} file: ${asked}`);
				expect(asked, `the requests for the ${file} file`).toBeGreaterThan(0);
				expect(asked, `the requests for the ${file} file`).toBeLessThan(10);
				expect(missing.failed, `the joined shaders that failed without the ${file} file`).toBe(2);
				expect(missing.framesAfter, 'the frames after the failures').toBeGreaterThanOrEqual(10);
				expect(missing.picture, `the picture without the ${file} file`).toBe(apart.picture);
				// The first frame waits for the files, and the sketch hears of a failure only after it.
				// Effects that come during play draw alone until they are joined, so no frame loses them.
				if (added) expect(missing.skippedDraws, `skipped draws without the ${file} file`).toBe(0);
				expect(warnings, `the warning for the ${file} file`).toHaveLength(1);
			}
		});
