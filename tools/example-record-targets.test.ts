import { expect, test } from 'bun:test';
import { COMPARISONS } from '../examples/compare/comparisons.ts';
import { DEMOS } from '../examples/demos.ts';
import { LIVE_PRESETS, RECORD_GPUS, RECORD_PRESETS } from '../packages/cli/src/shader-record.js';
import { exampleTargets } from './example-record-targets.ts';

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
