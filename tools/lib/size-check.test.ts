import { describe, expect, it } from 'bun:test';
import {
	chooseBase,
	compareSizes,
	failingSize,
	grownFiles,
	growthLines,
	growthOf,
	growthProblems,
	growthSummary,
	growthText,
	MIN_GROWTH_BYTES,
	nearLimit,
	nearLimitWarnings,
	overLimit,
	warningLine,
} from './size-check';

/** A size record with the given Brotli sizes. */
const record = (sizes: Record<string, number>) =>
	Object.fromEntries(
		Object.entries(sizes).map(([file, brotli]) => [file, { raw: brotli * 3, brotli }]),
	);

describe('compareSizes', () => {
	it("lists this build's files in order, then the files that only the base has", () => {
		const changes = compareSizes(
			record({ 'a.wasm': 1000, 'old.js': 50 }),
			record({ 'b.js': 10, 'a.wasm': 1010 }),
		);
		expect(changes).toEqual([
			{ file: 'b.js', base: undefined, head: 10 },
			{ file: 'a.wasm', base: 1000, head: 1010 },
			{ file: 'old.js', base: 50, head: undefined },
		]);
	});
});

describe('the growth limit', () => {
	it('lets a file grow by 2% after Brotli, and fails more', () => {
		const changes = compareSizes(
			record({ 'at.wasm': 10_000, 'over.wasm': 10_000, 'shrunk.js': 10_000 }),
			record({ 'at.wasm': 10_200, 'over.wasm': 10_201, 'shrunk.js': 9_000 }),
		);
		expect(grownFiles(changes).map(({ file }) => file)).toEqual(['over.wasm']);
		expect(growthOf(changes[1]!)).toBeCloseTo(0.0201);
	});

	it("lets a small file's imported names change, which moves it by a few bytes", () => {
		expect(overLimit({ file: 'js/early-core.js', base: 231, head: 239 })).toBe(false);
		expect(overLimit({ file: 'js/page-preset-check.js', base: 477, head: 490 })).toBe(false);
		expect(overLimit({ file: 'js/sketch-worker-call-timing.js', base: 924, head: 958 })).toBe(
			false,
		);
	});

	it('fails a small file that grows by the byte floor and more than 2%', () => {
		const base = 231;
		expect(overLimit({ file: 'js/early-core.js', base, head: base + MIN_GROWTH_BYTES })).toBe(true);
		expect(overLimit({ file: 'js/early-core.js', base, head: base + MIN_GROWTH_BYTES - 1 })).toBe(
			false,
		);
		expect(overLimit({ file: 'js/early-core.js', base, head: base + 2048 })).toBe(true);
		expect(overLimit({ file: 'js/page-environment.js', base: 904, head: 996 })).toBe(true);
	});

	it('fails a large file on its share alone, since its 2% passes the byte floor', () => {
		expect(overLimit({ file: 'js/page.js', base: 26_747, head: 26_747 + 2048 })).toBe(true);
		expect(overLimit({ file: 'js/page.js', base: 26_747, head: 27_281 })).toBe(false);
		expect(overLimit({ file: 'js/page.js', base: 26_747, head: 27_282 })).toBe(true);
	});

	it('counts a new file as growth over the limit, however small, and a removed file as none', () => {
		const changes = compareSizes(record({ 'gone.js': 500 }), record({ 'new.js': 10 }));
		expect(grownFiles(changes).map(({ file }) => file)).toEqual(['new.js']);
	});

	it('writes the growth to one decimal, with its sign', () => {
		expect(growthText({ file: 'a', base: 1000, head: 1036 })).toBe('+3.6%');
		expect(growthText({ file: 'a', base: 1000, head: 988 })).toBe('-1.2%');
		expect(growthText({ file: 'a', base: 1000, head: 1000 })).toBe('0.0%');
		expect(growthText({ file: 'a', base: 100_000, head: 99_999 })).toBe('0.0%');
		expect(growthText({ file: 'a', head: 5 })).toBe('new');
		expect(growthText({ file: 'a', base: 5 })).toBe('removed');
	});
});

describe('growthProblems', () => {
	const changes = compareSizes(
		record({ 'js/page.js': 13_709, 'js/job-worker.js': 1596 }),
		record({ 'js/page.js': 14_203, 'js/job-worker.js': 1600, 'js/new.js': 1200 }),
	);

	it('names each file over the limit that no trailer explains', () => {
		expect(growthProblems(changes, new Map())).toEqual([
			'js/page.js grew +3.6% after Brotli, from 13,709 to 14,203 bytes, and no Size-Growth trailer names it',
			'js/new.js is new, 1,200 bytes after Brotli, and no Size-Growth trailer names it',
		]);
	});

	it('passes a new file that loads only on a feature’s first use', () => {
		const firstUse = compareSizes(
			record({}),
			record({ 'js/shaders-wgsl-combos-bump.js': 410, 'js/shader-paragraphs-glsl-bump.js': 900 }),
		);
		expect(growthProblems(firstUse, new Map())).toEqual([]);
	});

	it('passes a grown file that loads only on a feature’s first use', () => {
		const grown = compareSizes(
			record({ 'js/shaders-wgsl-combos-bump.js': 400, 'js/shader-paragraphs-glsl-bump.js': 400 }),
			record({ 'js/shaders-wgsl-combos-bump.js': 900, 'js/shader-paragraphs-glsl-bump.js': 900 }),
		);
		expect(growthProblems(grown, new Map())).toEqual([]);
	});

	it('passes the files that a trailer explains', () => {
		const explained = new Map([
			['js/page.js', 'a1b2c3d4e5'],
			['js/new.js', 'f6a7b8c9d0'],
		]);
		expect(growthProblems(changes, explained)).toEqual([]);
	});
});

describe('the growth tables', () => {
	const changes = compareSizes(
		record({ 'js/page.js': 13_709, 'js/job-worker.js': 1596 }),
		record({ 'js/page.js': 14_203, 'js/job-worker.js': 1600 }),
	);
	const explained = new Map([['js/page.js', 'a1b2c3d4e5f6']]);

	it("show each file's sizes, its growth and the commit that explains growth over the limit", () => {
		expect(growthLines(changes, explained)).toEqual([
			'  file                               base   this build    growth',
			'  js/page.js                       13,709       14,203     +3.6%  explained in a1b2c3d4',
			'  js/job-worker.js                  1,596        1,600     +0.3%',
		]);
		expect(growthLines(changes, new Map())[1]).toEndWith('+3.6%  not explained');
	});

	it('mark a file that loads on a feature’s first use as one that needs no trailer', () => {
		const grown = compareSizes(
			record({ 'js/shaders-effect-groups-glsl.js': 6584 }),
			record({ 'js/shaders-effect-groups-glsl.js': 6787 }),
		);
		expect(growthLines(grown, new Map())[1]).toEndWith(
			'+3.1%  loads on first use, needs no trailer',
		);
		expect(growthSummary(grown, new Map(), '`5fefcdbe`')).toContain(
			'| +3.1% | loads on first use, needs no trailer |',
		);
	});

	it('give CI a Markdown table that names the base', () => {
		const summary = growthSummary(
			changes,
			explained,
			'`5fefcdbe`, the merge base with origin/main',
		);
		expect(summary).toContain('The base is `5fefcdbe`, the merge base with origin/main.');
		expect(summary).toContain('grows more than 2% and by 64 bytes or more needs');
		expect(summary).toContain('| `js/page.js` | 13,709 | 14,203 | +3.6% | explained in a1b2c3d4 |');
		expect(summary).toContain('| `js/job-worker.js` | 1,596 | 1,600 | +0.3% |  |');
		expect(summary).not.toContain('more shader files');
	});

	it('keep the summary under the size that GitHub drops, and lose no file that starts a page', () => {
		const sizes = (grow: number) =>
			record({
				'js/page.js': 13_709,
				...Object.fromEntries(
					Array.from({ length: 20_000 }, (_, k) => [
						`js/shaders-wgsl-combos-${'area-lights-and-displacement-'.repeat(2)}${k}.js`,
						1000 + (k === 19_999 ? 5 : 1) * grow,
					]),
				),
			});
		const summary = growthSummary(compareSizes(sizes(0), sizes(100)), new Map(), '`5fefcdbe`');
		expect(Buffer.byteLength(summary)).toBeLessThan(100_000);
		expect(summary).toContain('| `js/page.js` |');
		expect(summary).toContain('displacement-19999.js`');
		expect(summary).toContain('19,800 more shader files');
	});
});

describe('chooseBase', () => {
	it('takes the commit that --base names, wherever the check runs', () => {
		expect(chooseBase('v0.0.1', { GITHUB_EVENT_NAME: 'push' })).toEqual({
			ref: 'v0.0.1',
			why: 'the commit that --base names',
		});
	});

	it("compares a push to main with main's commit before the push, not the merge's first parent", () => {
		const env = {
			GITHUB_EVENT_NAME: 'push',
			GITHUB_REF: 'refs/heads/main',
			PUSH_BEFORE: '3c8d23afb0',
		};
		expect(chooseBase(undefined, env)).toEqual({
			ref: '3c8d23afb0',
			why: "main's commit before this push",
		});
	});

	it('compares a push to main that names no commit before with the commit before on the branch', () => {
		const why = 'the commit before on the branch, as the push names none';
		for (const before of [undefined, '', '0000000000000000000000000000000000000000'])
			expect(
				chooseBase(undefined, {
					GITHUB_EVENT_NAME: 'push',
					GITHUB_REF: 'refs/heads/main',
					PUSH_BEFORE: before,
				}),
			).toEqual({ ref: 'HEAD^', why });
	});

	it("compares a pull request's run with its merge base with main, not its last push", () => {
		// A newer push cancels the pull request's run, so a check of each push alone would miss the
		// cancelled push's growth.
		const env = {
			GITHUB_EVENT_NAME: 'pull_request',
			GITHUB_REF: 'refs/pull/558/merge',
			PUSH_BEFORE: '',
		};
		expect(chooseBase(undefined, env)).toEqual({
			branch: 'main',
			why: 'the merge base with origin/main',
		});
	});

	it('compares a local run with its merge base with main', () => {
		expect(chooseBase(undefined, {})).toEqual({
			branch: 'main',
			why: 'the merge base with origin/main',
		});
	});
});

describe('nearLimitWarnings', () => {
	it('names a file that grew to just under the limit, as CI can fail it', () => {
		// The render worker's WebGL2 file, measured: 22 bytes under the limit on a Mac, and over it
		// in CI's build of the same commit.
		const changes = compareSizes(
			record({ 'js/render-worker-webgl2.js': 14_138 }),
			record({ 'js/render-worker-webgl2.js': 14_399 }),
		);
		expect(failingSize(14_138)).toBe(14_421);
		expect(nearLimitWarnings(changes, new Map())).toEqual([
			"js/render-worker-webgl2.js grew +1.8% after Brotli, to 14,399 bytes, 22 under the limit, and another machine's build can differ by up to 64: CI may fail it unless a Size-Growth trailer names it",
		]);
		expect(nearLimitWarnings(changes, new Map([['js/render-worker-webgl2.js', 'abc']]))).toEqual(
			[],
		);
	});

	it('leaves out a file far under the limit, a file over it and a small file', () => {
		const changes = compareSizes(
			record({ 'js/page.js': 28_000, 'js/over.js': 14_000, 'js/early-core.js': 231 }),
			record({ 'js/page.js': 28_200, 'js/over.js': 14_400, 'js/early-core.js': 290 }),
		);
		expect(changes.filter(nearLimit)).toEqual([]);
		expect(nearLimitWarnings(changes, new Map())).toEqual([]);
	});
});

describe('warningLine', () => {
	it('prints a plain warning, and an annotation for the run page under GitHub Actions', () => {
		const warning = 'js/a.js is 1,830,000 bytes uncompressed, past 97% of its budget';
		expect(warningLine(warning, {})).toBe(`warning: ${warning}`);
		expect(warningLine(`${warning}\nnext`, { GITHUB_ACTIONS: 'true' })).toBe(
			'::warning title=Size check::js/a.js is 1,830,000 bytes uncompressed, past 97%25 of its budget%0Anext',
		);
	});
});
