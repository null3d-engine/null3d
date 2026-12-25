// Quality settings that swap the objects' shader builds during play, each both ways, on every GPU
// tier that draws them: contact shadows and bounce light, which add the depth prepass, the prepass
// itself, and the fade at the edges of a distance band. The shader files that a change asks for
// come late, and no object may go missing meanwhile. Where the files are gone for good, the scene
// keeps its picture.
import { test } from '@playwright/test';
import { test as declared } from '../lib/browser-test.js';
import {
	SWITCH_TEST_LIMIT_MS,
	switchWithFilesGone,
	switchWithFilesHeld,
} from '../lib/setting-switch.ts';

const SKETCH = 'setting-switch-sketch.ts';
const PLAIN = { governor: false, contactShadowSteps: 0, bounceRays: 0, lodFade: false } as const;
const TIERS = ['webgpu', 'compat', 'webgl2'] as const;

const SETTINGS = [
	{
		name: 'contact shadows',
		on: { contactShadowSteps: 8 },
		files: /\/shaders-[^/]*ao[^/]*$/,
		tiers: TIERS,
		shows: 0.001,
	},
	{
		name: 'bounce light',
		on: { bounceRays: 8 },
		files: /\/shaders-[^/]*(ao|bounce)[^/]*$/,
		// Compatibility mode draws the 8-bit path, where the light draws nothing.
		tiers: ['webgpu', 'webgl2'],
		shows: 0.01,
	},
	{
		name: 'the fade at a distance',
		on: { lodFade: true },
		files: /\/shaders-[^/]*lod-fade[^/]*$/,
		tiers: TIERS,
		shows: 0.001,
	},
] as const;

for (const { name, on, files, tiers, shows } of SETTINGS)
	for (const tier of tiers) {
		test(`objects keep drawing while ${name} turns on during play on ${tier}`, async ({ page }) => {
			test.setTimeout(SWITCH_TEST_LIMIT_MS);
			await switchWithFilesHeld(page, tier, { sketch: SKETCH, from: PLAIN, to: on, files, shows });
		});
		test(`objects keep drawing while ${name} turns off during play on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(SWITCH_TEST_LIMIT_MS);
			const off = Object.fromEntries(
				Object.keys(on).map((key) => [key, PLAIN[key as keyof typeof PLAIN]]),
			);
			await switchWithFilesHeld(page, tier, {
				sketch: SKETCH,
				from: { ...PLAIN, ...on },
				to: off,
				shows,
			});
		});
	}

// The engine says of each file that is gone that it draws without its shader.
declared.describe('with files gone', () => {
	declared.use({ expectedLostDraws: ['could not download the shaders'] });
	for (const { name, on, files, tiers } of SETTINGS)
		for (const tier of tiers)
			declared(
				`the picture stays where the files of ${name} are gone on ${tier}`,
				async ({ page }) => {
					declared.setTimeout(SWITCH_TEST_LIMIT_MS);
					await switchWithFilesGone(page, tier, {
						sketch: SKETCH,
						from: PLAIN,
						to: on,
						files,
					});
				},
			);
});
