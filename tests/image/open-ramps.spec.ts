// A setting of 0 gives some shader ramps equal edges, where a GPU may give any value. These tests
// draw such settings in hold mode twice, the second time with 0 from every `smoothstep` whose edges
// do not rise, and the pictures must match. Many GPUs give 1 past an equal edge, so a fall, a shore
// or a fog that takes its picture from the open value loses it on the second draw. No pixel may pass
// the image tests' own threshold: WebGL2 draws a few pixels of the creek a level or so apart from one
// draw to the next.
import { expect, test } from '@playwright/test';
import { compareImages, TOLERANCE } from '../../packages/cli/src/compare.js';
import { DRAW_MS, drawBothAnswers } from '../lib/open-calls.ts';

/** What each part draws, and the time in seconds it is held at: a screen's start is over at 1. */
const PARTS = {
	fall: { what: 'a waterfall with no cloud below it and a hard shore', hold: 0 },
	sea: { what: 'a sea whose foam and shore have no width', hold: 0 },
	still: {
		what: 'a plant with no sway distance, a screen with no boot, a hard spot light and a hard fog',
		hold: 1,
	},
} as const;

for (const [part, { what, hold }] of Object.entries(PARTS))
	for (const gpu of ['webgpu', 'webgl2'] as const)
		test(`${what} draws no ramp with equal edges on ${gpu}`, async ({ page }) => {
			test.setTimeout(DRAW_MS * 2);
			const sketch = `open-ramps-sketch.ts%3Fpart%3D${part}`;
			const [usual, other] = await drawBothAnswers(page, sketch, gpu, 'smoothstep', hold);
			expect(compareImages(usual, other, TOLERANCE.threshold).share).toBe(0);
		});
