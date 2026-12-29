// The modules of WGSL that a project shares between its own shaders: the files that the plugin's
// `shaders.modules` option lists. Each starts with `#define_import_path site::bump`, and the
// project's other WGSL imports from it as from the engine's library. The shader compiler holds
// every rule of such a file. This file reads the files, and gives the compiler the modules that
// each WGSL reaches and no others, so the compiled shader's cache key covers their text, and an
// edit of any other module leaves the cached shader in place.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizePath } from 'vite';
import type { ModuleSource, ShaderCompiler, ShaderProblem } from './shader-compiler.ts';
import { contentKey } from './word-builds.ts';

/** One listed file, read and checked. */
interface SharedModule extends ModuleSource {
	/** The file's absolute path. */
	readonly file: string;
	/** The name of each part of its import path, as a whole word. */
	readonly parts: readonly RegExp[];
}

/** The listed files as they are now, or the problems that keep every one from use. */
type ModuleSet =
	| { readonly ok: true; readonly modules: readonly SharedModule[] }
	| { readonly ok: false; readonly problems: readonly ShaderProblem[] };

/**
 * The modules of `modules` that `source` reaches: those that its text names, and those that they
 * name in turn. WGSL names a module when it holds every part of the module's import path, so the
 * parts may sit apart, as in `#import site::{bump::height, noise}`. WGSL that holds the words for
 * another reason reaches a module that it does not use, which only compiles it again after an edit
 * of that module.
 */
function reachedFrom(source: string, modules: readonly SharedModule[]): SharedModule[] {
	const reached = new Set<SharedModule>();
	const texts = [source];
	for (let text = texts.pop(); text !== undefined; text = texts.pop())
		for (const module of modules) {
			if (reached.has(module) || !module.parts.every((part) => part.test(text ?? ''))) continue;
			reached.add(module);
			texts.push(module.source);
		}
	return modules.filter((module) => reached.has(module));
}

/** The project's shared modules, read once until a file changes. */
export class WgslModules {
	/** The absolute path of each listed file, with the path that messages name it by. */
	private readonly paths: ReadonlyMap<string, string>;
	private readonly inner: ShaderCompiler;
	private set: Promise<ModuleSet> | undefined;
	/**
	 * A compiler that adds the modules that each request's WGSL reaches to the request. When a
	 * listed file breaks a rule, every request gives that file's problems.
	 */
	readonly compiler: ShaderCompiler;

	/**
	 * `listed` are the option's paths, relative to `root`, and `name` gives the path that messages
	 * name a file by. `inner` compiles.
	 */
	constructor(
		root: string,
		listed: readonly string[],
		name: (file: string) => string,
		inner: ShaderCompiler,
	) {
		const files = listed.map((path) => normalizePath(resolve(root, path)));
		this.paths = new Map(files.map((file) => [file, name(file)]));
		this.inner = inner;
		const compile =
			<Request extends { readonly source: string }, Result extends { readonly ok: boolean }>(
				run: (request: Request) => Promise<Result | Failed>,
			) =>
			async (request: Request): Promise<Result | Failed> => {
				const set = await this.read();
				if (!set.ok) return set;
				const reached = reachedFrom(request.source, set.modules);
				if (reached.length === 0) return run(request);
				const modules = reached.map(({ path, source }) => ({ path, source }));
				const result = await run({ ...request, modules });
				return isFailed(result) ? located(result, reached) : result;
			};
		this.compiler = {
			shader: compile((shader) => inner.shader(shader)),
			material: compile((material) => inner.material(material)),
			effect: compile((effect) => inner.effect(effect)),
			skyLayer: compile((layer) => inner.skyLayer(layer)),
			modules: (modules) => inner.modules(modules),
		};
	}

	/** True for a file that the option lists. */
	holds(file: string): boolean {
		return this.paths.has(file);
	}

	/** Every listed file. */
	get files(): string[] {
		return [...this.paths.keys()];
	}

	/**
	 * The listed files that `source` reaches, whose edits change what it compiles to. An edit of any
	 * listed file may mend a set with a problem, so WGSL then reaches every one.
	 */
	async filesOf(source: string): Promise<string[]> {
		const set = await this.read();
		return set.ok ? reachedFrom(source, set.modules).map(({ file }) => file) : this.files;
	}

	/**
	 * The content key of `source` and the listed modules that it reaches, or undefined when a
	 * listed file has a problem. It matches the key that a build gives the same WGSL.
	 */
	async contentKey(source: string): Promise<string | undefined> {
		const set = await this.read();
		return set.ok ? contentKey(source, reachedFrom(source, set.modules)) : undefined;
	}

	/** Reads the files again at the next compile. */
	changed(): void {
		this.set = undefined;
	}

	/** The files as the last read found them. A read that throws is not kept, so the next tries again. */
	private read(): Promise<ModuleSet> {
		if (this.set === undefined) {
			const reading: Promise<ModuleSet> = this.load().catch((error: unknown) => {
				if (this.set === reading) this.set = undefined;
				throw error;
			});
			this.set = reading;
		}
		return this.set;
	}

	private async load(): Promise<ModuleSet> {
		const files: { file: string; path: string; source: string }[] = [];
		const problems: ShaderProblem[] = [];
		for (const [file, path] of this.paths) {
			try {
				files.push({ file, path, source: readFileSync(file, 'utf8').replaceAll('\r\n', '\n') });
			} catch (error) {
				problems.push({
					file: path,
					line: null,
					column: null,
					feature: null,
					message: `the plugin cannot read this file, which its \`shaders.modules\` option lists (${(error as Error).message}). Write each path relative to Vite's root.`,
					variants: [],
				});
			}
		}
		if (problems.length > 0) return { ok: false, problems };
		const checked = await this.inner.modules(files.map(({ path, source }) => ({ path, source })));
		if (!checked.ok) return located(checked, files);
		return {
			ok: true,
			modules: files.map((file, index) => ({
				...file,
				parts: (checked.names[index] ?? '').split('::').map((part) => new RegExp(`\\b${part}\\b`)),
			})),
		};
	}
}

/** A compile that its problems stopped. */
type Failed = { readonly ok: false; readonly problems: readonly ShaderProblem[] };

function isFailed(result: { readonly ok: boolean }): result is Failed {
	return !result.ok;
}

/** A failed compile whose problems in a shared module hold the module's file and text. */
function located(
	failed: Failed,
	modules: readonly { file: string; path: string; source: string }[],
): Failed {
	const problems = failed.problems.map((problem) => {
		const module = modules.find(({ path }) => path === problem.file);
		return module ? { ...problem, module: { file: module.file, text: module.source } } : problem;
	});
	return { ok: false, problems };
}
