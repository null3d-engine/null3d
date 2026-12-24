// The bounce light's verdict in compatibility mode at High (D-499). A held scene whose bounce light
// adds nothing goes back to MSAA in its second round, and a scene whose light shows keeps HDR color
// with FXAA. Every run of the same held frames reaches the same verdict, and the engine hands the GPU
// the same lists, as their digests show: the pixels may still differ within a test's bound of free
// pixel grouping, as the grass's do on an Apple GPU.
//
// The dark blue room is the bounce room lit only by a pure blue glowing panel (`?saturated=` in the
// bounce sketch). Its bounce light's luminance is a fourteenth of its blue. At a panel of 0.002 the
// blue moves the picture, so the room keeps FXAA, where a measure of luminance would find it
// negligible: on a Mac with an Apple GPU the verdict turned to FXAA between panels of 0.00024 and
// 0.00098, so a luminance measure would turn only past 0.0034. At 0.0001 the room goes back to
// MSAA, so the measure does not count every texel.

import { expect, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

/** The runs of each scene: enough that a verdict that hung on timing would differ in one. */
const RUNS = 3;

for (const [name, mode, expected, panel] of [
	['s1-cells-off', undefined, 'msaa', undefined],
	['vegetation-grass-shadow', 'pipelined', 'fxaa', undefined],
	['bounce-bounce', 'pipelined', 'fxaa', undefined],
	['bounce-bounce', 'pipelined', 'fxaa', 0.002],
	['bounce-bounce', 'pipelined', 'msaa', 0.0001],
] as const)
	test(`compatibility mode's held ${name}${panel === undefined ? '' : ` in the dark blue room at ${panel}`} draws with ${expected} on every run`, async ({
		page,
	}) => {
		test.setTimeout(RUNS * 120_000);
		const run = manifestRun(name, 'compat', mode);
		const path =
			panel === undefined
				? run.path
				: run.path.replace('%3Fbounce', `%3Fbounce%26saturated%3D${panel}`);
		expect(path).not.toBe(panel === undefined ? '' : run.path);
		const seen: string[] = [];
		for (let k = 0; k < RUNS; k++) {
			const result = await loadResult(page, path, 110_000);
			expect(result.ok ? [] : [failureText(result)]).toEqual([]);
			const facts = await page.evaluate(
				() =>
					(globalThis as { __null3dHeldFacts?: { antialias?: string; digests?: string[] } })
						.__null3dHeldFacts,
			);
			expect(facts?.digests?.length ?? 0).toBeGreaterThan(0);
			seen.push(`${facts?.antialias} ${(facts?.digests ?? []).join(',')}`);
		}
		expect(seen[0]?.split(' ')[0]).toBe(expected);
		expect(new Set(seen).size).toBe(1);
	});
