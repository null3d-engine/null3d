import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import { moduleShare, wgslModules } from '../../../tools/lib/wgsl-modules';
import { CompilerPool } from './compile-pool';
import { buildSets, importOf, listedSetModule, loadBuilds, setModule } from './material-builds';
import {
	LOAD_BUILDS,
	narrowShaderPack,
	ShaderPack,
	templateLiteral,
	UNPACK,
	unpackShaderModule,
} from './pack';
import { ShaderCache, shaderCacheOff } from './shader-cache';
import type { ShaderCompiler } from './shader-compiler';
import type {
	CompiledEffect,
	CompiledMaterial,
	CompiledShader,
	CompiledSkyLayer,
	CompiledToneCurve,
	CompiledWgsl,
	GlslProgram,
	ShaderVariant,
} from './shader-types';
import { compileLiteral, compileWgslFile, findTaggedWgsl } from './wgsl';

/** Library text that every build shares, as the engine's standard material's builds do. */
const LIBRARY = Array.from(
	{ length: 40 },
	(_, i) =>
		`fn library_${i}(x: f32) -> f32 {\n    let a = x * ${i}.0;\n    let b = a + 0.5;\n    return a * b;\n}`,
).join('\n');

/** A GLSL stage whose text holds the library and a line of its own. */
const stage = (own: string) => ({
	source: `#version 300 es\n${LIBRARY}\nvoid main() {\n    ${own};\n}\n`,
	uniformBlocks: [{ name: 'Frame', group: 0, binding: 0 }],
	textures: [],
});

/** One variant of a material, for both GPU paths. */
function variant(permutation: number): ShaderVariant {
	const main: GlslProgram = {
		vertex: stage(`v${permutation}`),
		fragment: stage(`f${permutation}`),
	};
	return {
		permutation,
		wgsl: {
			source: `${LIBRARY}\n@fragment fn fs_${permutation}() {}\n`,
			pipelines: { main: { vertex: 'vs', fragment: `fs_${permutation}` } },
		},
		glsl: { main },
	};
}

/** A custom material with many variants that share their library text. */
function material(variants: number): CompiledMaterial {
	return {
		kind: 'material',
		functions: ['surface'],
		uniforms: [{ name: 'tint', type: 'vec3f', offset: 0 }],
		textures: [],
		variants: Object.fromEntries(
			Array.from({ length: variants }, (_, i) => [`standard_${i}`, variant(i)]),
		),
		locations: [0, 1],
		attributes: 0,
		baseColor: true,
		objectIds: false,
		sceneDepth: false,
		alpha: false,
		shapesDepth: false,
	};
}

/** The folders of the modules that the tests ran. */
const folders: string[] = [];
afterAll(() => {
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/**
 * Runs a module's code and returns what it exports by default. Each module gets a folder of its
 * own, since Bun keeps what it read of a folder when it resolved an earlier import there.
 */
async function run(code: string, others: Record<string, string> = {}): Promise<unknown> {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-pack-'));
	folders.push(folder);
	for (const [name, text] of Object.entries(others)) writeFileSync(join(folder, name), text);
	const file = join(folder, 'module.mjs');
	writeFileSync(file, code);
	return ((await import(file)) as { default: unknown }).default;
}

describe('ShaderPack', () => {
	it('gives back every value of the compiled shaders when the module runs', async () => {
		const pack = new ShaderPack();
		const a = material(12);
		const b = material(5);
		const code = `export default [${pack.value(a)}, ${pack.value(b, 'sketch.ts:1')}];\n${pack.unpacker()}`;
		expect(await run(code)).toEqual([a, { ...b, hot: 'sketch.ts:1' }]);
	});

	it('keeps shared text once, so the module is a small part of the full values', () => {
		const pack = new ShaderPack();
		const shader = material(64);
		const code = `export default ${pack.value(shader)};\n${pack.unpacker()}`;
		expect(code.length).toBeLessThan(JSON.stringify(shader).length / 10);
	});

	it('works for a shader that the module uses before the function is declared', async () => {
		const pack = new ShaderPack();
		const shader = material(2);
		const code = `const first = ${pack.value(shader)};\nexport default first.variants.standard_1.glsl.main.fragment.source;\n${pack.unpacker()}`;
		expect(await run(code)).toBe(stage('f1').source);
	});

	it("builds the text of the GPU path that the page reads, and never the other path's", async () => {
		const pack = new ShaderPack();
		const shader = material(3);
		const code = `const shader = ${pack.value(shader)};\nconst wgsl = shader.variants.standard_2.wgsl.source;\nexport default [wgsl, ${UNPACK}.paths.map((path) => path.tables !== undefined)];\n${pack.unpacker()}`;
		expect(await run(code)).toEqual([variant(2).wgsl?.source, [true, false]]);
	});

	it('gives a material whose builds load on first use a function that imports its share of a set', async () => {
		const pack = new ShaderPack();
		const shader = material(2);
		const set = new ShaderPack();
		const records = [{}, { standard_skin: variant(7) }];
		const code = `export default ${pack.value(shader, undefined, 1, 'material')};\n${pack.unpacker()}\nfunction ${LOAD_BUILDS}(kind, target, set) {\n\treturn import('./set.mjs').then((module) => ({ default: kind + ' ' + target + ' ' + set === 'material wgsl 64' ? module.default : [] }));\n}\n`;
		const setCode = `export default ${set.value(records)};\n${set.unpacker()}`;
		const loaded = (await run(code, { 'set.mjs': setCode })) as CompiledMaterial;
		const { builds, ...rest } = loaded;
		expect(rest).toEqual(shader);
		expect(await builds?.('wgsl', 64)).toEqual(records[1] as Record<string, ShaderVariant>);
		expect(await builds?.('glsl', 0)).toEqual({});
	});

	it('gives back the same values from template literals, whatever characters the text holds', async () => {
		const pack = new ShaderPack(templateLiteral);
		const shader = material(3);
		// Each character that a template literal treats as its own: a backtick, a substitution's
		// start, a backslash, and line ends.
		const odd = ['let a = `b $', '{c}`; // \\ \\` $ {d} \u2028\r\n\t"e"'].join('');
		const built = variant(1);
		const changed: CompiledMaterial = {
			...shader,
			variants: {
				...shader.variants,
				standard_1: { ...built, wgsl: { source: odd, pipelines: built.wgsl?.pipelines ?? {} } },
			},
		};
		const code = `export default ${pack.value(changed)};\n${pack.unpacker()}`;
		expect(code).not.toContain('\\"blocks\\"');
		expect(await run(code)).toEqual(changed);
		const json = new ShaderPack();
		expect(code.length).toBeLessThan(
			`export default ${json.value(changed)};\n${json.unpacker()}`.length,
		);
	});

	it('needs no function in a module without compiled shaders', () => {
		const pack = new ShaderPack();
		expect(pack.empty).toBe(true);
		pack.value(material(1));
		expect(pack.empty).toBe(false);
		expect(pack.unpacker()).toContain(`function ${UNPACK}(`);
	});
});

describe('narrowShaderPack', () => {
	/** A whole shader with both paths, as the compiler gives one before the build drops a path. */
	function whole(permutation: number): CompiledShader {
		return { kind: 'shader', webgpu: variant(permutation), webgl2: variant(permutation) };
	}

	it('drops the WebGL2 record and the GLSL text of a whole shader', async () => {
		const pack = new ShaderPack();
		const shader = whole(0);
		const code = `export default ${pack.value(shader)};\n${pack.unpacker()}`;
		const narrowed = narrowShaderPack(code, 'sky.wgsl');
		expect(narrowed).not.toContain('#version 300 es');
		const loaded = (await run(narrowed)) as CompiledShader;
		expect(loaded.webgl2).toBeNull();
		expect(loaded.webgpu.wgsl?.source).toBe(shader.webgpu.wgsl?.source);
	});

	it('drops the GLSL builds of every record of a set', async () => {
		const records: Record<string, ShaderVariant>[] = [
			{ standard_0: variant(0) },
			{ standard_1: variant(1) },
		];
		const narrowed = narrowShaderPack(setModule(records), 'materials.js');
		expect(narrowed).not.toContain('#version 300 es');
		const loaded = (await run(narrowed)) as Record<string, ShaderVariant>[];
		expect(loaded[0]?.standard_0?.glsl).toBeNull();
		expect(loaded[0]?.standard_0?.wgsl).toEqual(records[0]?.standard_0?.wgsl);
	});

	it('leaves out each build and piece that WebGL2 alone has, whatever its name', async () => {
		const piece = { items: ['fn run() {}'], run: 'run' };
		const glslPiece = { ...piece, uniformBlocks: [], textures: [] };
		const webgpu = { permutation: 0, wgsl: piece, glsl: null };
		const pieces = {
			webgpu,
			webgpu_depth_multisampled: { ...webgpu, permutation: 4 },
			webgl2: { permutation: 0, wgsl: null, glsl: glslPiece },
		};
		const { wgsl, glsl } = variant(0);
		const variants = {
			webgpu: { permutation: 0, wgsl, glsl: null },
			webgl2: { permutation: 0, wgsl: null, glsl },
		};
		const effect: CompiledEffect = {
			kind: 'effect',
			uniforms: [],
			depth: true,
			bloom: false,
			joins: true,
			textures: [],
			variants: {},
			pieces: { group: pieces, fold: { ...pieces, webgpu: { ...webgpu, glsl: glslPiece } } },
		};
		const curve: CompiledToneCurve = { kind: 'toneCurve', variants: {}, pieces: effect.pieces };
		const sky: CompiledSkyLayer = { kind: 'skyLayer', variants, map: variants };
		const pack = new ShaderPack();
		const values = [effect, curve, sky].map((shader) => pack.value(shader)).join(', ');
		const code = `export default [${values}];\n${pack.unpacker()}`;
		const narrowed = narrowShaderPack(code, 'sky.wgsl');
		const { webgl2: _, ...kept } = pieces;
		const keptPieces = { group: kept, fold: kept };
		const { webgl2: __, ...keptVariants } = variants;
		expect(await run(narrowed)).toEqual([
			{ ...effect, pieces: keptPieces },
			{ ...curve, pieces: keptPieces },
			{ ...sky, variants: keptVariants, map: keptVariants },
		]);
		// The plugin narrows a project's own WGSL file that its compile narrowed already.
		expect(narrowShaderPack(narrowed, 'sky.wgsl')).toBe(narrowed);
	});

	it('removes the loader entries of the GLSL sets, so their modules are never imported', () => {
		const sets = buildSets([{ kind: 'material', variants: material(2).variants }]);
		const loader = loadBuilds(sets, (name) => importOf(`./${name}.js`));
		expect(loader).toContain('"material glsl ');
		const pack = new ShaderPack();
		const code = `export default ${pack.value(material(1))};\n${pack.unpacker()}${loader}`;
		const narrowed = narrowShaderPack(code, 'materials.js');
		expect(narrowed).not.toContain('"material glsl ');
		expect(narrowed).toContain('"material wgsl ');
	});

	it('refuses a module that is not in the packed form', () => {
		expect(() => narrowShaderPack('export default 1;\n', 'yours.js')).toThrow(
			/cannot drop the WebGL2 builds of yours\.js/,
		);
	});
});

describe('listedSetModule', () => {
	/** A set of two materials' builds, of the words 0, 1, 16 and 17 between them. */
	const records: Record<string, ShaderVariant>[] = [
		{ standard_0: variant(0), standard_16: variant(16) },
		{ standard_1: variant(1), standard_17: variant(17) },
	];
	/** Keeps the words 0 and 16, as a list of those words does. */
	const listed = (word: number) => word === 0 || word === 16;

	it('keeps the builds of the listed words alone, with their text, and drops the rest', async () => {
		const narrowed = listedSetModule(setModule(records), 'water.wgsl-material-glsl-0.js', listed);
		expect(narrowed).toBeDefined();
		const loaded = (await run(narrowed as string)) as Record<string, ShaderVariant>[];
		expect(Object.keys(loaded[0] ?? {})).toEqual(['standard_0', 'standard_16']);
		expect(loaded[1]).toEqual({});
		expect(loaded[0]?.standard_16?.wgsl).toEqual(records[0]?.standard_16?.wgsl);
		expect(loaded[0]?.standard_16?.glsl).toEqual(records[0]?.standard_16?.glsl);
		// The text that only the dropped builds used goes with them.
		expect(narrowed).not.toContain('fs_17');
		expect(narrowed).not.toContain('f1;');
		expect((narrowed as string).length).toBeLessThan(setModule(records).length);
	});

	it('leaves a set that keeps every build, and a module of compiled shaders, as they are', () => {
		expect(listedSetModule(setModule(records), 'set.js', () => true)).toBeUndefined();
		const pack = new ShaderPack();
		const code = `export default ${pack.value(material(2))};\n${pack.unpacker()}`;
		expect(listedSetModule(code, 'water.wgsl.js', () => false)).toBeUndefined();
	});

	it('narrows a set that a build for WebGPU alone has already narrowed', async () => {
		const webgpu = narrowShaderPack(setModule(records), 'set.js');
		const narrowed = listedSetModule(webgpu, 'set.js', listed) as string;
		expect(narrowed).not.toContain('#version 300 es');
		const loaded = (await run(narrowed)) as Record<string, ShaderVariant>[];
		expect(loaded[0]?.standard_0?.glsl).toBeNull();
		expect(loaded[0]?.standard_0?.wgsl).toEqual(records[0]?.standard_0?.wgsl);
	});

	it('reads a set whose text runs to megabytes, as a large material makes', () => {
		// One block of text of a few megabytes, with escapes all through it, in each path's table.
		const long = `fn big() {\n${'    let s = "x\\n";\n'.repeat(200_000)}}`;
		const big = (permutation: number): ShaderVariant => {
			const built = variant(permutation);
			const main = built.glsl?.main as GlslProgram;
			return {
				permutation,
				wgsl: { source: `${long}\n${permutation}`, pipelines: built.wgsl?.pipelines ?? {} },
				glsl: {
					main: { ...main, fragment: { ...main.fragment, source: `${long}\n${permutation}` } },
				},
			};
		};
		const code = setModule([{ standard_0: big(0), standard_1: big(1) }]);
		expect(code.length).toBeGreaterThan(4_000_000);
		const narrowed = listedSetModule(code, 'big.js', (word) => word === 0) as string;
		expect(narrowed).toBeDefined();
		expect(narrowed.length).toBeLessThan(code.length);
		expect(() => narrowShaderPack(code, 'big.js')).not.toThrow();
	});

	it('refuses a module that is not in the packed form', () => {
		expect(() => listedSetModule('export default 1;\n', 'yours.js', listed)).toThrow(
			/cannot keep the listed builds of yours\.js/,
		);
	});

	it('refuses a set whose kept build names a block of text that its table lacks', () => {
		const table = (value: object) => JSON.stringify(JSON.stringify(value));
		const build = (permutation: number) => ({
			permutation,
			wgsl: { source: 0, pipelines: {} },
			glsl: null,
		});
		const record = [{ lit_0: build(0), lit_1: build(1) }];
		const tables = [table({ blocks: [], lists: [[5]] }), table({ blocks: [], lists: [] })];
		const code = `export default ${UNPACK}(${table(record)});\n${UNPACK}.paths = [${tables.join(', ')}];\n`;
		expect(() => listedSetModule(code, 'damaged.js', (word) => word === 0)).toThrow(
			/cannot keep the listed builds of damaged\.js/,
		);
	});

	it('gives back every packed value, sources and all', () => {
		const pack = new ShaderPack();
		const shader = material(3);
		const code = `export default ${pack.value(shader)};\n${pack.unpacker()}`;
		expect(unpackShaderModule(code, 'water.wgsl.js', 'read')).toEqual([shader]);
	});
});

/**
 * `bun run test:shader-compiler` sets this. The compiler must be built first with `bun run build`,
 * so plain `bun run test` skips the test that compiles.
 */
const COMPILES = process.env.NULL3D_SHADER_COMPILER !== undefined;

/**
 * The share of the repository's modules that this run compiles, `k/n` for part k of n, as CI's
 * parts of the test take them, or every module without it.
 */
const SHARE = process.env.NULL3D_PACK_SHARE || undefined;

/** The parts that the modules split into, 1 without a share. */
const PARTS = SHARE ? Number(SHARE.split('/')[1]) : 1;

/**
 * The time that compiling every module of the repository may take on a CI runner. A part holds
 * more build weight since the Creek and Island work added its modules: 61.4 against 42.1, so a
 * part that took up to 7.1 minutes on main's cache takes up to about 10.5 minutes cold.
 */
const COMPILE_ALL_MS = scaledBudget(900_000);

/** A module's compiled shaders, as the plugin compiles them. Shaders that do not compile are left out. */
async function compiledShaders(file: string, compiler: ShaderCompiler): Promise<CompiledWgsl[]> {
	const code = readFileSync(file, 'utf8');
	const compiled = file.endsWith('.wgsl')
		? [await compileWgslFile(file, file, code, compiler)]
		: await Promise.all(
				findTaggedWgsl(code, file).map((literal) =>
					compileLiteral(literal, code, file, file, compiler),
				),
			);
	return compiled.flatMap((result) => ('shader' in result ? [result.shader] : []));
}

describe.skipIf(!COMPILES)('ShaderPack with the compiler', () => {
	const root = join(import.meta.dir, '../../..');
	// The test runs no dev server beside the compiles, so its pool takes every core. The compiles go
	// through the plugin's cache in the repository's own cache folder, whose entries name their
	// source and the compiler's version, so a run after a change to a few modules compiles only
	// theirs. Turning the build cache off compiles every one.
	const pool = new CompilerPool(availableParallelism());
	const compiler = new ShaderCache(() => root, pool, { disabled: shaderCacheOff });
	/** The modules whose compile or check has not ended. A run that stops early names them. */
	const open = new Set<string>();
	afterAll(async () => {
		if (open.size > 0) console.log(`not finished: ${[...open].join(', ')}`);
		await pool.close();
	});

	it(
		"gives back every byte of each compiled shader in the repository's modules",
		async () => {
			let full = 0;
			let packed = 0;
			let shaders = 0;
			const start = performance.now();
			const check = async (file: string) => {
				const values = await compiledShaders(join(root, file), compiler);
				// Modules that show a compile error, such as the error tests' sketches, carry no shader.
				if (values.length > 0) {
					const pack = new ShaderPack();
					const module = `export default [${values.map((value) => pack.value(value)).join(',\n')}];\n${pack.unpacker()}`;
					expect(await run(module)).toEqual(values);
					full += JSON.stringify(values).length;
					packed += module.length;
					shaders += values.length;
				}
				open.delete(file);
				// The compiles share the pool in the order of the modules, so the time since the start
				// tells which module a slow or stopped run spent its time on.
				const seconds = ((performance.now() - start) / 1000).toFixed(1);
				console.log(`${seconds} s: ${file}, ${values.length} shaders`);
			};
			const modules = moduleShare(wgslModules(root), SHARE);
			for (const file of modules) open.add(file);
			await Promise.all(modules.map(check));
			expect(shaders).toBeGreaterThan(Math.floor(30 / PARTS));
			console.log(
				`${shaders} compiled shaders: ${(full / 1e6).toFixed(1)} MB in full, ${(packed / 1e6).toFixed(1)} MB packed`,
			);
			expect(packed).toBeLessThan(full / 4);
		},
		COMPILE_ALL_MS,
	);
});
