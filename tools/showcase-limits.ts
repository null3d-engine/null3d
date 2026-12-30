// Measures what each showcase demo takes of the quality presets' fixed limits, and writes the
// figures to `tools/showcase-limits.json`. A unit test (`tools/showcase-limits.test.ts`) judges the
// record against the limits, because no showcase page draws in CI.
//
// Usage, from the repository root, with the pages served by `bun run examples:preview`, which
// serves HTTPS on the port that NULL3D_PORT names, or on 5173:
//   bun tools/showcase-limits.ts [--demo creek] [--preset high] [--base <address>] [--page-root /]
//     [--survey [--seconds 20]]
// Without `--demo` and `--preset` it runs every showcase at Low, Medium and High, one page at a
// time, and keeps the highest figure of each cost. Each page waits for its scene to settle, flies
// the whole camera route once at the scene's opening hour, and opens again at night for the lamps.
//
// `--survey` opens every demo instead, for 20 seconds at its opening view, prints a line of JSON for
// each demo and preset and writes no record. It shows how much room a new limit must leave. Only a
// survey takes `--seconds`, since a record of a part of the route would hold figures that are too low.
//
// For each cost the record holds what the page took and what it asked for without the limit, so a
// cut scene shows how large the limit would have to be. It reads the page once a second after the
// scene settled. So it misses a peak while the scene loads, and one between two readings. An error in
// the console at any time ends the run without a figure, since a part of the scene can then be missing.
//
// The figures must not depend on the machine, so the tool fixes what would change them. Its canvas
// is the largest that the preset draws, at a pixel ratio of 1, whatever the window and the display.
// Compressed textures take BC formats, which a computer without ETC2 and ASTC draws with. It stops
// when the page draws another canvas, preset, render scale or format than that. It draws on the
// machine's GPU, or on the software GPU with `CI=1`.
import { writeFileSync } from 'node:fs';
import { DEMOS } from '../examples/demos.ts';
import { defaultEnvironment } from '../packages/cli/src/browser.js';
import { launchRepoBrowser } from '../tests/lib/chrome-for-testing.ts';
import { HTTP_PORT } from '../tests/lib/server.ts';
import {
	COSTS,
	type Costs,
	demoHash,
	LIMITED_PRESETS,
	type LimitedPreset,
	type LimitsRecord,
	RECORD_PATH,
	readRecord,
} from './lib/showcase-limits.ts';
import { highestOf, run, runSeconds } from './lib/showcase-run.ts';

/** How long the night page runs. Its lamps cast their shadows from the first frame. */
const NIGHT_SECONDS = 30;

const args = process.argv.slice(2);
const value = (name: string): string | undefined => {
	const at = args.indexOf(name);
	return at < 0 ? undefined : args[at + 1];
};
const base = value('--base') ?? `https://localhost:${HTTP_PORT}`;
const pageRoot = value('--page-root') ?? '/';
const survey = args.includes('--survey');
const seconds = runSeconds(value('--seconds'), survey);

/** The items that `--<name>` picks out of `all`, or all of them without the option. */
function picked<T extends string>(name: string, all: readonly T[]): readonly T[] {
	const wanted = value(`--${name}`);
	if (wanted === undefined) return all;
	const found = all.filter((item) => item === wanted);
	if (found.length === 0) throw new Error(`--${name} takes one of ${all.join(', ')}.`);
	return found;
}
const demos = survey ? DEMOS : DEMOS.filter((demo) => demo.group === 'Showcase');
const names = picked(
	'demo',
	demos.map((demo) => demo.name),
);
const presets = picked<LimitedPreset>('preset', LIMITED_PRESETS);

type Browser = Awaited<ReturnType<typeof launchRepoBrowser>>;

/** The highest figure of each cost over the route by the opening hour, and at night. */
async function measure(browser: Browser, name: string, preset: LimitedPreset): Promise<Costs> {
	const page = { name, preset, base, pageRoot };
	const day = await run(browser, { ...page, seconds });
	const night = await run(browser, { ...page, seconds: NIGHT_SECONDS, mood: 'Night' });
	return highestOf([day, night], preset);
}

const browser = await launchRepoBrowser(defaultEnvironment());
try {
	for (const name of survey ? names : [])
		for (const preset of presets) {
			// One demo that does not run must not end the survey of the others.
			const costs = await run(browser, { name, preset, seconds, base, pageRoot }).catch((error) =>
				String(error),
			);
			console.log(JSON.stringify({ name, preset, costs }));
		}
	for (const name of survey ? [] : names) {
		// The hash is read before the pages open, so a file that changes during a run fails the test.
		const files = demoHash(name);
		for (const preset of presets) {
			const costs = await measure(browser, name, preset);
			const record = readRecord();
			const last = record[name];
			// Figures of older files leave the record, so one preset alone cannot renew a demo's hash.
			const kept = last?.files === files ? last.presets : {};
			const next: LimitsRecord = {
				...record,
				[name]: { files, presets: { ...kept, [preset]: costs } },
			};
			writeFileSync(RECORD_PATH, `${JSON.stringify(next, null, '\t')}\n`);
			const figures = COSTS.map(
				(cost) =>
					`${cost} ${costs[cost].used}${costs[cost].cut ? ` (cut, asks for ${costs[cost].asked})` : ''}`,
			);
			console.log(`${name} at ${preset}: ${figures.join(', ')}`);
		}
	}
} finally {
	await browser.close();
}
