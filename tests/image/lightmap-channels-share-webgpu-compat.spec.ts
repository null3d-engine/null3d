// The weight and the environment share of the light-map channels, on one tier. A software GPU draws
// a tier's whole sequence slowly, so the weight and the share run apart from the materials.
import { test } from '@playwright/test';
import { channelsShareChecks, holdRefusalChecks } from '../lib/lightmap-channels-tests.ts';

test('the weight and the share of the channels agree with the probe on webgpu-compat', async ({
	page,
}, testInfo) => {
	test.setTimeout(960_000);
	await channelsShareChecks(page, 'compat', 'webgpu-compat', testInfo.project.name);
});

test('a held page refuses the probe on webgpu-compat', async ({ page }, testInfo) => {
	test.setTimeout(360_000);
	await holdRefusalChecks(page, 'compat', 'webgpu-compat', testInfo.project.name);
});
