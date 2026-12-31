import { expect, test } from 'bun:test';
import { COMPARISONS } from '../examples/compare/comparisons.ts';
import { DEMOS } from '../examples/demos.ts';
import { readPipelineListFile, sketchNameOf } from '../packages/cli/src/pipeline-lists.js';
import { LIVE_PRESETS, RECORD_GPUS, RECORD_PRESETS } from '../packages/cli/src/shader-record.js';
import {
	EXAMPLES_PIPELINE_LIST,
	exampleTargets,
	keepsPipelineList,
	LISTED_SKETCHES,
	pipelineListRefusal,
	pipelineListWrite,
} from './example-record-targets.ts';

const targets = exampleTargets('/');
const params = targets.map((target) => ({
	live: target.live,
	query: new URLSearchParams(target.path.slice(target.path.indexOf('?') + 1)),
}));

test('the recording holds every demo at each preset on each GPU path, and live at each preset', () => {
	for (const demo of DEMOS)
		for (const gpu of RECORD_GPUS) {
			const pages = params.filter(
				({ query }) => query.get('demo') === demo.name && query.get('gpu') === gpu,
			);
			for (const preset of RECORD_PRESETS)
				expect(
					pages.some(({ live, query }) => !live && query.get('preset') === preset),
					`${demo.name} held at ${preset} on ${gpu}`,
				).toBe(true);
			for (const preset of LIVE_PRESETS)
				expect(
					pages.some(({ live, query }) => live && query.get('preset') === preset),
					`${demo.name} live at ${preset} on ${gpu}`,
				).toBe(true);
		}
});

// A website ships the comparisons from the examples' list too, so a word that only a comparison asks
// for must reach it: a material whose word the list lacks draws nothing.
test("the recording runs every comparison's null3D half at each preset on each GPU path", () => {
	for (const comparison of COMPARISONS)
		for (const gpu of RECORD_GPUS)
			for (const preset of LIVE_PRESETS)
				expect(
					params.some(
						({ live, query }) =>
							live &&
							query.get('compare') === comparison.name &&
							query.get('engine') === 'null3d' &&
							query.get('walkthrough') === 'off' &&
							query.get('gpu') === gpu &&
							query.get('preset') === preset,
					),
					`${comparison.name} at ${preset} on ${gpu}`,
				).toBe(true);
});

// Every page of the build downloads the whole file, so a small demo keeps out of it.
test('the shipped pipeline lists hold the showcases alone, by the names that the build gives them', () => {
	expect([...LISTED_SKETCHES].sort()).toEqual(
		['creek', 'island', 'skyway'].map((name) => sketchNameOf(`showcase/${name}/sketch.ts`)).sort(),
	);
});

// The build ships the file as it is, so an entry that no start can read only makes each page larger.
test('each shipped pipeline list belongs to a showcase and to conditions that a start can have', () => {
	for (const { sketch, conditions, list } of readPipelineListFile(EXAMPLES_PIPELINE_LIST).lists) {
		expect(LISTED_SKETCHES.has(sketch), sketch).toBe(true);
		const [tier, bits, preset, ...rest] = JSON.parse(conditions);
		expect(['webgpu', 'webgpu-compat', 'webgl2']).toContain(tier);
		expect(Number.isInteger(bits), conditions).toBe(true);
		expect(LIVE_PRESETS).toContain(preset);
		expect(rest).toEqual([]);
		expect(list.commands.length).toBeGreaterThan(0);
	}
});

// A recording of a project's own pages must not empty the examples' tracked file.
test('a recording of named pages keeps the examples pipeline list unless it names an output', () => {
	for (const sketch of LISTED_SKETCHES) expect(keepsPipelineList(sketch, true)).toBe(true);
	const own = sketchNameOf('spinning-cube/sketch.ts');
	expect(keepsPipelineList(own, true)).toBe(false);
	expect(keepsPipelineList(own, false)).toBe(true);
	expect(pipelineListWrite(true, false)).toBe('replace');
	expect(pipelineListWrite(true, true)).toBe('replace');
	expect(pipelineListWrite(false, true)).toBe('join');
	expect(pipelineListWrite(false, false)).toBe('none');
	// A demos run that recorded no showcase list refuses to empty the examples' file.
	expect(pipelineListRefusal('replace', 0, 'examples/pipeline-lists.json')).toContain(
		'left as it is',
	);
	expect(pipelineListRefusal('replace', 1, 'examples/pipeline-lists.json')).toBeUndefined();
	expect(pipelineListRefusal('join', 0, 'out.json')).toBeUndefined();
	expect(pipelineListRefusal('none', 0, 'out.json')).toBeUndefined();
});
