// The pages whose permutation words make the examples' shader list: every demo, and the null3D half
// of every comparison with three.js. A website ships both from that one list, so a page that the
// recording skips draws without the shaders it asks for. `tools/shader-permutations.ts` records
// them.
import { COMPARISONS } from '../examples/compare/comparisons.ts';
import { DEMOS, sketchPath } from '../examples/demos.ts';
import { sketchNameOf } from '../packages/cli/src/pipeline-lists.js';
import {
	LIVE_PRESETS,
	RECORD_PRESETS,
	type RecordTarget,
	recordSwitches,
} from '../packages/cli/src/shader-record.js';

/** The examples' shader list, from the repository root, which the website ships the demos with. */
export const EXAMPLES_WORD_LIST = 'examples/shader-permutations.txt';

/**
 * The showcases' first-frame pipeline lists, from the repository root, which the examples build
 * ships for first visits.
 */
export const EXAMPLES_PIPELINE_LIST = 'examples/pipeline-lists.json';

/**
 * The names that a build gives the sketches whose pipeline lists the examples ship: the showcase
 * scenes, which build the most pipelines. Every page of the build downloads the whole file, so the
 * small demos keep out of it.
 */
export const LISTED_SKETCHES: ReadonlySet<string> = new Set(
	DEMOS.filter(({ code }) => code?.startsWith('showcase/')).map((demo) =>
		sketchNameOf(sketchPath(demo)),
	),
);

/**
 * True when a recorded pipeline list belongs in the output file. A run of the whole demos list
 * keeps the showcases' lists alone; a run of named pages keeps every page that it recorded.
 */
export function keepsPipelineList(sketch: string, demosRun: boolean): boolean {
	return !demosRun || LISTED_SKETCHES.has(sketch);
}

/**
 * How a recording writes its pipeline lists. A run of the whole demos list rewrites the examples'
 * file with the showcases' lists. A run of named pages writes only when `--pipelines` names a
 * file, and joins the lists to the ones that the file holds. Otherwise it writes none, so a
 * recording of a project's own pages leaves the examples' file alone.
 */
export function pipelineListWrite(
	demosRun: boolean,
	namedOutput: boolean,
): 'replace' | 'join' | 'none' {
	return demosRun ? 'replace' : namedOutput ? 'join' : 'none';
}

/**
 * The message that stops a demos run from replacing the examples' pipeline list when it recorded
 * no showcase list, or undefined when the write may go ahead.
 */
export function pipelineListRefusal(
	write: 'replace' | 'join' | 'none',
	recorded: number,
	out: string,
): string | undefined {
	if (write !== 'replace' || recorded > 0) return undefined;
	return `the demos run recorded no pipeline list of a listed showcase, so ${out} is left as it is. Run the recording again where the showcases draw their first frame.`;
}

/**
 * The address a demo's recorded pages take, for a scene whose state changes what it draws and
 * whose own controls cannot reach that state. The island ships up to 18 skinned walkers, so its
 * recording asks for the highest count: a page that raises the count then asks for no word that
 * the recording missed.
 */
const RECORD_QUERY: Readonly<Record<string, string>> = { island: '&walkers=18' };

/** The address switches of one run, joined for a page's address. */
const query = (switches: Readonly<Record<string, string>>): string =>
	new URLSearchParams(switches).toString();

/**
 * Every demo of the examples page, held at each preset and live at every preset on each GPU path;
 * then the null3D half of every comparison, live at every preset on each path. A comparison runs
 * without its walkthrough at its held frame's count. A page can switch to any preset while it runs,
 * and a preset changes the bits that a material asks for, such as the shadows that it receives.
 */
export function exampleTargets(pageRoot: string): RecordTarget[] {
	const targets: RecordTarget[] = [];
	const held = recordSwitches(RECORD_PRESETS).map(query);
	const live = recordSwitches(LIVE_PRESETS).map(query);
	for (const demo of DEMOS) {
		const page = `${pageRoot}?demo=${demo.name}${RECORD_QUERY[demo.name] ?? ''}`;
		for (const switches of held)
			targets.push({ path: `${page}&hold=${demo.hold}&${switches}`, live: false });
		// A live page advances the scene, and a showcase scene also offers its controls, so the run
		// sweeps its HUD and moves through the scene, which reveals what a held frame may not show. It
		// runs at every preset, so a switch to one asks for that preset's words.
		for (const switches of live) targets.push({ path: `${page}&${switches}`, live: true });
	}
	for (const comparison of COMPARISONS)
		for (const switches of live)
			targets.push({
				path: `${pageRoot}?compare=${comparison.name}&engine=null3d&walkthrough=off&count=${comparison.hold.count}&${switches}`,
				live: true,
			});
	return targets;
}
