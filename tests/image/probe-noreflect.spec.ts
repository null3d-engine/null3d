// A material that opts out of the scene's reflection probes. The room's walls glow and there is no
// environment, so a chrome surface sees only the probe's light. With the default, the ball reflects
// the bright walls; with `probeReflections: false` it stays black. The chrome floor keeps the
// default in both runs, so each picture proves that the probe lights the same frame and that the
// ball's option alone changed.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface ProbeRoom {
	error?: string;
	withProbe: { ball: number; floor: number };
	without: { ball: number; floor: number };
	disabled: { ball: number; floor: number };
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a material that opts out of reflection probes takes no probe light, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.goto(`probe-noreflect.html?gpu=${gpu}`);
		const result = await pageResult<ProbeRoom>(page, 60_000);
		expect(result.error).toBeUndefined();
		console.log(
			`probe opt-out on ${gpu}: ball ${result.withProbe.ball.toFixed(1)} with the probe, ${result.without.ball.toFixed(1)} without; floor ${result.withProbe.floor.toFixed(1)}`,
		);
		// The probe lights the room in both runs, which the floor shows.
		expect.soft(result.withProbe.floor).toBeGreaterThan(30);
		expect.soft(result.without.floor).toBeGreaterThan(30);
		// The ball reflects the glowing walls, and its opt-out leaves it dark.
		expect(result.withProbe.ball).toBeGreaterThan(60);
		expect(result.without.ball).toBeLessThan(12);
		// The same frame with no probe at all is dark on both surfaces.
		expect(result.disabled.ball).toBeLessThan(12);
		expect(result.disabled.floor).toBeLessThan(12);
	});
