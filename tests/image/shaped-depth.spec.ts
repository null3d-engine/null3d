// An opaque custom shader that discards pixels or writes its own depth stays out of the depth
// prepass, so it draws the same picture with the prepass as without it, to the pixel, on the three
// GPU paths (tests/pages/sketches/shaped-depth-sketch.ts). In the prepass its triangles would fill
// the depth of its holes, and the pixels there would stay black.
import { expect, test } from '@playwright/test';
import { heldFrame, PATHS, pixelsThatDiffer } from '../lib/held-frame.ts';

for (const { path, tier } of PATHS)
	test(`shaders that shape their own depth draw the same with a depth prepass on ${path}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const search = `gpu=${path}&preset=low`;
		const without = await heldFrame(page, 'shaped-depth', `${search}&prepass=off`);
		test.skip(without.tier !== tier, `this browser has no ${path}`);
		const after = await heldFrame(page, 'shaped-depth', `${search}&prepass=on`);
		let black = 0;
		for (let at = 0; at < after.pixels.length; at += 4)
			if (after.pixels.readUIntBE(at, 3) === 0) black++;
		expect(black, 'black pixels').toBe(0);
		expect(pixelsThatDiffer(without, after), 'pixels that differ').toBe(0);
	});
