// A mirror draws no depth prepass while the camera's view has one, and shows the same picture as with
// one, to the pixel, on the three GPU paths. The scene holds masked leaves, a custom shader with
// holes, see-through panes, sprites, a sky, fog and two boxes in one place
// (tests/pages/sketches/mirror-prepass-sketch.ts). On WebGPU, High also writes the bounce light's
// surface term in the prepass, which a mirror leaves out.
import { expect, test } from '@playwright/test';
import { heldFrame, PATHS, pixelsThatDiffer } from '../lib/held-frame.ts';

for (const { path, tier } of PATHS)
	for (const preset of ['low', 'high'])
		test(`a mirror without a depth prepass draws the same picture on ${path} at ${preset}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const search = `gpu=${path}&preset=${preset}&prepass=on`;
			const alone = await heldFrame(page, 'mirror-prepass', search);
			test.skip(alone.tier !== tier, `this browser has no ${path}`);
			const both = await heldFrame(page, 'mirror-prepass', `${search}&mirror-prepass=on`);
			expect(pixelsThatDiffer(alone, both), 'pixels that differ').toBe(0);
		});
