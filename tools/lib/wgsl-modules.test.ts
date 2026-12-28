import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
	ShaderCache,
	shaderCacheFolder,
	shaderCompilerVersion,
} from '../../packages/vite-plugin/src/shader-cache';
import type { ShaderCompiler } from '../../packages/vite-plugin/src/shader-compiler';
import { copyCompiles, moduleCompiles, servedWgslModules, wgslModules } from './wgsl-modules';

const ROOT = join(import.meta.dir, '../..');

describe("the packing test's modules", () => {
	it('are all among those that the sketch-shaders job compiles, so that the test compiles none', () => {
		const modules = wgslModules(ROOT);
		expect(modules.length).toBeGreaterThan(30);
		const served = new Set(servedWgslModules(ROOT));
		expect(modules.filter((path) => !served.has(path))).toEqual([]);
	});

	it('hold the WGSL files and the scripts with tagged WGSL, and no other file', () => {
		const modules = wgslModules(ROOT);
		expect(modules).toContain('examples/addons/car-paint/paint.wgsl');
		expect(modules).toContain('tests/pages/sketches/light-hooks-sketch.ts');
		for (const path of modules) expect(moduleCompiles(ROOT, path).length, path).toBeGreaterThan(0);
	});
});

const MADE: string[] = [];

afterEach(() => {
	for (const folder of MADE.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A folder with the given files. */
function folderOf(files: Readonly<Record<string, string>>): string {
	const root = mkdtempSync(join(tmpdir(), 'null3d-wgsl-modules-'));
	MADE.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

describe('copyCompiles', () => {
	const material = (color: string) => `fn surface(input: SurfaceInput) -> Surface { ${color} }`;
	const effect = 'fn effect(input: EffectInput) -> vec4f { return input.color; }';
	const FILES = {
		'examples/paint.wgsl': material('red'),
		'examples/warns.wgsl': material('warning'),
		'examples/breaks.wgsl': material('error'),
		'examples/new.wgsl': material('new'),
		'examples/rain/sketch.ts': `export const rain = /* wgsl */ \`${effect}\`;\n`,
		'tests/pages/other.wgsl': material('other'),
	};
	const problem = { file: 'x', line: 1, column: 1, feature: null, message: 'no', variants: [] };

	/** A compiler that counts its calls, and warns or fails when the WGSL says so. */
	function counting(): ShaderCompiler & { paths: string[] } {
		const paths: string[] = [];
		const answer = async (request: { path: string; source: string }) => {
			paths.push(request.path);
			if (request.source.includes('error')) return { ok: false, problems: [problem] };
			const warnings = request.source.includes('warning') ? [problem] : [];
			const built = { source: request.source, function: 'effect', variants: {} };
			return { ok: true, material: built, effect: built, warnings };
		};
		const kind = answer as never;
		return { paths, shader: kind, material: kind, effect: kind, skyLayer: kind, modules: kind };
	}

	/** Compiles the modules of `root` at `paths`, each named by `name`, through `compiler`. */
	async function compile(
		root: string,
		paths: readonly string[],
		compiler: ShaderCompiler,
	): Promise<void> {
		for (const path of paths) for (const one of moduleCompiles(root, path)) await one(compiler);
	}

	it("gives another project's build the results without a message, by the names that it asks for", async () => {
		const root = folderOf(FILES);
		// A website that holds the repository beside its own page, as a submodule does.
		const website = folderOf({ 'null3d/examples/paint.wgsl': FILES['examples/paint.wgsl'] });
		const site = join(website, 'site');
		// The checkout's cache holds every module but the new one.
		const held = Object.keys(FILES).filter((path) => !path.includes('new'));
		await compile(root, held, new ShaderCache(() => root, counting()));
		const before = readdirSync(shaderCacheFolder(root)).length;
		const counts = await copyCompiles(root, ['examples'], {
			project: site,
			version: 'packed',
			path: (path) => `../null3d/${path}`,
		});
		expect(counts).toEqual({ copied: 2, left: 3 });
		expect(readdirSync(shaderCacheFolder(site))).toHaveLength(2);
		// It adds nothing to the cache that it reads, not even for the module that this one lacks.
		expect(readdirSync(shaderCacheFolder(root))).toHaveLength(before);

		const compiler = counting();
		const build = new ShaderCache(() => site, compiler, { version: 'packed' });
		for (const [path, source] of Object.entries(FILES))
			if (path.endsWith('.wgsl')) await build.material({ path: `../null3d/${path}`, source });
		await build.effect({ path: '../null3d/examples/rain/sketch.ts', source: effect });
		// The results that name the file in a message compile again, under the project's own name.
		expect(compiler.paths).toEqual([
			'../null3d/examples/warns.wgsl',
			'../null3d/examples/breaks.wgsl',
			'../null3d/examples/new.wgsl',
			'../null3d/tests/pages/other.wgsl',
		]);
	});

	it('gives nothing to a project of another compiler', async () => {
		const root = folderOf(FILES);
		await compile(root, ['examples/paint.wgsl'], new ShaderCache(() => root, counting()));
		const site = folderOf({});
		await copyCompiles(root, ['examples'], {
			project: site,
			version: shaderCompilerVersion(root),
			path: (path) => path,
		});
		const compiler = counting();
		const build = new ShaderCache(() => site, compiler, { version: 'another' });
		await build.material({ path: 'examples/paint.wgsl', source: FILES['examples/paint.wgsl'] });
		expect(compiler.paths).toEqual(['examples/paint.wgsl']);
	});
});
