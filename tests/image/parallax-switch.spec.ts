// The quality setting `parallax`, switched during play on every GPU tier, both ways. The builds
// with and without parallax come in shader files of their own, so the switch downloads one. While
// it is missing, the wall and the floor keep drawing with the builds that they have. A scene whose
// materials ask for displacement alone downloads none.
import { expect, test } from '@playwright/test';
import { filesOfSwitch, SWITCH_TEST_LIMIT_MS, switchWithFilesHeld } from '../lib/setting-switch.ts';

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

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const relief of [false, true])
		test(`a change to the High preset ${relief ? 'loads' : 'does not load'} the parallax shaders ${relief ? 'with' : 'without'} a material for them on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(SWITCH_TEST_LIMIT_MS);
			const files = await filesOfSwitch(page, tier, {
				sketch: `relief-march-sketch.ts?surface=standard${relief ? '' : '&relief=off'}`,
				from: { preset: 'low' },
				to: { preset: 'high' },
			});
			expect(files.filter((file) => file.includes('parallax')).length > 0).toBe(relief);
		});
