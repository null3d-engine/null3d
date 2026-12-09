// The materials' light-map channels, on one tier: a grid, a mask, a coat, a vertex colour, a sheen,
// light through the surface, weighted blending, a batch row's values, parallax, a placed map, a
// scaled map and a paused engine.
import { test } from '@playwright/test';
import { channelsMaterialChecks } from '../lib/lightmap-channels-tests.ts';

test("the materials' channels agree with the probe on webgpu-compat", async ({
	page,
}, testInfo) => {
	test.setTimeout(1_200_000);
	await channelsMaterialChecks(page, 'compat', 'webgpu-compat', testInfo.project.name);
});
