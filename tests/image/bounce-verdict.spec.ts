// The bounce light's verdict in compatibility mode at High (D-499). A held scene whose bounce light
// adds nothing goes back to MSAA in its second round, and a scene whose light shows keeps HDR color
// with FXAA. Every run of the same held frames reaches the same verdict, and the engine hands the GPU
// the same lists, as their digests show: the pixels may still differ within a test's bound of free
// pixel grouping, as the grass's do on an Apple GPU.

import { expect, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

/** The runs of each scene: enough that a verdict that hung on timing would differ in one. */
const RUNS = 3;

for (const [name, mode, expected] of [
	['s1-cells-off', undefined, 'msaa'],
	['vegetation-grass-shadow', 'pipelined', 'fxaa'],
	['bounce-bounce', 'pipelined', 'fxaa'],
] as const)
	test(`compatibility mode's held ${name} draws with ${expected} on every run`, async ({
		page,
	}) => {
		test.setTimeout(RUNS * 120_000);
		const run = manifestRun(name, 'compat', mode);
		const seen: string[] = [];
		for (let k = 0; k < RUNS; k++) {
			const result = await loadResult(page, run.path, 110_000);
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
