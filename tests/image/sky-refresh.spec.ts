// A sun that moves refreshes the sky's environment within a fixed number of frames, and no frame
// draws a half-made map or steps to the new one. The sky refresh sketch moves the sun from high in
// the sky to low behind the camera, and counts the frames since the move in squares that each
// capture shows. The engine core runs one stage of the map a frame, from the move's frame on: the
// sky into the chain a face at a time, the filtered levels a few faces at a time, and last the
// hand-over of the new levels. So the mirror sphere's reflection and the rough sphere's diffuse
// light keep the old sky's light through the hand-over's frame. Then each frame blends both an
// even share of the way, so they reach the new sky's light a fill's stages after the hand-over,
// and no frame between shows a large part of the change. On every GPU tier, with the drawing held to 20 frames a second so back-to-back
// captures miss few frames.
import { expect, test } from '@playwright/test';
import { SKY_MAP } from '../../packages/engine/src/scene/builtin-environments.ts';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	since: number;
	mirror: number[];
	rough: number[];
}

/** The frames from the move to the hand-over's frame, and the blend's steps after it. */
const STAGES = SKY_MAP.stages;
const HAND_OVER = STAGES - 1;
/** The count that the sketch's squares stop at. */
const LAST = 63;
/** How far a color may stray from the old or the new sky's, in levels of 255. */
const NEAR = 4;
/** How far the old and the new sky's colors must lie apart, in levels of 255. */
const APART = 20;
/**
 * The most of the whole change that one frame of the blend may show. The blend moves the light an
 * even share a frame, and the screen's tone curve makes some frames' share larger on screen, up to
 * about a sixth of the whole on a Mac; a map that swapped in at once would show all of it.
 */
const MOST_IN_A_FRAME = 0.25;
const TIERS = { webgpu: 'webgpu', compat: 'webgpu-compat', webgl2: 'webgl2' } as const;

/** The largest difference between two colors' channels. */
const distance = (a: number[], b: number[]) =>
	Math.max(...a.map((value, c) => Math.abs(value - (b[c] as number))));

for (const gpu of Object.keys(TIERS) as (keyof typeof TIERS)[])
	test(`a sun move blends the sky's light in over ${STAGES} frames after its refresh on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(90_000);
		await page.goto(`sky-refresh.html?gpu=${gpu}&fps=20`);
		const result = await pageResult<{ error?: string; tier: string; frames: Frame[] }>(
			page,
			60_000,
		);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe(TIERS[gpu]);
		const before = result.frames.filter((frame) => frame.since < 0);
		const after = result.frames.filter((frame) => frame.since >= 0);
		const old = before.at(-1) as Frame;
		const last = after.at(-1) as Frame;
		const report = result.frames
			.map((f) => `${f.since}: ${f.mirror.map(Math.round)} ${f.rough.map(Math.round)}`)
			.join('; ');
		expect(last?.since, report).toBe(LAST);
		expect(distance(old.mirror, last.mirror), report).toBeGreaterThan(APART);
		expect(distance(old.rough, last.rough), report).toBeGreaterThan(APART);
		// Captures fall before the hand-over, inside the blend, and after it.
		expect(
			after.some((frame) => frame.since <= HAND_OVER),
			report,
		).toBe(true);
		expect(
			after.some((frame) => frame.since > HAND_OVER + 2 && frame.since < HAND_OVER + STAGES - 2),
			report,
		).toBe(true);
		// The old light through the hand-over's frame, and the new light once the blend has ended.
		for (const frame of after) {
			const target =
				frame.since <= HAND_OVER ? old : frame.since >= HAND_OVER + STAGES ? last : undefined;
			if (!target) continue;
			expect(
				distance(frame.mirror, target.mirror),
				`${frame.since}: ${report}`,
			).toBeLessThanOrEqual(NEAR);
			expect(distance(frame.rough, target.rough), `${frame.since}: ${report}`).toBeLessThanOrEqual(
				NEAR,
			);
		}
		// No frame of the blend steps: each moves the spheres by a small part of the whole change,
		// per frame since the capture before it.
		const blend = after.filter(
			(frame) => frame.since >= HAND_OVER && frame.since <= HAND_OVER + STAGES,
		);
		for (const [k, frame] of blend.entries()) {
			const prior = blend[k - 1];
			if (!prior) continue;
			const frames = frame.since - prior.since;
			for (const sphere of ['mirror', 'rough'] as const)
				expect(
					distance(frame[sphere], prior[sphere]) / frames,
					`${sphere} at ${frame.since}: ${report}`,
				).toBeLessThanOrEqual(MOST_IN_A_FRAME * distance(old[sphere], last[sphere]));
		}
	});
