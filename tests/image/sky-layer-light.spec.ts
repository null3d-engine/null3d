// A sky layer reaches both places that a sky is seen: the texels of the sky's environment map, which
// the mirror sphere reflects, and the diffuse light that the map gives the scene, which lights the
// rough sphere. The sky layer light sketch draws both spheres under a sky with no light of its own,
// installs a green layer, and later removes it. This test reads the spheres' colors in every capture
// and checks that each shows the layer, that each loses it, and that neither shows it while the
// other does not beyond the frames that the copy's wait on the light allows. A failure prints the
// start's preset and path, what the sketch drew with, and every capture of both places and the sky.
import { expect, test } from '@playwright/test';
import { pageResultWhileProgressing } from '../lib/page-result.ts';

interface Capture {
	stretch: number;
	frame: number;
	mirror: number[];
	rough: number[];
	engineFrame: number;
	sky: number[];
}

/** The stretch of the captures with no layer, with one, and after it was removed. */
const [BEFORE, WITH, AFTER] = [0, 1, 2];
/** The change of a color that counts as the layer's, in levels of 255. */
const CHANGE = 15;
/**
 * The frames that the diffuse light may reach the scene before the map's levels do. The copy of
 * the levels waits for the light's read, so the levels publish with the light or after it. A read
 * later than that wait publishes the levels without the light, so the check below allows the light
 * to cross one frame after them.
 */
const LEAD = 3;
/** How far the captures at the end of a stretch must agree, in levels of 255. */
const STEADY = 3;
/**
 * The run fails when its page notes no new step for this long. The page notes a step at its first
 * frame and after each capture. CI's software GPU runs the page several times slower than a
 * desktop, so a wait on each step leaves a slow machine room and still fails a stuck page.
 */
const STALL_MS = 30_000;
/** The most time the run may take in all. */
const RUN_LIMIT_MS = 4 * 60_000;
const TIERS = { webgpu: 'webgpu', compat: 'webgpu-compat', webgl2: 'webgl2' } as const;

/** How green a color is: the green above the mean of red and blue, in levels of 255. */
const green = (color: number[]) =>
	(color[1] as number) - ((color[0] as number) + (color[2] as number)) / 2;

/** The mean of a stretch's last few captures of `place`. */
function settled(frames: Capture[], stretch: number, place: 'mirror' | 'rough'): number[] {
	const inStretch = frames.filter((frame) => frame.stretch === stretch);
	const last = inStretch.slice(-4);
	return [0, 1, 2].map(
		(c) => last.reduce((sum, frame) => sum + (frame[place][c] as number), 0) / last.length,
	);
}

/** The frame of a stretch at which `place` has taken half of its change from `before` to `after`. */
function crossing(
	frames: Capture[],
	place: 'mirror' | 'rough',
	before: number,
	after: number,
): number {
	const half = (before + after) / 2;
	const inStretch = frames.filter((frame) => frame.stretch === WITH);
	const found = inStretch.find(
		(frame) => Math.abs(green(frame[place]) - before) >= Math.abs(half - before),
	);
	return found?.frame ?? -1;
}

for (const gpu of Object.keys(TIERS) as (keyof typeof TIERS)[])
	test(`a sky layer reaches the reflections and the light on ${gpu}`, async ({ page }) => {
		test.setTimeout(RUN_LIMIT_MS);
		await page.goto(`sky-layer-light.html?gpu=${gpu}&fps=20`);
		const result = await pageResultWhileProgressing<{
			error?: string;
			tier: string;
			frames: Capture[];
			stretches: { stretch: number; captures: number; settled: boolean }[];
			start: Record<string, unknown>;
			states: string[];
		}>(page, STALL_MS);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe(TIERS[gpu]);
		const { frames } = result;
		// Every capture of a stretch: its number, the engine's frame, each place's green and the
		// sky's color, so a failure shows whether frames moved and whether the layer drew at all.
		const rgb = (color: number[]) => color.map((c) => c.toFixed(0)).join(',');
		const report = (stretch: number) =>
			`stretch ${stretch}: ${frames
				.filter((frame) => frame.stretch === stretch)
				.map(
					(frame) =>
						`${frame.frame}@${frame.engineFrame} mirror ${green(frame.mirror).toFixed(1)} rough ${green(frame.rough).toFixed(1)} sky ${rgb(frame.sky)}`,
				)
				.join('; ')}`;
		const detail = [
			`start ${JSON.stringify(result.start)}`,
			...result.states,
			report(BEFORE),
			report(WITH),
			report(AFTER),
		].join('\n');
		// Each stretch ends once both places have taken its change and hold still, or at the page's
		// limit, so a stretch that never settled names itself before any color check.
		for (const stretch of result.stretches)
			expect(
				stretch.settled,
				`stretch ${stretch.stretch} did not settle: after ${stretch.captures} captures the mirror or the rough sphere had not moved from the stretch before, or still changed\n${detail}`,
			).toBe(true);
		const places = ['mirror', 'rough'] as const;
		const greens: Record<(typeof places)[number], [number, number, number]> = {
			mirror: [0, 0, 0],
			rough: [0, 0, 0],
		};
		for (const place of places) {
			const before = green(settled(frames, BEFORE, place));
			const withLayer = green(settled(frames, WITH, place));
			const after = green(settled(frames, AFTER, place));
			greens[place] = [before, withLayer, after];
			const text = `${place}\n${detail}`;
			// The layer's green shows, and it goes again: both places take it and lose it.
			expect(withLayer - before, text).toBeGreaterThan(CHANGE);
			expect(Math.abs(after - before), text).toBeLessThanOrEqual(STEADY);
			// The stretch settles, so the captures at its end are the settled light.
			const lastTwo = frames.filter((frame) => frame.stretch === WITH).slice(-2);
			for (const frame of lastTwo)
				expect(Math.abs(green(frame[place]) - withLayer), text).toBeLessThanOrEqual(STEADY);
		}
		// The figures of every run, which a passing test otherwise discards: the settled green of
		// each place before the layer, with it, and after it was removed.
		console.log(
			`sky layer light on ${gpu}: ${places
				.map((place) => `${place} ${greens[place].map((value) => value.toFixed(1)).join(' ')}`)
				.join(', ')}`,
		);
		// The light follows the map's own texels, so it reaches the scene with them or up to a few
		// frames before them. A read later than the copy's wait publishes the levels without the
		// light, so the checks below allow the light to cross one frame after them.
		const crossed = {
			mirror: crossing(frames, 'mirror', greens.mirror[0], greens.mirror[1]),
			rough: crossing(frames, 'rough', greens.rough[0], greens.rough[1]),
		};
		expect(crossed.mirror, `${JSON.stringify(greens)}\n${detail}`).toBeGreaterThanOrEqual(0);
		expect(crossed.rough, `${JSON.stringify(greens)}\n${detail}`).toBeGreaterThanOrEqual(0);
		expect(crossed.rough, `${JSON.stringify(crossed)}\n${detail}`).toBeLessThanOrEqual(
			crossed.mirror + 1,
		);
		expect(crossed.mirror, `${JSON.stringify(crossed)}\n${detail}`).toBeLessThanOrEqual(
			crossed.rough + LEAD,
		);
	});
