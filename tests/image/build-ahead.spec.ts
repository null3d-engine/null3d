// Before a first run's calibration, the engine builds the shaders of the other presets ahead, and
// gives the add-on features each preset's settings for those frames, so they make the passes that
// the preset draws with and a switch builds nothing (tests/pages/build-ahead.ts). The production
// build project runs it too. There the sketch's bundle holds a copy of the engine of its own beside
// the sketch worker's, so the feature hears the presets built ahead only where both copies share the
// key that carries them.
import { expect, test } from '@playwright/test';
import { type BuildAheadResult, buildAheadProblems } from '../lib/build-ahead-checks.ts';
import { pageResult } from '../lib/page-result.ts';

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`an add-on feature takes the settings of each preset built ahead, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const visit = async (k: number) => {
			await page.goto(`build-ahead.html?gpu=${gpu}&check=fresh&visit=${k}`);
			const result = await pageResult<BuildAheadResult & { error?: string }>(page, 90_000);
			expect(result.error).toBeUndefined();
			return result;
		};
		let result = await visit(1);
		test.skip(result.tier !== gpu, `this browser has no ${gpu}`);
		test.skip(!result.buildsAhead, 'this WebGL2 context compiles nothing in the background');
		// A GPU that other work keeps busy leaves no room, and then nothing builds ahead. One more
		// visit at another address gives the builds ahead another chance, and if it finds no room
		// either, the checks of a start without room decide.
		if (result.room && !result.room.found) result = await visit(2);
		// The feature took the settings of at least one preset built ahead where the room reading
		// found room: the calibration's lighter or heavier presets. A switch of the running preset
		// counts for nothing here, so a calibration that switches cannot pass the test for the
		// builds ahead. The verdict must match the reading's cost against the line.
		expect(buildAheadProblems(result)).toEqual([]);
	});
