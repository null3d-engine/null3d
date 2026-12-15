// A material that opts out of the scene's reflection probes. The room's walls glow and there is no
// environment, so a chrome surface sees only the probe's light. With the default, the ball reflects
// the bright walls; with `probeReflections: false` it stays black. The chrome floor keeps the
// default in both runs, so each picture proves that the probe lights the same frame and that the
// ball's option alone changed. Two panes of dark glass at half opacity also opt out of the probes
// and decode RGBM light maps, one from its options and one through `set`. Those two flags share one
// float of a material's row with its blend, flat shading and fog flags. A pane that lost its blend
// flag would draw opaque, and one that gained the no-fog flag would skip the fog that covers part
// of it. So in every room, the panes with the two flags draw as panes with the default flags draw
// in the room with no probe, and those are brighter than panes that skip the fog. Panes that skip
// the fog show half of the wall behind them, so the panes blend.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Room {
	ball: number;
	floor: number;
	panes: [number, number];
	walls: [number, number];
}

interface ProbeRoom {
	error?: string;
	withProbe: Room;
	without: Room;
	disabled: Room;
	plain: Room;
	fogless: Room;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a material that opts out of reflection probes takes no probe light and keeps its blend, on ${gpu}`, async ({
		page,
	}) => {
		// The page starts an engine for each of its five rooms, which a software GPU draws slowly, so
		// the waits leave room for a slow machine.
		test.setTimeout(180_000);
		await page.goto(`probe-noreflect.html?gpu=${gpu}`);
		const result = await pageResult<ProbeRoom>(page, 120_000);
		expect(result.error).toBeUndefined();
		console.log(
			`probe opt-out on ${gpu}: ball ${result.withProbe.ball.toFixed(1)} with the probe, ${result.without.ball.toFixed(1)} without; floor ${result.withProbe.floor.toFixed(1)}`,
		);
		// Each room's panes, then their walls: with the probe, without it, with no probe, with the
		// default flags and skipping the fog.
		const rooms = [result.withProbe, result.without, result.disabled, result.plain, result.fogless];
		console.log(
			`glass panes on ${gpu}: ${rooms.map(({ panes, walls }) => `${panes.map((p) => p.toFixed(1)).join('/')} against walls ${walls.map((w) => w.toFixed(1)).join('/')}`).join('; ')}`,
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
		// The panes that skip the fog blend: half the fogged wall shows through each, where an opaque
		// pane would draw black.
		for (const k of [0, 1] as const) {
			const { panes, walls } = result.fogless;
			expect(walls[k]).toBeGreaterThan(60);
			expect(panes[k]).toBeGreaterThan(0.2 * walls[k]);
			expect(panes[k]).toBeLessThan(0.9 * walls[k]);
		}
		// The fog shows on the panes: a pane that gained the no-fog flag would draw darker.
		for (const k of [0, 1] as const)
			expect(result.plain.panes[k] - result.fogless.panes[k]).toBeGreaterThan(4);
		// The panes with the two flags, from the options or through set, draw as the panes that keep
		// the defaults in the room with no probe, in each room: they blend, take the fog and, with the
		// opt-out, take no probe light.
		for (const room of [result.withProbe, result.without, result.disabled])
			for (const k of [0, 1] as const)
				expect(Math.abs(room.panes[k] - result.plain.panes[k])).toBeLessThanOrEqual(1);
	});
