// The 8-bit path's estimate of the bounce light against HDR color's measure, in compatibility mode
// (D-499). A scene whose first verdict found the light negligible measures it again on the 8-bit
// path after a change: the estimate takes, for each texel, the largest light among the samples that
// HDR color's trace weighs, from the brightest display code with the tone curve undone and a
// margin. So it must never find the light negligible where HDR color's measure finds that it shows.
//
// Under ?bounce-counts=on, held frames that measure the light in HDR color then draw on the 8-bit
// path until one counts the estimate, and the held facts carry both counts. The test loads each
// scene and preset, and fails on any frame whose estimate answers negligible where the measure
// answers that the light shows. It reports the frames that it covers, and the ones that answer the
// other way, which keep HDR color with FXAA where MSAA would do: the price of the estimate.
//
// The short list runs in the suite. NULL3D_BOUNCE_ESTIMATE=all runs every compatibility mode scene
// of the manifest at High and Ultra, the presets whose bounce light draws, which takes hours on the
// software GPU, and a list of the short list's test names, joined by commas, runs those alone.

import { expect, test } from '@playwright/test';
import { NEGLIGIBLE_SHARE } from '../../packages/engine/src/quality/bounce-verdict.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { IMAGE_RUNS, manifestRun } from './manifest.ts';

/** The held facts' counts of the bounce light: -1 for a count that never came. */
interface Counts {
	hdr: number;
	estimate: number;
	texels: number;
}

const negligible = (counted: number, texels: number) => counted <= texels * NEGLIGIBLE_SHARE;

/** The scenes of the suite's run: the bounce room's variants, and scenes whose light is faint. */
const SHORT: readonly [string, string | undefined][] = [
	['bounce-bounce', 'pipelined'],
	['bounce-grid', 'pipelined'],
	['bounce-gloss-bounce', 'pipelined'],
	['vegetation-grass-shadow', 'pipelined'],
	['s1-cells-off', undefined],
];

/**
 * The pages of the short list that count both measures: the presets whose bounce light draws, on
 * a Mac's SwiftShader and on CI's. A page of these that counts nothing fails the check, so a round
 * that gives up, as one whose waits were shorter than a software GPU's pipeline builds did, cannot
 * pass it unseen.
 */
const COUNTED: Readonly<Record<string, readonly string[]>> = {
	'bounce-bounce': ['medium', 'high', 'ultra'],
	'vegetation-grass-shadow': ['high', 'ultra'],
	's1-cells-off': ['high', 'ultra'],
};

const chosen = process.env.NULL3D_BOUNCE_ESTIMATE;
const all = chosen === 'all';
const listed = SHORT.map(([name, mode]) => manifestRun(name, 'compat', mode as never));
const runs = all
	? IMAGE_RUNS.filter((run) => run.tier === 'compat' && run.mode?.name === 'pipelined')
	: chosen
		? listed.filter((run) => chosen.split(',').includes(run.test))
		: listed;
const presets = all || chosen ? ['high', 'ultra'] : ['low', 'medium', 'high', 'ultra'];

/**
 * The least time for one page, in milliseconds. A scene whose manifest entry gives the software GPU
 * longer has its own time.
 */
const PAGE_MS = 120_000;
/**
 * The grass's time in this check. On a CI runner's software GPU, with 4 cores, its pages at High
 * and Ultra draw the 8-bit path's MSAA frames that only this check's switch asks for, and one MSAA
 * pipeline build there took about 120 s while the frames waited for it: frames went on after it,
 * so the page was slow, not stuck, and 3 of 11 runs went past the manifest's 300 s. A Mac's real
 * GPU draws both grass pages of the check in 4.2 s.
 */
const GRASS_MS = 600_000;
const pageMs = (run: (typeof runs)[number]) =>
	run.test === 'vegetation-grass-shadow' ? GRASS_MS : Math.max(PAGE_MS, run.timeoutSeconds * 1000);

/** The page of a run at a preset, with the switch that counts both measures. */
function countedPath(path: string, preset: string): string {
	const at = /([?&])preset=[a-z]+/.test(path)
		? path.replace(/([?&])preset=[a-z]+/, `$1preset=${preset}`)
		: `${path}&preset=${preset}`;
	return `${at}&bounce-counts=on`;
}

test(`the 8-bit path's estimate never finds the bounce light negligible where HDR color's measure finds that it shows`, async ({
	page,
}) => {
	test.setTimeout(runs.reduce((sum, run) => sum + pageMs(run) + 10_000, 0) * presets.length);
	const covered: string[] = [];
	const missed: string[] = [];
	const price: string[] = [];
	const uncounted: string[] = [];
	const failed: string[] = [];
	for (const run of runs)
		for (const preset of presets) {
			const name = `${run.test} at ${preset}`;
			const result = await loadResult(page, countedPath(run.path, preset), pageMs(run));
			if (!result.ok) {
				failed.push(`${name}: ${failureText(result)}`);
				continue;
			}
			const counts = await page.evaluate(
				() =>
					(globalThis as { __null3dHeldFacts?: { bounceCounts?: Counts } }).__null3dHeldFacts
						?.bounceCounts,
			);
			if (!counts || counts.hdr < 0 || counts.estimate < 0) {
				// HDR color's count without the estimate's means the estimate's frames gave up.
				if ((counts && counts.hdr >= 0) || (!all && COUNTED[run.test]?.includes(preset)))
					failed.push(
						`${name}: counted HDR ${counts?.hdr ?? -1}, estimate ${counts?.estimate ?? -1}`,
					);
				else uncounted.push(name);
				continue;
			}
			const share = (counted: number) => (counted / counts.texels).toPrecision(3);
			const line = `${name}: HDR ${share(counts.hdr)}, estimate ${share(counts.estimate)} of ${counts.texels} texels`;
			covered.push(line);
			const hdrShows = !negligible(counts.hdr, counts.texels);
			const estimateShows = !negligible(counts.estimate, counts.texels);
			if (hdrShows && !estimateShows) missed.push(line);
			if (estimateShows && !hdrShows) price.push(line);
		}
	const scenes = new Set(covered.map((line) => line.split(' at ')[0])).size;
	console.log(
		[
			`the estimate covered ${covered.length} held frames of ${scenes} scenes; ${uncounted.length} pages counted no light`,
			...covered.map((line) => `  ${line}`),
			`shows on the 8-bit path but negligible in HDR color (${price.length}):`,
			...price.map((line) => `  ${line}`),
			`pages that counted no light (${uncounted.length}): ${uncounted.join('; ')}`,
		].join('\n'),
	);
	expect(failed).toEqual([]);
	expect(missed).toEqual([]);
	expect(covered.length).toBeGreaterThan(0);
});
