// The lit channels and the pixel probe over the light-map debug page, on one tier. Each tier is a
// spec of its own, so a software GPU's long page stays within a shard's time.
import { test } from '@playwright/test';
import { channelsChecks, holdRefusalChecks } from '../lib/lightmap-channels-tests.ts';

test('the lit channels and the probe agree on webgpu-compat', async ({ page }, testInfo) => {
	test.setTimeout(1_260_000);
	await channelsChecks(page, 'compat', 'webgpu-compat', testInfo.project.name);
});

test('a held page refuses the probe on webgpu-compat', async ({ page }, testInfo) => {
	test.setTimeout(360_000);
	await holdRefusalChecks(page, 'compat', 'webgpu-compat', testInfo.project.name);
});
