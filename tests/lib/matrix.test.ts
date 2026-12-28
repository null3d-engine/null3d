// The shared cells of the behaviour tests, and the rule that a spec takes them from `matrix.ts`
// rather than pairing the thread modes with the GPU paths itself (D-523).
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_MODES } from './engine-checks.ts';
import { handMadeCellLines } from './hand-made-cells.ts';
import { EVERY_PAIR_SPECS, HAND_MADE_SPECS, modeCells } from './matrix.ts';

const SPECS = join(import.meta.dirname, '../image');
const RULE =
	'take the cells from modeCells() of tests/lib/matrix.ts, or give the reason in HAND_MADE_SPECS there';

const specs = readdirSync(SPECS)
	.filter((name) => name.endsWith('.spec.ts'))
	.map((name) => ({ name, text: readFileSync(join(SPECS, name), 'utf8') }));

const names = (cells: ReturnType<typeof modeCells>) =>
	cells.map(({ gpu, mode }) => `${gpu}, ${mode.name}`);
const MODES = ENGINE_MODES.map(({ name }) => name);

describe('modeCells', () => {
	it('gives SwiftShader each thread mode, each path and the pairs that fault alone', () => {
		expect(names(modeCells({}, true))).toEqual([
			...MODES.map((mode) => `webgl2, ${mode}`),
			'webgpu, pipelined',
			'webgpu, drawing on the main thread',
			'compat, pipelined',
		]);
		expect(names(modeCells({ compat: false }, true))).toEqual(
			names(modeCells({}, true)).filter((name) => !name.startsWith('compat')),
		);
	});

	it('gives every pair where a spec asks for it, and on a real GPU', () => {
		const pairs = ['webgl2', 'webgpu'].flatMap((gpu) => MODES.map((mode) => `${gpu}, ${mode}`));
		expect(names(modeCells({ everyPair: true, compat: false }, true))).toEqual(pairs);
		expect(names(modeCells({ everyPair: true }, true))).toEqual([...pairs, 'compat, pipelined']);
		expect(names(modeCells({ compat: false }, false))).toEqual(pairs);
		expect(modeCells({}, false)).toHaveLength(3 * MODES.length);
	});
});

describe('the specs', () => {
	it('take their pairs of a GPU path and a thread mode from modeCells', () => {
		const found = specs.flatMap(({ name, text }) =>
			name in HAND_MADE_SPECS
				? []
				: handMadeCellLines(name, text).map((line) => `tests/image/${name}:${line}: ${RULE}`),
		);
		expect(found).toEqual([]);
	});

	it('run every pair only with a reason, and no reason stays without its spec', () => {
		const asking = specs.filter(({ text }) => /\beveryPair\b/.test(text)).map(({ name }) => name);
		expect(asking.sort()).toEqual(Object.keys(EVERY_PAIR_SPECS).sort());
		const byHand = specs.filter(({ name, text }) => handMadeCellLines(name, text).length > 0);
		expect(byHand.map(({ name }) => name).sort()).toEqual(Object.keys(HAND_MADE_SPECS).sort());
	});
});

describe('handMadeCellLines', () => {
	const lines = (...text: string[]) => handMadeCellLines('a.spec.ts', text.join('\n'));

	it('finds a loop over the paths around a loop over the modes, and the other way round', () => {
		expect(
			lines(
				"for (const gpu of ['webgpu', 'webgl2'] as const)",
				'	for (const mode of ENGINE_MODES) test(gpu, run);',
				'for (const mode of THREADED_MODES) {',
				"	for (const query of ['gpu=webgl2&compile=wait', 'gpu=webgpu']) test(query, run);",
				'}',
			),
		).toEqual([2, 4]);
	});

	it('follows constants, renamed imports, parts of the lists and calls that loop', () => {
		expect(
			lines(
				"import { ENGINE_MODES as ALL } from '../lib/engine-checks.ts';",
				"const TIERS = [{ query: 'gpu=compat' }, { query: 'gpu=webgl2' }] as const;",
				"const SOME = ALL.filter(({ name }) => name === 'pipelined');",
				'for (const { query } of TIERS)',
				'	for (const mode of SOME) test(query, run);',
				'const cells = TIERS.flatMap((tier) =>',
				'	SOME.map((mode) => ({ tier, mode })));',
				'for (const [gpu] of Object.entries({ webgpu: 1, webgl2: 2 }))',
				'	ALL.forEach((mode) => test(gpu, run));',
			),
		).toEqual([5, 7, 9]);
	});

	it('finds a list that spreads the modes beside a second path', () => {
		expect(
			lines(
				'const RUNS = [',
				"	...ENGINE_MODES.map((mode) => ({ gpu: 'webgpu', mode })),",
				"	{ gpu: 'webgl2', mode: ENGINE_MODES[0] },",
				'];',
			),
		).toEqual([1]);
	});

	it('follows the functions of a spec, in a loop or called for each path', () => {
		expect(
			lines(
				'function modesOn(gpu) {',
				'	for (const mode of ENGINE_MODES) test(gpu + mode.name, run);',
				'}',
				"modesOn('webgpu');",
				"modesOn('webgl2');",
				'const pathsIn = (mode) =>',
				"	['webgpu', 'webgl2'].forEach((gpu) => test(gpu + mode.name, run));",
				'ENGINE_MODES.forEach(pathsIn);',
				'const each = (gpu) => modesOn(gpu);',
				"for (const gpu of ['webgpu', 'compat']) each(gpu);",
			),
		).toEqual([5, 8, 10]);
	});

	it('finds the lists by other ways to reach and to walk them', () => {
		expect(
			lines(
				"import * as checks from '../lib/engine-checks.ts';",
				"test.describe('a', () => {",
				"	const paths = ['webgpu', 'webgl2'];",
				'	for (const gpu of paths)',
				'		for (const mode of checks.ENGINE_MODES) test(gpu, run);',
				'	for (const gpu of paths)',
				'		for (let k = 0; k < THREADED_MODES.length; k++) test(gpu, run);',
				'	for (const gpu of paths)',
				'		for (const [name, mode] of Object.entries(ENGINE_MODES)) test(gpu, run);',
				'	for (const gpu of paths)',
				"		for (const query of ['', 'threads=off', 'render=main', 'latency=low']) test(gpu, run);",
				'	for (const { gpu, mode } of product(paths, ENGINE_MODES)) test(gpu, run);',
				'});',
			),
		).toEqual([5, 7, 9, 11, 12]);
	});

	it('passes the shared cells, the modes on one path, and one mode on every path', () => {
		expect(
			lines(
				'for (const { gpu, mode } of modeCells()) test(gpu, run);',
				'for (const mode of ENGINE_MODES) test("gpu=webgl2&" + mode.query, run);',
				"for (const gpu of ['webgpu', 'webgl2']) test(ENGINE_MODES[0].name, run);",
				"for (const mode of ENGINE_MODES) for (const way of ['then', 'abort']) test(way, run);",
				'const open = (page, query) => page.goto(query);',
				"for (const mode of ENGINE_MODES) test('a', () => open(page, 'gpu=webgl2&' + mode.query));",
				"for (const gpu of ['webgpu', 'webgl2']) test('b', () => open(page, 'gpu=' + gpu));",
				"for (const gpu of ['webgpu', 'webgl2'])",
				"	for (const way of ['threads=off', 'render=main']) test(gpu, run);",
			),
		).toEqual([]);
	});
});
