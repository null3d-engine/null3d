// The sun's shadows, switched during play on every GPU tier, both ways. Objects that receive
// shadows draw with shader builds that read the shadow maps. While the builds of the other way
// compile, the objects keep the builds that they have, so no frame leaves an object out.
//
// The shadow maps wait for the builds of their casters too, and the objects read them only once
// every build is ready. So the scene that turns the shadows on holds no caster: each draw that a
// frame skips there is an object.
import { test } from '@playwright/test';
import { SWITCH_TEST_LIMIT_MS, switchWithFilesHeld } from '../lib/setting-switch.ts';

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
