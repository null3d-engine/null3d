// Soft sun shadows in a live engine, on every GPU tier. A start draws from the list of pipelines
// that the last visit stored, so a visit whose last one had hard edges must still draw soft ones,
// and the reverse, with a sun that arrives after the listed builds are done. Each visit must leave
// a list that fits what it drew, so the next one starts fast. A sun that turns soft and hard again
// during play must reach the same pictures as a start of each kind.
import { expect, type Page, test } from '@playwright/test';
import { lateCodeOf, type PipelineList } from '../../packages/engine/src/gpu/early-builds.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface SwitchResult {
	error?: string;
	tier: string;
	frames: string[];
	list: PipelineList | null;
	failures: string[];
	warnings: string[];
}

const TIERS = [
	{ query: 'webgpu', tier: 'webgpu' },
	{ query: 'compat', tier: 'webgpu-compat' },
	{ query: 'webgl2', tier: 'webgl2' },
] as const;

/** The sun's angular size where the edges are soft. */
const SOFT = 0.02;
/** The levels by which a channel may differ, and the pixels that may differ by more. */
const CLOSE_LEVELS = 16;
const MOST_APART = 20;
/** The longest that one visit of the page may take. */
const PAGE_MS = 100_000;
/** The lighter preset and soft shadow sample count that the software GPU draws. */
const PRESET = SOFTWARE_GPU ? 'low' : 'high';
const SAMPLES = SOFTWARE_GPU ? 16 : 24;

/** The pixels that differ between two frames of one size. */
function apart(a: string, b: string): number {
	const [x, y] = [Buffer.from(a, 'base64'), Buffer.from(b, 'base64')];
	expect(x.length).toBe(y.length);
	let count = 0;
	for (let p = 0; p < x.length; p += 4)
		if ([0, 1, 2].some((c) => Math.abs((x[p + c] ?? 0) - (y[p + c] ?? 0)) > CLOSE_LEVELS)) count++;
	return count;
}

/** One visit of the page that draws each sun size in turn. */
async function visit(page: Page, query: string, sizes: readonly number[]): Promise<SwitchResult> {
	// A change of the fragment alone would not load the page again.
	await page.goto('about:blank');
	await page.goto(
		`soft-switch.html?gpu=${query}&preset=${PRESET}&samples=${SAMPLES}&still-camera=off#${sizes}`,
	);
	const result = await pageResult<SwitchResult>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	expect(result.warnings).toEqual([]);
	return result;
}

for (const { query, tier } of TIERS) {
	testInOwnBrowser(
		`a visit draws the sun's edges that it asks for, whatever the last one stored, on ${tier}`,
		async ({ page }) => {
			test.setTimeout(3 * PAGE_MS);
			const visits: { soft: boolean; frame: string }[] = [];
			for (const size of [SOFT, 0, SOFT]) {
				const result = await visit(page, query, [size]);
				expect(result.tier).toBe(tier);
				// The list that the visit leaves says which edges it built.
				expect(result.list?.commands.length ?? 0).toBeGreaterThan(0);
				expect(lateCodeOf(result.list ?? undefined) & 1).toBe(size > 0 ? 1 : 0);
				visits.push({ soft: size > 0, frame: result.frames[0] as string });
			}
			const fresh = visits.find(({ soft }) => soft)?.frame as string;
			const hard = visits.find(({ soft }) => !soft)?.frame as string;
			const edges = apart(fresh, hard);
			console.log(`soft edges on ${tier}: ${edges} pixels differ from hard ones`);
			expect(edges).toBeGreaterThan(MOST_APART * 10);
			for (const { soft, frame } of visits)
				expect(apart(frame, soft ? fresh : hard)).toBeLessThan(MOST_APART);
		},
	);

	testInOwnBrowser(`soft edges turn on and off during play on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_MS);
		const { frames } = await visit(page, query, [0, SOFT, 0]);
		const [soft] = (await visit(page, query, [SOFT])).frames as [string];
		const [hard, turnedOn, turnedOff] = frames as [string, string, string];
		expect(apart(hard, soft)).toBeGreaterThan(MOST_APART * 10);
		expect(apart(turnedOn, soft)).toBeLessThan(MOST_APART);
		expect(apart(turnedOff, hard)).toBeLessThan(MOST_APART);
	});
}
