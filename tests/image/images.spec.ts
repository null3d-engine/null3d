// Runs the image test manifest in Chrome: each test on each of its GPU tiers, in each of its thread
// modes, against the references of the environment that the Playwright project names. CI's software
// GPU draws the share of them that tests/lib/picture-plan.ts picks, and a real GPU all of them.
// The tests run in parallel, so CI can split them into shards. A missing or different image fails its
// test and is saved as a candidate for bun run images:review. NULL3D_SWITCHES gives every page more
// switches, such as prepass=on, and the images must still match the usual references.
import { expect, type Page, test } from '@playwright/test';
import { readSwitches } from '../../bench/lib/parity.ts';
import { defaultEnvironment } from '../../packages/cli/src/browser.js';
import { watchConsole } from '../../packages/cli/src/page.js';
import { recordedWords } from '../../packages/cli/src/shader-words.js';
import { lostDraws } from '../lib/browser-test.js';
import {
	clearCandidate,
	drawsIn,
	environmentNamed,
	type ImageRun,
	imageProblems,
	reportProblems,
	runIn,
	runWordList,
	tiersOf,
	unlistedWordProblems,
} from '../lib/images.ts';
import { lostDrawProblems } from '../lib/lost-draws.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText, type ItemResult } from '../lib/runs.ts';
import { IMAGE_RUNS, IMAGE_TESTS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

/** Time to open each page, besides the time its image may take. */
const LOAD_SECONDS = 10;

/** The time that a test of these runs needs, in milliseconds. */
const timeoutOf = (runs: readonly ImageRun[]) =>
	runs.reduce((sum, run) => sum + run.timeoutSeconds + LOAD_SECONDS, 0) * 1000;

/**
 * Opens the page of each run in turn, as the environment draws it, and returns what is wrong with
 * their images, each problem with the mode or tier of its run. The runs of a test on a tier share one candidate, so an earlier
 * run's goes before any runs.
 */
async function runProblems(
	page: Page,
	runs: readonly ImageRun[],
	environment: string,
): Promise<string[]> {
	const place = { environment: environmentNamed(environment) };
	const { errors: pageErrors } = watchConsole(page);
	for (const run of runs) clearCandidate(run, place);
	const results = new Map<string, ItemResult>();
	const problems: string[] = [];
	for (const run of runs) {
		const drawn = runIn(run, place.environment);
		const result = await loadResult(page, drawn.path, run.timeoutSeconds * 1000);
		results.set(run.id, result);
		const first = run.sameAs === undefined ? undefined : results.get(run.sameAs);
		// A picture that lacks a draw is no candidate for a reference, so nothing compares or saves it.
		const lost = lostDrawProblems(lostDraws.take(page));
		const found = !result.ok
			? [failureText(result), ...lost]
			: lost.length > 0
				? lost
				: [
						...imageProblems(drawn, result, place, first?.ok ? first : undefined),
						...(await wordProblems(page, run)),
					];
		const where = run.mode?.name ?? run.tier;
		for (const problem of [...found, ...reportProblems(pageErrors.splice(0), run.reports)])
			problems.push(`${where}: ${problem}`);
	}
	return problems;
}

/**
 * The words that a run's page asked for and its shader list lacks, for a run that names a list. The
 * page publishes its words once its held frame has drawn.
 */
async function wordProblems(page: Page, run: ImageRun): Promise<string[]> {
	if (run.wordList === undefined) return [];
	return unlistedWordProblems(run.wordList, await recordedWords(page), runWordList(run.wordList));
}

/** The switches that NULL3D_SWITCHES adds to every page, or none. */
const extraSwitches =
	process.env.NULL3D_SWITCHES && readSwitches(process.env.NULL3D_SWITCHES, 'NULL3D_SWITCHES');

/** The names of those switches, which the software GPU's own switches give way to. */
const extraNames = new Set(new URLSearchParams(extraSwitches || '').keys());

/** A run with the switches of NULL3D_SWITCHES after its own, in place of SwiftShader's of the same name. */
const withExtraSwitches = (run: ImageRun): ImageRun =>
	extraSwitches
		? {
				...run,
				path: `${run.path}&${extraSwitches}`,
				swiftShaderSwitches: run.swiftShaderSwitches?.filter(
					(entry) => !extraNames.has(entry.split('=')[0] as string),
				),
			}
		: run;

/** The environment that draws this file's tests: the main Playwright project's. */
const environment = defaultEnvironment();

for (const imageTest of IMAGE_TESTS)
	for (const tier of tiersOf(imageTest)) {
		const runs = IMAGE_RUNS.filter(
			(run) => run.test === imageTest.name && run.tier === tier && drawsIn(run, environment),
		).map(withExtraSwitches);
		if (runs.length === 0) continue;
		test(`${imageTest.name} on ${tier}`, async ({ page }, testInfo) => {
			test.setTimeout(timeoutOf(runs));
			expect(await runProblems(page, runs, testInfo.project.name)).toEqual([]);
		});
	}

// Without background compiles, as on a Pixel 9 or on CI's software GPU, WebGL2 compiles programs
// in a queue between frames. A Mac compiles in the background and never takes that path, so these
// tests take it with ?compile=wait, in every thread mode, and must draw the usual references.
for (const name of ['scene', 'skinning', 'custom-textures', 'row-values', 'fog-volume-8-bit']) {
	const queueRuns = IMAGE_RUNS.filter((run) => run.test === name && run.tier === 'webgl2').map(
		(run) => withExtraSwitches({ ...run, path: `${run.path}&compile=wait` }),
	);
	test(`${name} on webgl2 with ?compile=wait`, async ({ page }, testInfo) => {
		test.setTimeout(timeoutOf(queueRuns));
		expect(queueRuns.length).toBeGreaterThan(0);
		expect(await runProblems(page, queueRuns, testInfo.project.name)).toEqual([]);
	});
}

// Hold mode waits until the thread that draws holds every texture image. Where the threads wake
// each other with messages, as in a browser without Atomics.waitAsync, that thread's wake messages
// end the wait, and every threaded mode draws the same image.
const textureRuns = IMAGE_RUNS.filter(
	(run) => run.test === 'textures' && run.tier === 'webgl2' && run.mode?.build === 'threaded',
).map((run) => withExtraSwitches({ ...run, path: `${run.path}&wake=message` }));
test('textures on webgl2 with ?wake=message', async ({ page }, testInfo) => {
	test.setTimeout(timeoutOf(textureRuns));
	expect(await runProblems(page, textureRuns, testInfo.project.name)).toEqual([]);
});
