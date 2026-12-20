import { describe, expect, it } from 'bun:test';
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { normalizePath } from 'vite';
import { fixture } from '../../../tools/lib/fixture';
import { ShaderCache } from './shader-cache';
import type { MaterialSource, ModuleSource, ShaderCompiler } from './shader-compiler';
import { WgslModules } from './wgsl-modules';

const FILES = {
	'shaders/bump.wgsl': '#define_import_path site::bump\n#import site::noise::{grain}\n// bump',
	'shaders/noise.wgsl': '#define_import_path site::noise\n// noise',
	'shaders/tint.wgsl': '#define_import_path site::tint\n// tint',
};
const LISTED = Object.keys(FILES);

/** A compiler that notes each compile that reaches it, and reads the import paths as they stand. */
class NotingCompiler implements ShaderCompiler {
	readonly requests: MaterialSource[] = [];
	/** The problem that each compile gives, once it is set. */
	problemIn: string | undefined;
	private answer(request: MaterialSource) {
		this.requests.push(request);
		const file = this.problemIn ?? null;
		const problem = { file, line: 2, column: 1, feature: null, message: 'bad', variants: [] };
		return Promise.resolve({ ok: false as const, problems: [problem] });
	}
	shader = (shader: MaterialSource) => this.answer(shader);
	material = (material: MaterialSource) => this.answer(material);
	effect = (effect: MaterialSource) => this.answer(effect);
	skyLayer = (layer: MaterialSource) => this.answer(layer);
	modules = async (modules: readonly ModuleSource[]) => ({
		ok: true as const,
		names: modules.map(({ source }) => /define_import_path (\S+)/.exec(source)?.[1] ?? ''),
	});
}

/** A project's shared modules, over a cache of the project when `cached` is true. */
function project(listed: readonly string[] = LISTED, cached = false) {
	const root = realpathSync(fixture(FILES));
	const inner = new NotingCompiler();
	const cache = new ShaderCache(() => root, inner, { version: 'test' });
	const name = (file: string) => relative(root, file);
	return { root, inner, shared: new WgslModules(root, listed, name, cached ? cache : inner) };
}

const request = (source: string): MaterialSource => ({ path: 'src/wall.wgsl', source });

/** A file of the project as Vite names it, with forward slashes on every system. */
const fileIn = (root: string, path: string) => normalizePath(join(root, path));

describe('the shared modules of a project', () => {
	it('gives each compile the modules that its WGSL reaches, and no others', async () => {
		const { inner, shared } = project();
		await shared.compiler.material(request('#import site::bump::{height}'));
		await shared.compiler.effect(request('#import site::{tint::warm, noise}'));
		await shared.compiler.skyLayer(request('#import null3d::math'));
		const paths = inner.requests.map(({ modules }) => modules?.map(({ path }) => path));
		expect(paths).toEqual([
			['shaders/bump.wgsl', 'shaders/noise.wgsl'],
			['shaders/noise.wgsl', 'shaders/tint.wgsl'],
			undefined,
		]);
		// A request that reaches no module is the request of a project that lists none.
		expect(inner.requests[2]).toEqual(request('#import null3d::math'));
	});

	it('compiles again only after an edit of a module that the WGSL reaches', async () => {
		const { root, inner, shared } = project(LISTED, true);
		const wall = request('#import site::bump::{height}');
		const compile = async () => {
			await shared.compiler.material(wall);
			return inner.requests.length;
		};
		const edit = (file: string) => {
			writeFileSync(join(root, file), `${FILES[file as keyof typeof FILES]} edited`);
			shared.changed();
		};
		expect(await compile()).toBe(1);
		expect(await compile()).toBe(1);
		edit('shaders/tint.wgsl');
		expect(await compile()).toBe(1);
		// The WGSL reaches this one through another module.
		edit('shaders/noise.wgsl');
		expect(await compile()).toBe(2);
		expect(inner.requests[1]?.modules?.[1]?.source).toEndWith('edited');
	});

	it('gives a problem in a module the file and the text of the module', async () => {
		const { root, inner, shared } = project();
		inner.problemIn = 'shaders/noise.wgsl';
		const result = await shared.compiler.material(request('#import site::bump'));
		expect(result.ok ? [] : result.problems.map(({ module }) => module)).toEqual([
			{ file: fileIn(root, 'shaders/noise.wgsl'), text: FILES['shaders/noise.wgsl'] },
		]);
	});

	it('names a listed file that it cannot read, and mends once the file is there', async () => {
		const { root, inner, shared } = project();
		rmSync(join(root, 'shaders/tint.wgsl'));
		const wall = request('#import null3d::math');
		const result = await shared.compiler.material(wall);
		expect(result.ok).toBe(false);
		const [problem] = result.ok ? [] : result.problems;
		expect(problem?.file).toBe('shaders/tint.wgsl');
		expect(problem?.message).toContain('`shaders.modules` option lists');
		expect(inner.requests).toEqual([]);
		// Any listed file's edit may mend the set, so the WGSL waits for each of them.
		const all = LISTED.map((path) => fileIn(root, path));
		expect(await shared.filesOf(wall.source)).toEqual(all);
		writeFileSync(join(root, 'shaders/tint.wgsl'), FILES['shaders/tint.wgsl']);
		shared.changed();
		expect(await shared.filesOf(wall.source)).toEqual([]);
		expect(await shared.filesOf('#import site::bump')).toEqual(all.slice(0, 2));
	});

	it('takes each way to write a path as the one file', () => {
		const { root, shared } = project(['./shaders/bump.wgsl', 'shaders/../shaders/bump.wgsl']);
		expect(shared.files).toEqual([fileIn(root, 'shaders/bump.wgsl')]);
		expect(shared.holds(fileIn(root, 'shaders/bump.wgsl'))).toBe(true);
		expect(shared.holds(fileIn(root, 'shaders/noise.wgsl'))).toBe(false);
	});

	it('checks the files again after a check that threw', async () => {
		const { inner, shared } = project();
		const check = inner.modules;
		let throws = 1;
		inner.modules = (modules) => {
			if (throws-- > 0) return Promise.reject(new Error('the compile worker stopped'));
			return check(modules);
		};
		const bump = request('#import site::bump');
		await expect(shared.compiler.material(bump)).rejects.toThrow('the compile worker stopped');
		await shared.compiler.material(bump);
		expect(inner.requests.map(({ modules }) => modules?.length)).toEqual([2]);
	});
});
