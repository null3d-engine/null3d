// The dev server compiles an add-on's shader files when a page first asks for them, which can take
// longer than the page's time limit. The limit counts the page's own work, so such a page still
// gives its result, and a page that has every file and gives no result still fails in time.
import { expect, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';

const LIMIT_MS = 20_000;
const WATER =
	'image.html?gpu=webgpu&preset=high&size=64x64&hold=0&sketch=/tests/pages/sketches/water-stats-sketch.ts';

test('a page waits for shader files that take longer than its time limit', async ({ page }) => {
	test.setTimeout(LIMIT_MS + 20_000);
	await page.route('**/water/src/water.wgsl?import', async (route) => {
		await new Promise((resolve) => setTimeout(resolve, LIMIT_MS + 2000));
		await route.continue();
	});
	expect((await loadResult(page, WATER, LIMIT_MS)).ok).toBe(true);
});

test('a page with every file and no result fails at its time limit', async ({ page }) => {
	await page.route('**/quiet.html', (route) =>
		route.fulfill({ contentType: 'text/html', body: '<title>quiet</title>' }),
	);
	const result = await loadResult(page, 'quiet.html', 1000);
	expect(result.ok ? 'a result' : result.error).toBe('no result within 1 s');
});
