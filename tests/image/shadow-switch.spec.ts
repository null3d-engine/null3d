// The sun's shadows, switched during play on every GPU tier, both ways. Objects that receive
// shadows draw with shader builds that read the shadow maps. While the builds of the other way
// compile, the objects keep the builds that they have, so no frame leaves an object out.
//
// The shadow maps wait for the builds of their casters too, and the objects read them only once
// every build is ready. So the scene that turns the shadows on holds no caster: each draw that a
// frame skips there is an object.
//
// One object's shadowed build may be missing from the page. That object then keeps the picture that
// it has, and the shadows come on everywhere else.
import { expect, test } from '@playwright/test';
import { PERMUTATION_RECEIVE_SHADOWS } from '../../packages/engine/src/generated/gpu.ts';
import { test as declared } from '../lib/browser-test.js';
import { differentShare, SKETCH_SIZE } from '../lib/images.ts';
import {
	CHANNEL,
	SWITCH_TEST_LIMIT_MS,
	switchWithBuildsGone,
	switchWithFilesHeld,
} from '../lib/setting-switch.ts';

/** A square on the front of the first box: its corner and its side, in pixels. */
const BOX = { x: 97, y: 78, side: 8 };

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const castShadows of [false, true])
		test(`objects keep drawing while the sun's shadows turn ${castShadows ? 'on' : 'off'} during play on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(SWITCH_TEST_LIMIT_MS);
			await switchWithFilesHeld(page, tier, {
				sketch: `shadow-switch-sketch.ts${castShadows ? '?casters=none' : ''}`,
				from: { castShadows: !castShadows },
				to: { castShadows },
				...(!castShadows && { shows: 0.02 }),
			});
		});

/** The pixels of the square on the first box. */
const box = (picture: Buffer) =>
	Buffer.concat(
		Array.from({ length: BOX.side }, (_, row) => {
			const start = 4 * ((BOX.y + row) * SKETCH_SIZE[0] + BOX.x);
			return picture.subarray(start, start + 4 * BOX.side);
		}),
	);

// The page says of the build that is gone that it draws without it.
declared.describe('with one build gone', () => {
	declared.use({ expectedLostDraws: ['0x40000020'] });
	for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
		declared(
			`the sun's shadows turn on past one box whose shadowed build is missing on ${tier}`,
			async ({ page }) => {
				declared.setTimeout(SWITCH_TEST_LIMIT_MS);
				const [before, after] = await switchWithBuildsGone(page, tier, {
					sketch: 'shadow-switch-sketch.ts?coat=first',
					from: { castShadows: false },
					to: { castShadows: true },
					files: /\/shaders-[^/]*coat-sheen[^/]*$/,
					bit: PERMUTATION_RECEIVE_SHADOWS,
				});
				expect(differentShare(after, before, CHANNEL), 'the shadows').toBeGreaterThan(0.02);
				expect(differentShare(box(after), box(before), CHANNEL), 'the box').toBe(0);
			},
		);
});
