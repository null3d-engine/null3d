// The local-shadow page draws a sphere under a light very close to it and reads the shadow-only
// view; this file runs the first other cases on the webgpu-compat path. The cases and the checks are in
// tests/lib/local-shadow-near-tests.ts.
import { test } from '@playwright/test';
import { localShadowTest } from '../lib/local-shadow-near-tests.ts';

test('a local light close to a curved surface shadows only itself, the first other cases, on webgpu-compat', async ({
	page,
}, testInfo) => {
	await localShadowTest(page, testInfo, 'compat', 'webgpu-compat', 'otherA');
});
