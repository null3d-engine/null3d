// A distance band's fade on WebGL2 at Medium, where the preset fades each edge of a band: a sphere
// that reaches the fade in play, by a move or as a new object, draws with every draw and builds no
// pipeline, with background compiles and with ?compile=wait (tests/pages/fade-in-play.ts). The
// fade's pipelines stand in the scene's layout whenever fades are on, so the first frames build
// them. The frame in the fade goes into the report.
import { expect, test } from '@playwright/test';
import type { FadeInPlayResult } from '../lib/fade-in-play-checks.ts';
import { pageResult } from '../lib/page-result.ts';

for (const cross of ['move', 'add'] as const)
	for (const compile of ['background', 'wait'] as const)
		test(`a sphere that reaches a band's fade by a ${cross} draws whole, with ${compile} compiles on webgl2`, async ({
			page,
		}, testInfo) => {
			test.setTimeout(90_000);
			const wait = compile === 'wait' ? '&compile=wait' : '';
			await page.goto(`fade-in-play.html?gpu=webgl2&preset=medium&cross=${cross}${wait}`);
			const result = await pageResult<FadeInPlayResult & { error?: string }>(page, 60_000);
			expect(result.error).toBeUndefined();
			test.skip(result.tier !== 'webgl2', 'this browser has no webgl2');
			await testInfo.attach('the frame in the fade', {
				body: Buffer.from(result.picture.split(',')[1] as string, 'base64'),
				contentType: 'image/png',
			});
			expect([result.preset, result.fades]).toEqual(['medium', true]);
			expect(result.skippedDraws).toBe(0);
			expect(result.pipelines).toBe(0);
			expect(result.spherePixels).toBeGreaterThan(0);
		});
