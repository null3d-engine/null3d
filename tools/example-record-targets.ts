// The pages whose permutation words make the examples' shader list: every demo, and the null3D half
// of every comparison with three.js. A website ships both from that one list, so a page that the
// recording skips draws without the shaders it asks for. `tools/shader-permutations.ts` records
// them.
import { COMPARISONS } from '../examples/compare/comparisons.ts';
import { DEMOS } from '../examples/demos.ts';
import {
	LIVE_PRESETS,
	RECORD_GPUS,
	RECORD_PRESETS,
	type RecordTarget,
} from '../packages/cli/src/shader-record.js';

/** The examples' shader list, from the repository root, which the website ships the demos with. */
export const EXAMPLES_WORD_LIST = 'examples/shader-permutations.txt';

/**
 * The address a demo's recorded pages take, for a scene whose state changes what it draws and
 * whose own controls cannot reach that state. The island ships up to 18 skinned walkers, so its
 * recording asks for the highest count: a page that raises the count then asks for no word that
 * the recording missed.
 */
const RECORD_QUERY: Readonly<Record<string, string>> = { island: '&walkers=18' };

/**
 * Every demo of the examples page, held at each preset and live at every preset on each GPU path;
 * then the null3D half of every comparison, live at every preset on each path. A comparison runs
 * without its walkthrough at its held frame's count. A page can switch to any preset while it runs,
 * and a preset changes the bits that a material asks for, such as the shadows that it receives.
 */
export function exampleTargets(pageRoot: string): RecordTarget[] {
	const targets: RecordTarget[] = [];
	for (const demo of DEMOS) {
		const query = RECORD_QUERY[demo.name] ?? '';
		for (const gpu of RECORD_GPUS) {
			for (const preset of RECORD_PRESETS)
				targets.push({
					path: `${pageRoot}?demo=${demo.name}&hold=${demo.hold}&gpu=${gpu}&preset=${preset}${query}`,
					live: false,
				});
			// A live page advances the scene, and a showcase scene also offers its controls, so the
			// run sweeps its HUD and moves through the scene, which reveals what a held frame may not
			// show. It runs at every preset, so a switch to one asks for that preset's words.
			for (const preset of LIVE_PRESETS)
				targets.push({
					path: `${pageRoot}?demo=${demo.name}&gpu=${gpu}&preset=${preset}${query}`,
					live: true,
				});
		}
	}
	for (const comparison of COMPARISONS)
		for (const gpu of RECORD_GPUS)
			for (const preset of LIVE_PRESETS)
				targets.push({
					path: `${pageRoot}?compare=${comparison.name}&engine=null3d&walkthrough=off&count=${comparison.hold.count}&gpu=${gpu}&preset=${preset}`,
					live: true,
				});
	return targets;
}
