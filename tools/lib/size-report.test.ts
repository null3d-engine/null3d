import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { scaledBudget } from '../../tests/lib/run-budget.ts';
import {
	type BuiltFile,
	budgetProblems,
	budgetWarnings,
	COMBOS_BUDGET,
	checkStartFiles,
	DOWNLOADS,
	downloadSizes,
	ENGINE_PARTS,
	ENGINE_SOURCE,
	FIRST_USE_SHADER_BUDGET,
	FIRST_USE_SHADER_RAW_RAISE,
	findEngineParts,
	findFirstUseFiles,
	firstUseShaderBudget,
	isFirstUseShaderPart,
	isParagraphTable,
	isSizePartFile,
	LATER_BUDGET,
	LATER_PARTS,
	measure,
	measureFiles,
	measureSizePart,
	mergeSizeParts,
	REPORTED_FILES,
	type ReportFile,
	type SizeEntry,
	type SizePart,
	START_BUDGET,
	sizeMemo,
	sizePartFile,
} from './size-report';

/** A size with the same figure in each column, or a figure for each. */
const size = (raw: number, gzip = raw, brotli = raw): SizeEntry => ({ raw, gzip, brotli });

describe('measure', () => {
	it('measures raw, gzip and Brotli sizes', () => {
		const measured = measure(Buffer.alloc(10_000, 7));
		expect(measured.raw).toBe(10_000);
		expect(measured.gzip).toBeLessThan(100);
		expect(measured.brotli).toBeLessThan(100);
	});

	it("finds repeats beyond gzip's 32 KB window only with Brotli", () => {
		let seed = 1;
		const noise = () => {
			seed ^= seed << 13;
			seed ^= seed >>> 17;
			seed ^= seed << 5;
			return seed & 0xff;
		};
		const block = Buffer.from(Array.from({ length: 40_000 }, noise));
		const measured = measure(Buffer.concat([block, block]));
		expect(measured.gzip).toBeGreaterThan(70_000);
		expect(measured.brotli).toBeLessThan(measured.gzip / 1.8);
	});
});

describe('a measuring split into parts', () => {
	/** A small fake build: files of mixed weights, in the report's order, each with its own bytes. */
	const specs: [name: string, built: string, length: number][] = [
		['js/early-core.js', 'early-core-AbCd1234.js', 300],
		['js/page.js', 'page-Ef567890.js', 9_000],
		['js/render-worker.js', 'render-worker-Gh123456.js', 7_000],
		['js/shaders-wgsl.js', 'shaders-wgsl-Ij789012.js', 20_000],
		['js/shaders-bloom-wgsl.js', 'shaders-bloom-wgsl-Kl345678.js', 12_000],
		['js/shaders-bloom-glsl.js', 'shaders-bloom-glsl-Mn901234.js', 12_000],
		['js/page-gltf.js', 'page-gltf-Op567890.js', 2_500],
		['first-use/meshopt_decoder.wasm', 'meshopt_decoder-Qr123456.wasm', 4_000],
		['first-use/area-light-tables.bin', 'area-light-tables-St789012.bin', 6_000],
	];
	const files: ReportFile[] = specs.map(([name, built, length], at) => {
		const bytes = Buffer.from(Array.from({ length }, (_, i) => (i * (at + 3)) % 251));
		return { name, built, weight: length, read: () => bytes };
	});
	/** Each part's record as the judge reads it back from the part's file. */
	const records = (count: number): Promise<SizePart[]> =>
		Promise.all(
			Array.from({ length: count }, async (_, i) =>
				JSON.parse(JSON.stringify(await measureSizePart(files, { index: i + 1, count }))),
			),
		);

	it('merges the parts into the sizes, in the order, that one measuring of every file gives', async () => {
		const whole = [...(await measureFiles(files))];
		expect(whole).toEqual(files.map(({ name, read }) => [name, measure(read())]));
		for (const count of [1, 2, 3, 4, files.length, files.length + 3])
			expect([...mergeSizeParts(await records(count))]).toEqual(whole);
	});

	it('refuses a missing part, a part there twice, parts of other counts or builds, and a stray size', async () => {
		const three = await records(3);
		const [one, two, last] = three as [SizePart, SizePart, SizePart];
		expect(() => mergeSizeParts([])).toThrow('no part of the size measuring');
		expect(() => mergeSizeParts([one, two])).toThrow('expected parts 1 to 3, each once');
		expect(() => mergeSizeParts([one, two, two])).toThrow('expected parts 1 to 3, each once');
		const fourth = (await records(4))[2] as SizePart;
		expect(() => mergeSizeParts([one, two, fourth])).toThrow(
			'part 3 of 4 cannot merge with parts of 3',
		);
		expect(() => mergeSizeParts([one, two, { ...last, build: 'another' }])).toThrow(
			'part 3 of 3 measured another build than part 1',
		);
		const name = Object.keys(one.sizes)[0] as string;
		expect(() =>
			mergeSizeParts([one, { ...two, sizes: { ...two.sizes, [name]: one.sizes[name]! } }, last]),
		).toThrow(`${name} has a size in 2 parts, not in exactly one`);
		expect(() =>
			mergeSizeParts([one, two, { ...last, sizes: { ...last.sizes, 'js/stray.js': size(1) } }]),
		).toThrow('part 3 measured js/stray.js, which no build lists');
	});

	it('names the file of a part', () => {
		expect(sizePartFile({ index: 2, count: 6 })).toBe('part-2-of-6.json');
		expect(isSizePartFile('part-2-of-6.json')).toBe(true);
		expect(isSizePartFile('size-report.json')).toBe(false);
	});
});

describe('the size memo', () => {
	const bytes = (length: number, step: number) =>
		Buffer.from(Array.from({ length }, (_, i) => (i * step) % 251));
	const file = (name: string, content: Buffer): ReportFile => ({
		name,
		built: name,
		weight: content.length,
		read: () => content,
	});
	const a = bytes(5_000, 3);
	const b = bytes(7_000, 5);

	it('compresses the files that it lacks, and gives the sizes that a measuring without it gives', async () => {
		const files = [file('a.js', a), file('b.js', b)];
		const memo = sizeMemo();
		expect([...(await measureFiles(files, undefined, memo))]).toEqual([
			...(await measureFiles(files)),
		]);
		expect(memo.compressed).toBe(2);
		expect(memo.met.size).toBe(2);
	});

	it('takes the sizes of known bytes from the memo, under any name, without compressing them', async () => {
		const first = sizeMemo();
		await measureFiles([file('a.js', a), file('b.js', b)], undefined, first);
		// Sizes that no compressor gives, so a size that the memo did not serve shows.
		const known = Object.fromEntries(
			[...first.met].map(([hash, size]) => [hash, { ...size, brotli: size.brotli + 1 }]),
		);
		const second = sizeMemo(known);
		const sizes = await measureFiles([file('renamed-a.js', a), file('b.js', b)], undefined, second);
		expect(second.compressed).toBe(0);
		expect(sizes.get('renamed-a.js')?.brotli).toBe(measure(a).brotli + 1);
		expect(second.met.size).toBe(2);
	});

	it('compresses equal bytes once, and keeps only the entries of the files that it met', async () => {
		const stale = '0'.repeat(64);
		const memo = sizeMemo({ [stale]: measure(b) });
		await measureFiles([file('a.js', a), file('copy-of-a.js', Buffer.from(a))], undefined, memo);
		expect(memo.compressed).toBe(1);
		expect([...memo.met.keys()]).not.toContain(stale);
		expect(memo.met.size).toBe(1);
	});
});

describe('REPORTED_FILES', () => {
	it("names each core build's module and glue, then each part of the engine's JavaScript", () => {
		expect(REPORTED_FILES.slice(0, 6)).toEqual([
			'threaded/null3d_bg-webgpu.wasm',
			'threaded/null3d_bg-webgl2.wasm',
			'threaded/null3d.js',
			'single/null3d_bg-webgpu.wasm',
			'single/null3d_bg-webgl2.wasm',
			'single/null3d.js',
		]);
		expect(REPORTED_FILES).toContain('js/page.js');
		expect(REPORTED_FILES).toContain('js/render-worker.js');
		expect(REPORTED_FILES).toContain('js/shaders-glsl-draw-index.js');
		expect(REPORTED_FILES.slice(-7)).toEqual([
			'first-use/basis_transcoder.wasm',
			'first-use/meshopt_decoder.wasm',
			'first-use/meshopt_simplifier.wasm',
			'first-use/meshopt_encoder.wasm',
			'first-use/meshopt_clusterizer.wasm',
			'first-use/draco_decoder_gltf.wasm',
			'first-use/area-light-tables.bin',
		]);
	});
});

describe('findFirstUseFiles', () => {
	const names = [
		'meshopt_decoder-JKal9Vjx.wasm',
		'meshopt_simplifier-Hn2pQ7aZ.wasm',
		'meshopt_encoder-Mv5tY1bK.wasm',
		'meshopt_clusterizer-Ue7wR2pL.wasm',
		'null3d_bg-webgpu-58dKJVnh.wasm',
		'basis_transcoder-DBaCnI5p.wasm',
		'draco_decoder_gltf-Qw3eRt5Y.wasm',
		'area-light-tables-Zx8c_Vb1.bin',
		'ktx2-Cl41QH8w.js',
	];

	it("finds the build's copy of each file by its name and hash", () => {
		expect([...findFirstUseFiles(names)]).toEqual([
			['basis_transcoder.wasm', 'basis_transcoder-DBaCnI5p.wasm'],
			['meshopt_decoder.wasm', 'meshopt_decoder-JKal9Vjx.wasm'],
			['meshopt_simplifier.wasm', 'meshopt_simplifier-Hn2pQ7aZ.wasm'],
			['meshopt_encoder.wasm', 'meshopt_encoder-Mv5tY1bK.wasm'],
			['meshopt_clusterizer.wasm', 'meshopt_clusterizer-Ue7wR2pL.wasm'],
			['draco_decoder_gltf.wasm', 'draco_decoder_gltf-Qw3eRt5Y.wasm'],
			['area-light-tables.bin', 'area-light-tables-Zx8c_Vb1.bin'],
		]);
	});

	it('fails when a file is missing or there twice', () => {
		expect(() => findFirstUseFiles(names.slice(1))).toThrow(
			'meshopt_decoder.wasm: expected one built copy of the file, found 0',
		);
		expect(() => findFirstUseFiles([...names, 'basis_transcoder-Ab_-cdEf.wasm'])).toThrow(
			'found 2',
		);
	});
});

/** A built file that holds the given engine modules and, after them, other sources. */
function built(file: string, modules: string[], text = '', others: string[] = []): BuiltFile {
	return { file, text, sources: [...modules.map((m) => ENGINE_SOURCE + m), ...others] };
}

describe('findEngineParts', () => {
	const parts = [
		{ name: 'page.js', module: 'page/engine.ts' },
		{ name: 'page-renderer.js', module: 'render/draw.ts', loadedBy: 'page.js' },
		{ name: 'worker.js', module: 'workers/worker.ts' },
		{ name: 'worker-renderer.js', module: 'render/draw.ts', loadedBy: 'worker.js' },
	];
	const page = built('src-A1.js', ['page/engine.ts'], 'import("./draw-P1.js")');
	const worker = built('worker-W1.js', ['workers/worker.ts'], 'import("./draw-W2.js")');
	const pageRenderer = built('draw-P1.js', ['render/draw.ts', 'gpu/backend.ts']);
	const workerRenderer = built('draw-W2.js', ['render/draw.ts', 'gpu/backend.ts']);
	const testPage = built('engine-T1.js', [], 'from"./src-A1.js"', ['tests/pages/engine.ts']);

	it('names each file by the engine module it holds, and a file loaded on demand by its loader', () => {
		const found = findEngineParts([testPage, workerRenderer, page, pageRenderer, worker], parts);
		expect([...found].map(([name, file]) => [name, file.file])).toEqual([
			['page.js', 'src-A1.js'],
			['page-renderer.js', 'draw-P1.js'],
			['worker.js', 'worker-W1.js'],
			['worker-renderer.js', 'draw-W2.js'],
		]);
	});

	it("names a part that holds one of the package's vendored scripts", () => {
		const vendored = [
			{ name: 'page.js', module: 'page/engine.ts' },
			{ name: 'page-payload.js', module: 'baked-light/payload.js', loadedBy: 'page.js' },
		];
		const page = built('src-A1.js', ['page/engine.ts'], 'import("./payload-P1.js")');
		const payload = built('payload-P1.js', [], '', ['packages/engine/baked-light/payload.js']);
		const found = findEngineParts([page, payload], vendored);
		expect(found.get('page-payload.js')?.file).toBe('payload-P1.js');
	});

	it('leaves out a part loaded on demand that the build bundles into its loader', () => {
		const eager = built('worker-W1.js', ['workers/worker.ts', 'render/draw.ts']);
		const found = findEngineParts([page, pageRenderer, eager], parts);
		expect([...found.keys()]).toEqual(['page.js', 'page-renderer.js', 'worker.js']);
	});

	it('fails when a part has no file, or when a file holds engine code that no part names', () => {
		expect(() => findEngineParts([page, pageRenderer], parts)).toThrow(
			'worker.js: expected one built file that holds workers/worker.ts, found 0',
		);
		const stray = built('stray-S1.js', ['scene/scene.ts']);
		expect(() => findEngineParts([page, worker, stray], parts)).toThrow(
			'stray-S1.js holds engine code that the size report does not name',
		);
	});

	it("gives each part the same file in any order, and not a worker's bundled copy", () => {
		// The reader and the worker are listed before the files that load them, as in the engine's
		// list. The assets file names the reader and a panorama file, and the panorama file names a
		// worker that bundles a copy of the reader, two steps down from the assets file. Linux and
		// macOS list the build's files in different orders, and in one of them the reader can take
		// the worker.
		const ordered = [
			{ name: 'page.js', module: 'page/engine.ts' },
			{ name: 'page-reader.js', module: 'scene/reader.ts', loadedBy: 'page-assets.js' },
			{ name: 'page-assets.js', module: 'scene/assets.ts', loadedBy: 'page.js' },
			{ name: 'page-worker.js', module: 'workers/worker.ts', loadedBy: 'page-panorama.js' },
			{ name: 'page-panorama.js', module: 'scene/panorama.ts', loadedBy: 'page-assets.js' },
		];
		const start = built('src-A1.js', ['page/engine.ts'], 'import("./assets-B2.js")');
		const assets = built(
			'assets-B2.js',
			['scene/assets.ts'],
			'"./reader-C3.js","./panorama-E5.js"',
		);
		const panorama = built('panorama-E5.js', ['scene/panorama.ts'], 'new URL("./worker-D4.js")');
		const reader = built('reader-C3.js', ['scene/reader.ts']);
		const worker = built('worker-D4.js', ['workers/worker.ts', 'scene/reader.ts', 'math/vec.ts']);
		const files = [start, worker, assets, panorama, reader];
		for (const order of [files, [...files].reverse()]) {
			const found = findEngineParts(order, ordered);
			expect(found.get('page-reader.js')?.file).toBe('reader-C3.js');
			expect(found.get('page-worker.js')?.file).toBe('worker-D4.js');
		}
	});

	it('takes the file that a loader names over a smaller bundle further down', () => {
		// The feature's loader is found through the wider search. Its reader's own file holds two
		// helpers beside the reader, and a worker two steps down holds the reader and one module.
		const nested = [
			{ name: 'page.js', module: 'page/engine.ts' },
			{ name: 'page-mid.js', module: 'scene/mid.ts', loadedBy: 'page.js' },
			{ name: 'page-feature.js', module: 'scene/feature.ts', loadedBy: 'page.js' },
			{ name: 'page-reader.js', module: 'scene/reader.ts', loadedBy: 'page-feature.js' },
			{ name: 'page-worker.js', module: 'workers/worker.ts', loadedBy: 'page-sub.js' },
			{ name: 'page-sub.js', module: 'scene/sub.ts', loadedBy: 'page-feature.js' },
		];
		const files = [
			built('engine-A1.js', ['page/engine.ts'], '"./mid-B2.js"'),
			built('mid-B2.js', ['scene/mid.ts'], '"./feature-C3.js"'),
			built('feature-C3.js', ['scene/feature.ts'], '"./reader-D4.js","./sub-E5.js"'),
			built('reader-D4.js', ['scene/reader.ts', 'scene/one.ts', 'scene/two.ts']),
			built('sub-E5.js', ['scene/sub.ts'], '"./worker-F6.js"'),
			built('worker-F6.js', ['workers/worker.ts', 'scene/reader.ts']),
		];
		for (const order of [files, [...files].reverse()]) {
			const found = findEngineParts(order, nested);
			expect(found.get('page-reader.js')?.file).toBe('reader-D4.js');
			expect(found.get('page-worker.js')?.file).toBe('worker-F6.js');
		}
	});

	it("takes the module's own file over a worker's copy that holds fewer modules", () => {
		// The worker's part is listed before the assets part that loads both files, so the reader
		// looks first, while the worker's file is unclaimed. The worker holds its own part's module and
		// a copy of the reader, two modules against the reader's three.
		const listed = [
			{ name: 'page.js', module: 'page/engine.ts' },
			{ name: 'page-worker.js', module: 'workers/worker.ts', loadedBy: 'page-assets.js' },
			{ name: 'page-assets.js', module: 'scene/assets.ts', loadedBy: 'page.js' },
			{ name: 'page-reader.js', module: 'scene/reader.ts', loadedBy: 'page-assets.js' },
		];
		const files = [
			built('engine-A1.js', ['page/engine.ts'], '"./assets-B2.js"'),
			built('assets-B2.js', ['scene/assets.ts'], '"./reader-C3.js",new URL("./worker-D4.js")'),
			built('reader-C3.js', ['scene/reader.ts', 'scene/one.ts', 'scene/two.ts']),
			built('worker-D4.js', ['workers/worker.ts', 'scene/reader.ts']),
		];
		for (const order of [files, [...files].reverse()]) {
			const found = findEngineParts(order, listed);
			expect(found.get('page-reader.js')?.file).toBe('reader-C3.js');
			expect(found.get('page-worker.js')?.file).toBe('worker-D4.js');
		}
	});

	it("names a vendored script of the engine package by its path from the engine's source", () => {
		const vendored = {
			name: 'worker-vendor.js',
			module: '../vendor/lib.js',
			loadedBy: 'worker.js',
		};
		const loader = built('worker-W1.js', ['workers/worker.ts'], 'import("./lib-V1.js")');
		const script = built('lib-V1.js', [], '', ['packages/engine/vendor/lib.js']);
		const found = findEngineParts(
			[page, loader, script],
			[...parts.slice(0, 1), parts[2]!, vendored],
		);
		expect(found.get('worker-vendor.js')?.file).toBe('lib-V1.js');
		expect(() => findEngineParts([page, loader, script], [parts[0]!, parts[2]!])).toThrow(
			'lib-V1.js holds engine code that the size report does not name',
		);
	});

	it("names each file of the shader build's device modules after its module, by its largest copy", () => {
		const shaders = ['shaders-wgsl.js', 'shaders-glsl.js'];
		const wgsl = built('shaders-wgsl-P1.js', ['generated/shaders-wgsl.js'], 'wgsl');
		const wgslCopy = built('shaders-wgsl-W1.js', ['generated/shaders-wgsl.js'], 'wgsl, longer');
		const glsl = built('shaders-glsl-W2.js', ['generated/shaders-glsl.js'], 'glsl');
		const files = [page, pageRenderer, worker, workerRenderer, wgsl, glsl, wgslCopy];
		const found = findEngineParts(files, parts, shaders);
		expect([...found].slice(4).map(([name, file]) => [name, file.file])).toEqual([
			['shaders-wgsl.js', 'shaders-wgsl-W1.js'],
			['shaders-glsl.js', 'shaders-glsl-W2.js'],
		]);
		const skin = built('shaders-glsl-skin-W3.js', ['generated/shaders-glsl-skin.js']);
		expect(() => findEngineParts([...files, skin], parts, shaders)).toThrow(
			"shaders-glsl-skin-W3.js holds the shader build's module of shaders-glsl-skin.js, which the size report does not name",
		);
	});

	it("names the files of each feature's shader modules after their modules, after the start's", () => {
		const shaders = ['shaders-wgsl.js'];
		const wgsl = built('shaders-wgsl-P1.js', ['generated/shaders-wgsl.js'], 'wgsl');
		const bloom = built('shaders-bloom-wgsl-P2.js', ['generated/shaders-bloom-wgsl.js'], 'b');
		const sprites = built(
			'shaders-sprites-glsl-draw-index-P3.js',
			['generated/shaders-sprites-glsl-draw-index.js'],
			's',
		);
		const files = [page, pageRenderer, worker, workerRenderer, sprites, wgsl, bloom];
		const found = findEngineParts(files, parts, shaders);
		expect([...found.keys()].slice(4)).toEqual([
			'shaders-wgsl.js',
			'shaders-bloom-wgsl.js',
			'shaders-sprites-glsl-draw-index.js',
		]);
	});

	it('names the tables of shared paragraphs, rather than failing on them', () => {
		const shaders = ['shaders-wgsl.js'];
		const wgsl = built('shaders-wgsl-P1.js', ['generated/shaders-wgsl.js'], 'wgsl');
		const table = built(
			'shader-paragraphs-wgsl-Q4.js',
			['generated/shader-paragraphs-wgsl.js'],
			'shared',
		);
		const half = built(
			'shader-paragraphs-wgsl-half-Q5.js',
			['generated/shader-paragraphs-wgsl-half.js'],
			'shared for the half-precision builds',
		);
		const found = findEngineParts(
			[page, pageRenderer, worker, workerRenderer, wgsl, table, half],
			parts,
			shaders,
		);
		expect([...found.keys()].slice(4)).toEqual([
			'shaders-wgsl.js',
			'shader-paragraphs-wgsl-half.js',
			'shader-paragraphs-wgsl.js',
		]);
	});

	it("fails when a part's file also holds a page's own code", () => {
		const mixed = built('engine-T1.js', ['page/engine.ts'], '', ['tests/pages/engine.ts']);
		expect(() => findEngineParts([mixed, worker], parts)).toThrow(
			"page.js (engine-T1.js) also holds a page's own code (tests/pages/engine.ts)",
		);
	});
});

describe('isFirstUseShaderPart', () => {
	it("is true for a feature's shader modules and false for the start's", () => {
		for (const part of [
			'shaders-sprites-glsl-draw-index.js',
			'shaders-bloom-wgsl.js',
			'shaders-occlusion-culling-wgsl-half.js',
		])
			expect(isFirstUseShaderPart(part)).toBe(true);
		for (const part of [
			'shaders-wgsl.js',
			'shaders-glsl-draw-index-tone-map.js',
			'shaders-glsl-skin.js',
			'shaders.js',
		])
			expect(isFirstUseShaderPart(part)).toBe(false);
	});
});

describe('downloadSizes', () => {
	it("adds up each mode's parts, and counts a part the build lacks as nothing", () => {
		const sizes = new Map([
			['page.js', size(100, 50, 40)],
			['worker.js', size(50, 25, 20)],
		]);
		const downloads = [
			{ mode: 'both', parts: ['page.js', 'worker.js'], shaders: 'shaders-' },
			{ mode: 'page only', parts: ['page.js', 'page-renderer.js'], shaders: 'shaders-' },
		];
		expect(downloadSizes(sizes, downloads)).toEqual([
			{ mode: 'both', size: size(150, 75, 60) },
			{ mode: 'page only', size: size(100, 50, 40) },
		]);
	});

	it('adds the largest of the shader parts that a mode may load, in each column', () => {
		const sizes = new Map([
			['page.js', size(100, 50, 40)],
			['shaders-wgsl.js', size(30, 8, 5)],
			['shaders-glsl.js', size(60, 21, 9)],
			['shaders-glsl-draw-index.js', size(61, 20, 10)],
		]);
		const downloads = [
			{ mode: 'WebGPU', parts: ['page.js'], shaders: 'shaders-wgsl' },
			{ mode: 'WebGL2', parts: ['page.js'], shaders: 'shaders-glsl' },
		];
		expect(downloadSizes(sizes, downloads)).toEqual([
			{ mode: 'WebGPU', size: size(130, 58, 45) },
			{ mode: 'WebGL2', size: size(161, 71, 50) },
		]);
	});

	it("counts no feature's shader module, which loads on first use", () => {
		const sizes = new Map([
			['page.js', size(100, 50, 40)],
			['shaders-wgsl.js', size(30, 8, 5)],
			['shaders-sprites-wgsl.js', size(90, 30, 20)],
		]);
		const downloads = [{ mode: 'pipelined', parts: ['page.js'], shaders: 'shaders-' }];
		expect(downloadSizes(sizes, downloads)).toEqual([
			{ mode: 'pipelined', size: size(130, 58, 45) },
		]);
	});
});

describe('checkStartFiles', () => {
	const page = built(
		'src-A1.js',
		['page/engine.ts'],
		'import{t}from"./text-B1.js";import("./late-L1.js")',
	);
	const text = built('text-B1.js', ['host/services/text.ts'], 'import"./deep-C1.js";');
	const deep = built('deep-C1.js', ['shared/deep.ts']);
	const late = built('late-L1.js', ['scene/late.ts']);
	const shader = built(
		'shaders-wgsl-S1.js',
		['generated/shaders-wgsl.js'],
		'import"./words-D1.js";',
	);
	const words = built('words-D1.js', ['generated/words.ts']);
	const files = [page, text, deep, late, shader, words];
	const found = new Map([
		['page.js', page],
		['page-text.js', text],
		['page-deep.js', deep],
		['page-late.js', late],
	]);
	const mode = (parts: string[]) => [{ mode: 'pipelined', parts, shaders: 'shaders-wgsl' }];

	it('accepts a download that counts every file that its start imports at once', () => {
		const parts = ['page.js', 'page-text.js', 'page-deep.js'];
		expect(checkStartFiles(files, found, mode(parts))).toEqual([]);
	});

	it('refuses a download that leaves out a file of the engine, however deep the import', () => {
		expect(() => checkStartFiles(files, found, mode(['page.js', 'page-text.js']))).toThrow(
			/page-deep\.js \(deep-C1\.js\) in pipelined/,
		);
		expect(() => checkStartFiles(files, found, mode(['page.js', 'page-deep.js']))).toThrow(
			/page-text\.js \(text-B1\.js\) in pipelined/,
		);
	});

	it("follows the imports of the mode's shader file too, and names a file that is no part", () => {
		const withShader = new Map([...found, ['shaders-wgsl.js', shader]]);
		const parts = ['page.js', 'page-text.js', 'page-deep.js'];
		expect(() => checkStartFiles(files, withShader, mode(parts))).toThrow(/words-D1\.js/);
	});

	it("returns the bundler's own helpers, which hold no engine code", () => {
		const helped = built('src-A1.js', ['page/engine.ts'], 'import{_}from"./preload-helper-H1.js"');
		expect(checkStartFiles([helped], new Map([['page.js', helped]]), mode(['page.js']))).toEqual([
			'preload-helper-H1.js',
		]);
	});

	it('refuses a shared part that no other file of the start imports at once, as it loads later', () => {
		const parts = ['page.js', 'page-text.js', 'page-deep.js', 'page-late.js'];
		const shared = (names: string[]) => [
			{ mode: 'pipelined', parts, shaders: 'shaders-wgsl', shared: names },
		];
		expect(checkStartFiles(files, found, shared(['page-deep.js']))).toEqual([]);
		expect(() => checkStartFiles(files, found, shared(['page-deep.js', 'page-late.js']))).toThrow(
			/page-late\.js \(late-L1\.js\) in pipelined/,
		);
	});

	it('refuses a module that only the sketch uses in a file of the start that does not run it', () => {
		const runner = built('runner-R1.js', ['sketch/runner.ts', 'sketch/quality.ts']);
		const parts = new Map([...found, ['page-sketch-runner.js', runner]]);
		const start = ['page.js', 'page-text.js', 'page-deep.js'];
		// The runner's own file, which the start loads where the sketch runs on the page, may hold it.
		expect(
			checkStartFiles([...files, runner], parts, mode([...start, 'page-sketch-runner.js'])),
		).toEqual([]);
		// A value that the page's start imports brings either module into the page's own file.
		for (const [module, refusal] of [
			['quality/budget.ts', /quality\/budget\.ts in page\.js \(src-A1\.js\) in pipelined/],
			['sketch/quality.ts', /sketch\/quality\.ts in page\.js \(src-A1\.js\) in pipelined/],
		] as const) {
			const hoisted = built('src-A1.js', ['page/engine.ts', module], page.text);
			expect(() =>
				checkStartFiles(
					[hoisted, text, deep],
					new Map([...found, ['page.js', hoisted]]),
					mode(start),
				),
			).toThrow(refusal);
		}
	});

	it('refuses a file that the report does not know, which may hold engine code', () => {
		const glued = built('src-A1.js', ['page/engine.ts'], 'import{_}from"./null3d-G1.js"');
		expect(() =>
			checkStartFiles([glued], new Map([['page.js', glued]]), mode(['page.js'])),
		).toThrow(/null3d-G1\.js/);
	});
});

describe('DOWNLOADS', () => {
	it("gives each thread mode on each GPU path, with that path's renderers and shaders only", () => {
		const pipelined = DOWNLOADS.filter(({ mode }) => mode.startsWith('pipelined,'));
		expect(pipelined.map(({ mode, shaders }) => [mode, shaders])).toEqual([
			['pipelined, WebGPU', 'shaders-wgsl'],
			['pipelined, WebGL2', 'shaders-glsl'],
		]);
		expect(pipelined[0]?.parts).toContain('render-worker-webgpu.js');
		expect(pipelined[0]?.parts).not.toContain('render-worker-webgl2.js');
		expect(pipelined[1]?.parts).toContain('render-worker-webgl2.js');
		// Every WebGL2 start asks for the hidden draws before its first frame, and no WebGPU start.
		for (const { mode, parts } of DOWNLOADS)
			expect(parts.filter((part) => part.endsWith('-warm-draws.js'))).toHaveLength(
				mode.endsWith(', WebGL2') ? 1 : 0,
			);
		for (const { parts } of DOWNLOADS) {
			const shared = parts.filter((part) => part.endsWith('-gpu-shared.js'));
			expect(shared).toHaveLength(1);
			const known = ENGINE_PARTS.map(({ name }) => name);
			for (const part of parts) expect(known).toContain(part);
		}
		expect(DOWNLOADS).toHaveLength(10);
	});
});

describe('ENGINE_PARTS', () => {
	it('names each part once', () => {
		// The report keeps each part that it finds by name, and skips a part whose name it already
		// holds, so a second part of one name is never looked for.
		const names = ENGINE_PARTS.map(({ name }) => name);
		expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([]);
	});
});

/**
 * The engine's modules that a start holds: the page's entry and the start's workers, with every
 * module that they import without waiting for a call, relative to the engine's source.
 */
function startModules(): Set<string> {
	const source = join(import.meta.dirname, '../..', ENGINE_SOURCE);
	const transpiler = new Bun.Transpiler({ loader: 'ts' });
	const found = new Set<string>();
	const queue: string[] = [];
	const add = (path: string) => {
		const file = path.endsWith('.ts')
			? path
			: [`${path}.ts`, `${path}/index.ts`].find((name) => existsSync(join(source, name)));
		if (file === undefined || found.has(file)) return;
		found.add(file);
		queue.push(file);
	};
	add('index.ts');
	for (const worker of ['sketch', 'render', 'job']) add(`workers/${worker}-worker.ts`);
	for (let file = queue.pop(); file !== undefined; file = queue.pop())
		for (const { kind, path } of transpiler.scanImports(readFileSync(join(source, file), 'utf8')))
			if (kind === 'import-statement' && path.startsWith('.'))
				add(posix.join(posix.dirname(file), path));
	return found;
}

describe('LATER_PARTS', () => {
	it('holds the parts that load on first use or after the first frame, and no part of a start', () => {
		const names = LATER_PARTS.map(({ name }) => name);
		expect(names).toContain('page-gltf.js');
		expect(names).toContain('gltf-worker.js');
		expect(names).toContain('sketch-worker-ktx2.js');
		expect(names).toContain('page-stats-overlay.js');
		expect(names).toContain('sketch-worker-preset-check.js');
		for (const { parts } of DOWNLOADS) for (const part of parts) expect(names).not.toContain(part);
	});

	it(
		'marks each part whose module the start imports, which every page downloads',
		() => {
			const start = startModules();
			expect(start.has('page/engine.ts')).toBe(true);
			const unmarked = LATER_PARTS.filter(
				({ module, alsoInStart }) => !alsoInStart && start.has(module),
			);
			expect(unmarked.map(({ name }) => name)).toEqual([]);
			// It reads every module of the start, which takes seconds on a loaded machine.
		},
		scaledBudget(30_000),
	);

	it('marks the preset check as the only part that loads after the first frame', () => {
		const after = LATER_PARTS.filter(({ afterFirstFrame }) => afterFirstFrame);
		expect(after.map(({ module }) => module)).toEqual([
			'sketch/preset-check.ts',
			'sketch/preset-check.ts',
		]);
	});
});

describe('budgetProblems', () => {
	const downloads = [{ mode: 'pipelined', parts: ['page.js', 'worker.js'], shaders: 'shaders-' }];
	const later = [{ name: 'page-gltf.js', module: 'scene/gltf.ts', loadedBy: 'page.js' }];
	/** Sizes whose start and later part are `start` and `chunk` in each column. */
	const sizes = (start: SizeEntry, chunk: SizeEntry) =>
		new Map([
			['page.js', size(start.raw - 1000, start.gzip - 1000, start.brotli - 1000)],
			['worker.js', size(600)],
			['shaders-wgsl.js', size(400)],
			['page-gltf.js', chunk],
		]);
	const plus = (budget: SizeEntry, extra: Partial<SizeEntry>) =>
		size(
			budget.raw + (extra.raw ?? 0),
			budget.gzip + (extra.gzip ?? 0),
			budget.brotli + (extra.brotli ?? 0),
		);

	it("passes a start and a later part at their budgets, with the owner's Brotli figures", () => {
		// The owner raised the start's Brotli budget by the growth measured at the end of the work.
		expect(START_BUDGET).toEqual({ raw: 3_840 * 1024, gzip: 500 * 1024, brotli: 300 * 1024 });
		expect(LATER_BUDGET).toEqual({ raw: 80 * 1024, gzip: 28 * 1024, brotli: 22 * 1024 });
		expect(budgetProblems(sizes(START_BUDGET, LATER_BUDGET), downloads, later)).toEqual([]);
	});

	it('names a start over its budget, and a later part over its own, which no start counts', () => {
		expect(
			budgetProblems(
				sizes(plus(START_BUDGET, { brotli: 1 }), plus(LATER_BUDGET, { brotli: 1 })),
				downloads,
				later,
			),
		).toEqual([
			`the engine JavaScript that a page downloads at its start in pipelined mode is ${(START_BUDGET.brotli + 1).toLocaleString('en-US')} bytes after Brotli, over its ${START_BUDGET.brotli / 1024} KB budget set in tools/lib/size-report.ts`,
			`js/page-gltf.js, which loads after the start, is ${(LATER_BUDGET.brotli + 1).toLocaleString('en-US')} bytes after Brotli, over its ${LATER_BUDGET.brotli / 1024} KB budget set in tools/lib/size-report.ts`,
		]);
	});

	it('names each column over its budget: gzip for gzip hosts, raw for hosts that send files as they are', () => {
		const problems = budgetProblems(
			sizes(plus(START_BUDGET, { gzip: 1 }), plus(LATER_BUDGET, { raw: 1 })),
			downloads,
			later,
		);
		expect(problems).toEqual([
			`the engine JavaScript that a page downloads at its start in pipelined mode is ${(START_BUDGET.gzip + 1).toLocaleString('en-US')} bytes after gzip, over its ${START_BUDGET.gzip / 1024} KB budget set in tools/lib/size-report.ts`,
			`js/page-gltf.js, which loads after the start, is ${(LATER_BUDGET.raw + 1).toLocaleString('en-US')} bytes uncompressed, over its ${LATER_BUDGET.raw / 1024} KB budget set in tools/lib/size-report.ts`,
		]);
	});

	it("names a feature's shader module over its budget in a column, which no start counts", () => {
		expect(FIRST_USE_SHADER_BUDGET.brotli).toBe(128 * 1024);
		const within = sizes(START_BUDGET, LATER_BUDGET);
		within.set('shaders-bloom-wgsl.js', FIRST_USE_SHADER_BUDGET);
		expect(budgetProblems(within, downloads, later)).toEqual([]);
		within.set('shaders-bloom-wgsl.js', plus(FIRST_USE_SHADER_BUDGET, { brotli: 1 }));
		expect(budgetProblems(within, downloads, later)).toEqual([
			`js/shaders-bloom-wgsl.js, the shader builds of a feature that loads on first use, is ${(FIRST_USE_SHADER_BUDGET.brotli + 1).toLocaleString('en-US')} bytes after Brotli, over its ${FIRST_USE_SHADER_BUDGET.brotli / 1024} KB budget set in tools/lib/size-report.ts`,
		]);
	});

	it('gives two first-use shader files more uncompressed room, and no other file', () => {
		// The owner raised these two figures for the generated GLSL of the directional lights' loop.
		const drawIndex =
			'shaders-area-lights-and-coat-sheen-and-displacement-and-row-values-glsl-draw-index-tone-map-half.js';
		const noDrawIndex =
			'shaders-area-lights-and-coat-sheen-and-displacement-and-row-values-glsl-tone-map-half.js';
		const other = 'shaders-area-lights-glsl-draw-index-half.js';
		const raisedRaw = FIRST_USE_SHADER_BUDGET.raw + 16 * 1024;
		expect(FIRST_USE_SHADER_BUDGET.raw).toBe(8_192 * 1024);
		expect(Object.keys(FIRST_USE_SHADER_RAW_RAISE).sort()).toEqual([drawIndex, noDrawIndex].sort());
		for (const name of [drawIndex, noDrawIndex])
			expect(firstUseShaderBudget(name)).toEqual({
				...FIRST_USE_SHADER_BUDGET,
				raw: raisedRaw,
			});
		expect(firstUseShaderBudget(other)).toEqual(FIRST_USE_SHADER_BUDGET);

		// A file at the raised figure passes for the two, and the same figure fails for the rest.
		const within = new Map([
			[drawIndex, size(raisedRaw, 1, 1)],
			[noDrawIndex, size(raisedRaw, 1, 1)],
			[other, size(raisedRaw, 1, 1)],
		]);
		expect(budgetProblems(within, downloads, [])).toEqual([
			`js/${other}, the shader builds of a feature that loads on first use, is ${raisedRaw.toLocaleString('en-US')} bytes uncompressed, over its ${FIRST_USE_SHADER_BUDGET.raw / 1024} KB budget set in tools/lib/size-report.ts`,
		]);

		// The compressed figures stay at the standard limits, and the raise stops at its figure.
		const over = new Map([
			[
				drawIndex,
				size(raisedRaw + 1, FIRST_USE_SHADER_BUDGET.gzip + 1, FIRST_USE_SHADER_BUDGET.brotli + 1),
			],
		]);
		expect(budgetProblems(over, downloads, [])).toEqual([
			`js/${drawIndex}, the shader builds of a feature that loads on first use, is ${(raisedRaw + 1).toLocaleString('en-US')} bytes uncompressed, over its ${raisedRaw / 1024} KB budget set in tools/lib/size-report.ts`,
			`js/${drawIndex}, the shader builds of a feature that loads on first use, is ${(FIRST_USE_SHADER_BUDGET.gzip + 1).toLocaleString('en-US')} bytes after gzip, over its ${FIRST_USE_SHADER_BUDGET.gzip / 1024} KB budget set in tools/lib/size-report.ts`,
			`js/${drawIndex}, the shader builds of a feature that loads on first use, is ${(FIRST_USE_SHADER_BUDGET.brotli + 1).toLocaleString('en-US')} bytes after Brotli, over its ${FIRST_USE_SHADER_BUDGET.brotli / 1024} KB budget set in tools/lib/size-report.ts`,
		]);
	});

	it('gives a generated combination table more raw room and the same compressed limits', () => {
		const tables = [
			{
				name: 'page-shaders-glsl-combos.js',
				module: 'generated/shaders-glsl-combos.ts',
				loadedBy: 'page.js',
			},
		];
		expect(COMBOS_BUDGET.raw).toBe(96 * 1024);
		expect(COMBOS_BUDGET.gzip).toBe(24 * 1024);
		expect(COMBOS_BUDGET.brotli).toBe(16 * 1024);
		// A table past the shared raw figure is within its own, which is what the translucency
		// builds asked for.
		const within = new Map([
			['page-shaders-glsl-combos.js', size(LATER_BUDGET.raw + 12 * 1024, 8 * 1024, 7 * 1024)],
		]);
		expect(budgetProblems(within, downloads, tables)).toEqual([]);
		// Its compressed figures stay at the shared limits.
		const over = new Map([
			[
				'page-shaders-glsl-combos.js',
				size(COMBOS_BUDGET.raw + 1, COMBOS_BUDGET.gzip + 1, COMBOS_BUDGET.brotli + 1),
			],
		]);
		expect(budgetProblems(over, downloads, tables)).toEqual([
			`js/page-shaders-glsl-combos.js, which loads after the start, is ${(COMBOS_BUDGET.raw + 1).toLocaleString('en-US')} bytes uncompressed, over its ${COMBOS_BUDGET.raw / 1024} KB budget set in tools/lib/size-report.ts`,
			`js/page-shaders-glsl-combos.js, which loads after the start, is ${(COMBOS_BUDGET.gzip + 1).toLocaleString('en-US')} bytes after gzip, over its ${COMBOS_BUDGET.gzip / 1024} KB budget set in tools/lib/size-report.ts`,
			`js/page-shaders-glsl-combos.js, which loads after the start, is ${(COMBOS_BUDGET.brotli + 1).toLocaleString('en-US')} bytes after Brotli, over its ${COMBOS_BUDGET.brotli / 1024} KB budget set in tools/lib/size-report.ts`,
		]);
	});

	it("holds a table of shared paragraphs to a feature shader file's limits", () => {
		// A table loads with the first feature whose device modules of its kind name it, so no
		// start counts it.
		for (const name of [
			'shader-paragraphs-glsl.js',
			'shader-paragraphs-glsl-draw-index.js',
			'shader-paragraphs-wgsl-half.js',
		])
			expect(isFirstUseShaderPart(name)).toBe(true);
		expect(isParagraphTable('shaders-glsl.js')).toBe(false);
		const within = sizes(START_BUDGET, LATER_BUDGET);
		within.set('shader-paragraphs-glsl-draw-index.js', FIRST_USE_SHADER_BUDGET);
		expect(budgetProblems(within, downloads, later)).toEqual([]);
		within.set(
			'shader-paragraphs-glsl-draw-index.js',
			plus(FIRST_USE_SHADER_BUDGET, { brotli: 1 }),
		);
		expect(budgetProblems(within, downloads, later)).toEqual([
			`js/shader-paragraphs-glsl-draw-index.js, the shader builds of a feature that loads on first use, is ${(FIRST_USE_SHADER_BUDGET.brotli + 1).toLocaleString('en-US')} bytes after Brotli, over its ${FIRST_USE_SHADER_BUDGET.brotli / 1024} KB budget set in tools/lib/size-report.ts`,
		]);
	});
});

describe('budgetWarnings', () => {
	const downloads = [{ mode: 'pipelined', parts: ['page.js'], shaders: 'shaders-' }];
	/** A size map whose start holds `brotli` bytes. */
	const start = (brotli: number) =>
		new Map([['page.js', size(brotli - 5_000, brotli - 5_000, brotli)]]);
	const near = Math.floor(START_BUDGET.brotli * 0.97);

	it('warns about a start past 97% of its budget, and leaves a smaller one alone', () => {
		expect(budgetWarnings(start(Math.floor(START_BUDGET.brotli * 0.5)), downloads)).toEqual([]);
		expect(budgetWarnings(start(near), downloads)).toEqual([]);
		expect(budgetWarnings(start(near + 1), downloads)).toEqual([
			`the engine JavaScript that a page downloads at its start in pipelined mode is ${(near + 1).toLocaleString('en-US')} bytes after Brotli, past 97% of its ${START_BUDGET.brotli / 1024} KB budget, with ${(START_BUDGET.brotli - near - 1).toLocaleString('en-US')} bytes left`,
		]);
	});

	it('leaves a start over its budget to budgetProblems', () => {
		expect(budgetWarnings(start(START_BUDGET.brotli + 1), downloads)).toEqual([]);
	});

	it('warns about each budgeted file past 97% of its budget in a column, as for a start', () => {
		const file = 'shaders-area-lights-glsl-draw-index-half.js';
		const raw = Math.floor(FIRST_USE_SHADER_BUDGET.raw * 0.998);
		const sizes = new Map([
			...start(Math.floor(START_BUDGET.brotli * 0.5)),
			[file, size(raw, FIRST_USE_SHADER_BUDGET.gzip / 2, FIRST_USE_SHADER_BUDGET.brotli / 2)],
		]);
		expect(budgetWarnings(sizes, downloads, [])).toEqual([
			`js/${file}, the shader builds of a feature that loads on first use, is ${raw.toLocaleString('en-US')} bytes uncompressed, past 97% of its ${FIRST_USE_SHADER_BUDGET.raw / 1024} KB budget, with ${(FIRST_USE_SHADER_BUDGET.raw - raw).toLocaleString('en-US')} bytes left`,
		]);
		sizes.set(
			file,
			size(
				FIRST_USE_SHADER_BUDGET.raw + 1,
				FIRST_USE_SHADER_BUDGET.gzip / 2,
				FIRST_USE_SHADER_BUDGET.brotli / 2,
			),
		);
		expect(budgetWarnings(sizes, downloads, [])).toEqual([]);
		expect(budgetProblems(sizes, downloads, [])).toHaveLength(1);
	});
});
