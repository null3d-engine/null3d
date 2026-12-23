import { describe, expect, it } from 'bun:test';
import { SHADING_CUSTOM_FIRST } from '../generated/core';
import { PERMUTATION_CASTER } from '../generated/gpu';
import { BuildTimes, BuildVersions, longWaitWarning, MANY_VERSIONS } from './build-times';

describe('the warning for a long wait before the first frame', () => {
	it('names the slowest shaders by their longest build', () => {
		const times = new BuildTimes();
		for (const [template, ms] of [
			[128, 900],
			[129, 2400],
			[128, 2500],
			[3, 40],
			[130, 100],
		] as const)
			times.note(template, ms);
		const slowest = times.slowest((template) => `shader ${template}`);
		expect(slowest).toEqual(['shader 128 (2.5 s)', 'shader 129 (2.4 s)', 'shader 130 (0.1 s)']);
		const text = longWaitWarning(5200, 34, slowest);
		expect(text).toContain('waited 5.2 s for its 34 pipelines');
		expect(text).toContain('The slowest: shader 128 (2.5 s), shader 129 (2.4 s)');
	});

	it('stays silent for a short wait', () => {
		expect(longWaitWarning(2000, 34, [])).toBeUndefined();
	});
});

describe('the warning for a shader that is built many times', () => {
	const CUSTOM = SHADING_CUSTOM_FIRST;
	/** Notes a pipeline of `template` with one feature set, caster bit and vertex layout. */
	const note = (
		of: BuildVersions,
		template: number,
		features: number,
		caster: boolean,
		layout: number,
	) =>
		of.note(
			Uint32Array.of(
				9,
				template,
				features | (caster ? PERMUTATION_CASTER : 0),
				5,
				6,
				1,
				0,
				layout,
				0,
				0,
			),
			0,
		);
	const each = (of: BuildVersions, template: number) => {
		for (const features of [0, 1, 2])
			for (const caster of [false, true])
				for (const layout of [3, 7]) note(of, template, features, caster, layout);
	};
	const name = (template: number) => `shader ${template}`;

	it('counts the builds of a shader and what sets them apart, once', () => {
		const versions = new BuildVersions();
		each(versions, CUSTOM);
		each(versions, CUSTOM);
		note(versions, CUSTOM + 1, 0, false, 3);
		const [text, ...rest] = versions.warnings(name) ?? [];
		expect(rest).toEqual([]);
		expect(text).toContain(
			`builds the shader shader ${CUSTOM} 12 times, for 3 sets of features, 2 vertex layouts, 1 blend or depth state, 2 passes.`,
		);
		note(versions, CUSTOM, 0, false, 11);
		expect(versions.warnings(name) ?? []).toEqual([]);
	});

	it('stays silent below the limit, and for the shaders of the engine', () => {
		const versions = new BuildVersions();
		for (let layout = 1; layout < MANY_VERSIONS; layout++) note(versions, CUSTOM, 0, false, layout);
		for (let layout = 0; layout < 40; layout++) note(versions, 3, 0, false, layout);
		expect(versions.warnings(name)).toBeUndefined();
	});

	it('counts a WebGL2 program once for every vertex layout', () => {
		const versions = new BuildVersions(true);
		each(versions, CUSTOM);
		expect(versions.warnings(name)).toBeUndefined();
	});
});
