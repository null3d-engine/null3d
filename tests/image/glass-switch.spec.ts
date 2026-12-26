// Glass made during play, on every GPU tier. In compatibility mode the engine starts on the 8-bit
// path for MSAA, and a material that lets light through moves it to HDR color with FXAA (D-499).
// The frames recorded in the restart make the glass's pipelines, among them the copy of the scene
// that the glass reads, and the thread that draws holds them until they are built, while the frame
// before stays on screen. So every capture across the change shows the wall alone or the wall
// through the glass, never the glass without what lies behind it.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface GlassSwitchResult {
	error?: string;
	tier: string;
	before: string;
	after: string;
	wall: number[];
	made: number;
	across: { frame: number; pixel: number[] }[];
	glass: number[];
	failures: string[];
}

/** The most that a channel of a capture may differ from the wall or the glass: the dithers. */
const MOST = 3;
/** The least that the glass must move a channel of the wall, so the two tell apart. */
const LEAST = 24;

const TIERS = [
	{ tier: 'webgpu', query: 'gpu=webgpu', before: 'msaa' },
	{ tier: 'webgpu-compat', query: 'gpu=compat', before: 'msaa', after: 'fxaa' },
	{ tier: 'webgl2', query: 'gpu=webgl2', before: 'msaa' },
] as const;

/** The largest difference of a channel between two pixels. */
const distance = (a: number[], b: number[]) =>
	Math.max(...a.map((value, c) => Math.abs(value - (b[c] ?? 0))));

for (const target of TIERS)
	test(`every frame across glass made during play shows what lies behind it on ${target.tier}`, async ({
		page,
	}) => {
		test.setTimeout(150_000);
		await page.goto(`glass-switch.html?${target.query}&preset=medium&aa=msaa`);
		const result = await pageResult<GlassSwitchResult>(page, 120_000);
		console.log(`glass switch on ${target.tier}: ${JSON.stringify(result)}`);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(target.tier);
		expect(result.before).toBe(target.before);
		expect(result.after).toBe('after' in target ? target.after : target.before);
		expect(distance(result.wall, result.glass)).toBeGreaterThanOrEqual(LEAST);
		const wrong = result.across.filter(
			({ pixel }) => distance(pixel, result.wall) > MOST && distance(pixel, result.glass) > MOST,
		);
		expect(wrong).toEqual([]);
		// The captures reached the glass, so the frames of the change were among them.
		expect(result.across.some(({ pixel }) => distance(pixel, result.glass) <= MOST)).toBe(true);
	});
