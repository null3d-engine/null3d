import { describe, expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
	addonImportProblems,
	exampleImportProblem,
	importProblem,
	PUBLIC_ENTRIES,
	packageFolders,
	packageImportProblem,
} from './addon-imports.ts';
import { fixture } from './fixture.ts';

const ENGINE = '/repo/packages/engine';
const EXAMPLES = '/repo/examples';

describe('importProblem', () => {
	test('allows the public entry points and other packages', () => {
		for (const specifier of [
			'@null3d/engine',
			'@null3d/engine/version',
			'@null3d/engine/stats',
			'@null3d/engine/math',
			'@null3d/engine/math/vec3',
			'@null3d/engine/math/quat',
			'@null3d/engine/math/mat4',
			'@null3d/engine/math/math',
			'@null3d/engine/host/services/audio',
			'@null3d/engine/host/services/blob',
			'@null3d/engine/host/services/clone',
			'@null3d/engine/host/services/canvas2d',
			'@null3d/engine/host/services/images',
			'@null3d/engine/host/services/device',
			'@null3d/engine/host/services/log',
			'@null3d/engine/host/services/network',
			'@null3d/engine/host/services/streams',
			'@null3d/engine/host/services/wasm',
			'@null3d/engine/host/services/text',
			'@null3d/engine/host/services/timers',
			'@null3d/engine/host/services/url',
			'@null3d/controls',
			'three',
			'./local.ts',
		]) {
			expect(
				importProblem('/repo/packages/terrain/src/index.ts', specifier, ENGINE),
			).toBeUndefined();
		}
	});

	test('refuses every other engine entry point', () => {
		for (const specifier of [
			'@null3d/engine/internal',
			'@null3d/engine/early-core',
			'@null3d/engine/wasm/core.wasm',
			'@null3d/engine/math/create-math',
			'@null3d/engine/math/namespaces/quat',
			'@null3d/engine/host/services/',
			'@null3d/engine/host/services/timers.native',
			'@null3d/engine/host/services/text.native',
			'@null3d/engine/host/services/foo/bar',
			'@null3d/engine/host/services/../internal',
		]) {
			expect(importProblem('/repo/examples/demo/sketch.ts', specifier, ENGINE)).toContain(
				'not a public entry point',
			);
		}
	});

	test("refuses a relative path into the engine's source, but not a sibling package with a longer name", () => {
		const file = '/repo/packages/particles/src/index.ts';
		expect(importProblem(file, '../../engine/src/scene/scene.ts', ENGINE)).toContain(
			"engine's source",
		);
		expect(importProblem(file, '../../engine-extras/src/x.ts', ENGINE)).toBeUndefined();
	});
});

describe('exampleImportProblem', () => {
	test('refuses an import from a package into the examples', () => {
		expect(
			exampleImportProblem(
				'/repo/packages/terrain/src/index.ts',
				'../../../examples/addons/traffic-lanes/index.ts',
				EXAMPLES,
			),
		).toContain('which no package may depend on');
	});

	test('allows another package and a file outside the examples', () => {
		for (const specifier of [
			'@null3d/engine',
			'@null3d/controls',
			'../../geometry/src/index.ts',
			'./local.ts',
		]) {
			expect(
				exampleImportProblem('/repo/packages/terrain/src/index.ts', specifier, EXAMPLES),
			).toBeUndefined();
		}
	});
});

describe('packageImportProblem', () => {
	/** A small repository: three add-ons, the engine and one add-on with a wildcard export. */
	function packages(): { at: (path: string) => string; map: ReturnType<typeof packageFolders> } {
		const root = fixture({
			'packages/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				exports: { '.': './src/index.ts', './stats': './src/stats.ts' },
			}),
			'packages/forest/package.json': JSON.stringify({
				name: '@null3d/forest',
				exports: { '.': './src/index.ts', './package.json': './package.json' },
			}),
			'packages/wind/package.json': JSON.stringify({
				name: '@null3d/wind',
				exports: { '.': './src/index.ts', './package.json': './package.json' },
			}),
			'packages/assets/package.json': JSON.stringify({
				name: '@null3d/assets',
				exports: { '.': './src/index.ts', './wasm/*': './wasm/*' },
			}),
		});
		return { at: (path: string) => join(root, path), map: packageFolders(root) };
	}

	test('refuses a relative path into another package folder', () => {
		const { at, map } = packages();
		const file = at('packages/wind/src/field.ts');
		for (const specifier of ['../../forest/src/wind.ts', '../../forest/src', '../../forest']) {
			expect(packageImportProblem(file, specifier, map)).toContain(
				'a file of the @null3d/forest package',
			);
		}
	});

	test('allows a path inside the same package and a plain module name', () => {
		const { at, map } = packages();
		const file = at('packages/wind/src/field.ts');
		for (const specifier of ['./field', '../src/field.ts', 'three', '@null3d/forest']) {
			expect(packageImportProblem(file, specifier, map)).toBeUndefined();
		}
	});

	test('allows an exported sub-path and refuses one that the package does not export', () => {
		const { at, map } = packages();
		const file = at('packages/wind/src/field.ts');
		expect(packageImportProblem(file, '@null3d/forest/package.json', map)).toBeUndefined();
		expect(packageImportProblem(file, '@null3d/forest/src/wind.ts', map)).toContain(
			'a sub-path that @null3d/forest does not export',
		);
	});

	test('a wildcard export answers the paths that it covers', () => {
		const { at, map } = packages();
		const file = at('packages/wind/src/field.ts');
		expect(packageImportProblem(file, '@null3d/assets/wasm/core.wasm', map)).toBeUndefined();
		expect(packageImportProblem(file, '@null3d/assets/data/core.json', map)).toContain(
			'does not export',
		);
	});

	test("leaves the engine's entry points to the public-entry rule", () => {
		const { at, map } = packages();
		const file = at('packages/wind/src/field.ts');
		expect(packageImportProblem(file, '@null3d/engine/wasm/core.wasm', map)).toBeUndefined();
	});
});

describe('addonImportProblems', () => {
	test('reads every package and the examples, and skips tests, declarations and installed packages', () => {
		const root = fixture({
			'packages/engine/src/internal.ts': "import '@null3d/engine/internal';",
			'packages/cli/src/run.ts': "import '@null3d/engine/internal';",
			'packages/terrain/src/index.ts': "import { defineSketch } from '@null3d/engine';",
			'packages/particles/src/index.ts':
				"export const load = () => import('@null3d/engine/internal');",
			'packages/particles/src/index.test.ts': "import '../../engine/src/internal.ts';",
			'packages/particles/src/types.d.ts': "import '@null3d/engine/internal';",
			'packages/terrain/src/copy.ts':
				"import { lanes } from '../../../examples/addons/traffic-lanes/index.ts';",
			'packages/forest/package.json': JSON.stringify({
				name: '@null3d/forest',
				exports: { '.': './src/index.ts' },
			}),
			'packages/wind/package.json': JSON.stringify({
				name: '@null3d/wind',
				exports: { '.': './src/index.ts' },
			}),
			'packages/wind/src/field.ts':
				"import { grow } from '../../forest/src/generate.ts';\nimport { species } from '@null3d/forest/species';",
			'examples/demo/sketch.ts': "import { x } from '../../packages/engine/src/internal.ts';",
			'examples/demo/node_modules/dep/index.js': "import '@null3d/engine/internal';",
		});
		try {
			const { problems, files } = addonImportProblems(root);
			expect(files).toBe(7);
			expect(problems).toEqual([
				'packages/particles/src/index.ts: imports @null3d/engine/internal, which is not a public entry point',
				'packages/terrain/src/copy.ts: imports the examples (../../../examples/addons/traffic-lanes/index.ts), which no package may depend on',
				'packages/wind/src/field.ts: imports ../../forest/src/generate.ts, a file of the @null3d/forest package, which another add-on reaches by its package name',
				'packages/wind/src/field.ts: imports @null3d/forest/species, a sub-path that @null3d/forest does not export',
				"examples/demo/sketch.ts: imports the engine's source (../../packages/engine/src/internal.ts)",
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('the maths entry in an example', () => {
	test('passes a maths sub-path, and refuses a file of the maths folder that is not one', () => {
		const root = fixture({
			'examples/rules/sim.ts': [
				"import { createMath } from '@null3d/engine/math';",
				"import * as vec3 from '@null3d/engine/math/vec3';",
				"import * as math from '@null3d/engine/math/math';",
			].join('\n'),
			'examples/rules/inner.ts': "import { makeSlerp } from '@null3d/engine/math/create-math';",
			'packages/engine/src/index.ts': "export * from './math/index.ts';",
		});
		try {
			const { problems, files } = addonImportProblems(root);
			// The two examples, and the engine's entry, which takes the rule about the examples.
			expect(files).toBe(3);
			expect(problems).toEqual([
				'examples/rules/inner.ts: imports @null3d/engine/math/create-math, which is not a public entry point',
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("names only entry points that the engine's package exports", () => {
		const manifest = JSON.parse(
			readFileSync(join(import.meta.dir, '../../packages/engine/package.json'), 'utf8'),
		) as { exports: Record<string, unknown> };
		const exported = Object.keys(manifest.exports).map((key) => `@null3d/engine${key.slice(1)}`);
		expect([...PUBLIC_ENTRIES].filter((entry) => !exported.includes(entry))).toEqual([]);
	});
});

describe('the repository', () => {
	test('every add-on and example reaches the engine only through its public entry points', () => {
		const { problems, files } = addonImportProblems(join(import.meta.dir, '../..'));
		expect(problems).toEqual([]);
		expect(files).toBeGreaterThan(0);
	});
});
