import type { Rollup } from 'vite';

/** Opens the name of a module that the plugin asks the bundler to give a file of its own. */
export const SHARED_MODULE = '\0null3d-shared:';

type Emitter = Pick<Rollup.PluginContext, 'emitFile'>;

/** What the bundler says about a module that it has read. */
interface ParsedModule {
	id: string;
	/** The modules that it imports at once. */
	importedIds: readonly string[];
	/** The modules that it loads with `import()`. */
	dynamicallyImportedIds: readonly string[];
	/** How the module gives its values: `cjs` for CommonJS. */
	inputFormat?: string;
}

/**
 * Finds the modules that a script of a worker shares with a part that loads later, where the
 * bundler would put the module into the script's file, and gives each of them a file of its own.
 *
 * A script reads its settings from its own address, and the files that it loads later do not carry
 * them. A later part that takes a shared module from the script's file names that file without the
 * settings: the browser runs the script a second time, or the script runs from a file that does not
 * see its settings. The bundler does so for a module that some `import()` names itself, and for a
 * CommonJS module. The CommonJS modules that only such a module takes in go into its file.
 */
export class SharedModules {
	readonly #modules = new Map<string, ParsedModule>();
	readonly #scripts = new Set<string>();
	/** The scripts, and the modules that they import at once, directly or through others. */
	readonly #atOnce = new Set<string>();
	/** The modules that some `import()` names. */
	readonly #named = new Set<string>();
	/** The modules that some `import()` names, and those that they import at once. */
	readonly #later = new Set<string>();
	/** The modules that an ES module imports at once. */
	readonly #fromEs = new Set<string>();
	readonly #separate = new Set<string>();

	clear(): void {
		this.#modules.clear();
		for (const set of [this.#scripts, this.#atOnce, this.#named, this.#later, this.#fromEs])
			set.clear();
		this.#separate.clear();
	}

	/** True for a module that the plugin gave a file of its own. */
	separates(id: string): boolean {
		return this.#separate.has(id);
	}

	addScript(context: Emitter, id: string): void {
		this.#scripts.add(id);
		this.#reach(context, id, this.#atOnce);
	}

	addModule(context: Emitter, module: ParsedModule): void {
		this.#modules.set(module.id, module);
		for (const set of [this.#atOnce, this.#later])
			if (set.has(module.id)) for (const id of module.importedIds) this.#reach(context, id, set);
		this.#check(context, module.id);
		if (module.inputFormat !== 'cjs')
			for (const id of module.importedIds) {
				this.#fromEs.add(id);
				this.#check(context, id);
			}
		for (const id of module.dynamicallyImportedIds) {
			this.#named.add(id);
			this.#reach(context, id, this.#later);
			this.#check(context, id);
		}
	}

	/** Adds a module and everything that it imports at once to a set. */
	#reach(context: Emitter, first: string, set: Set<string>): void {
		const open = [first];
		for (let id = open.pop(); id !== undefined; id = open.pop()) {
			if (set.has(id)) continue;
			set.add(id);
			this.#check(context, id);
			open.push(...(this.#modules.get(id)?.importedIds ?? []));
		}
	}

	#check(context: Emitter, id: string): void {
		if (!this.#atOnce.has(id) || !this.#later.has(id)) return;
		if (this.#scripts.has(id) || this.#separate.has(id)) return;
		// The bundler reads no module that stays outside the build, and gives it no file.
		const module = this.#modules.get(id);
		if (!module) return;
		const library = module.inputFormat === 'cjs' && this.#fromEs.has(id);
		if (!library && !this.#named.has(id)) return;
		this.#separate.add(id);
		context.emitFile({
			type: 'chunk',
			id: SHARED_MODULE + id,
			preserveSignature: 'allow-extension',
		});
	}
}
