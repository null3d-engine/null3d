// Creek's mist draws the same picture whichever answer the GPU gives for a `clamp` whose low limit
// passes its high one. Where it did not, a phone jumped over the mist at the walls' foot and drew
// dark dots and darker rock there. The test draws the clouds round a pillar twice in hold mode, and
// the second time every `clamp` gives the middle one of its three values, as that phone's does.
import { expect, test } from '@playwright/test';
import { DRAW_MS, drawBothAnswers } from '../lib/open-calls.ts';

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`Creek's mist does not turn on how the GPU clamps between crossed limits on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(DRAW_MS * 2);
		const [usual, other] = await drawBothAnswers(page, 'creek-mist-sketch.ts', gpu, 'clamp');
		expect(Buffer.compare(usual.data, other.data)).toBe(0);
	});
