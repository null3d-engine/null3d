// The addresses of the demos' code that the "View code" links give, and the minimum frame rate that
// the demos ask for.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { DEMOS } from '../../examples/demos.ts';
import { codePath, REPOSITORY_URL, sourceUrl } from '../../examples/lib/source.ts';
import { maxTargetFps } from '../../packages/engine/src/quality/target.ts';

describe("a demo's code address", () => {
	test('is the sketch file of a demo that is one file', () => {
		expect(sourceUrl({ name: 'instances' })).toBe(
			'https://github.com/null3d-engine/null3d/blob/main/examples/instances/sketch.ts',
		);
	});

	test('is the folder of a demo of several files', () => {
		expect(sourceUrl({ name: 'city', code: 'showcase/city/' })).toBe(
			'https://github.com/null3d-engine/null3d/tree/main/examples/showcase/city/',
		);
	});

	test('names the branch or tag that it is given', () => {
		expect(sourceUrl({ name: 'instances' }, 'v0.1.0')).toBe(
			'https://github.com/null3d-engine/null3d/blob/v0.1.0/examples/instances/sketch.ts',
		);
		expect(sourceUrl({ name: 'battle', code: 'compare/battle/' }, 'v0.1.0')).toBe(
			'https://github.com/null3d-engine/null3d/tree/v0.1.0/examples/compare/battle/',
		);
	});

	test('comes from the repository that the root package.json names', () => {
		const manifest = JSON.parse(
			readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
		) as { repository: { url: string } };
		expect(manifest.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')).toBe(
			REPOSITORY_URL,
		);
	});

	test('names a file or a folder in this checkout for every demo', () => {
		const examples = new URL('../../examples/', import.meta.url);
		for (const demo of DEMOS) {
			const path = codePath(demo);
			expect(existsSync(new URL(path, examples)), path).toBe(true);
		}
	});
});

describe("a demo's minimum frame rate", () => {
	test("is the engine's own 60 in Creek and Island, which set none", () => {
		const cinematic = DEMOS.filter((demo) => demo.name === 'creek' || demo.name === 'island');
		expect(cinematic).toHaveLength(2);
		for (const { name, targetFps } of cinematic) {
			expect(maxTargetFps(targetFps, undefined), name).toBe(60);
		}
	});

	test("reaches the engine as the demo's list gives it, with no other rate in its place", () => {
		const run = readFileSync(new URL('../../examples/lib/run.ts', import.meta.url), 'utf8');
		expect(run.match(/targetFps.*/g)).toEqual(['targetFps: demo.targetFps,']);
	});
});
