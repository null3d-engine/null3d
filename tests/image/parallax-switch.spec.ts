// The quality setting `parallax`, switched during play on every GPU tier, both ways. The builds
// with and without parallax come in shader files of their own, so the switch downloads one. While
// it is missing, the wall and the floor keep drawing with the builds that they have.
import { test } from '@playwright/test';
import { SWITCH_TEST_LIMIT_MS, switchWithFilesHeld } from '../lib/setting-switch.ts';

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const parallax of [false, true])
		test(`relief keeps drawing while parallax turns ${parallax ? 'on' : 'off'} during play on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(SWITCH_TEST_LIMIT_MS);
			await switchWithFilesHeld(page, tier, {
				sketch: 'relief-march-sketch.ts?surface=standard&stones=round',
				from: { parallax: !parallax },
				to: { parallax },
				files: /\/shaders-[^/]*displacement[^/]*$/,
				shows: 0.05,
			});
		});
