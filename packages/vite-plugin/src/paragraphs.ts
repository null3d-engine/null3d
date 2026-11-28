// The shared tables of shader paragraphs, one for each GPU path. The shader build writes a
// paragraph that many of a target's device modules hold once, in a module of its own beside them,
// and each device module imports that module by a relative path.
//
// A bundler emits a device module as an asset and copies its bytes without reading them, so the
// imports survive exactly as the shader build wrote them. Nothing else names the tables, so the
// bundler never emits them, and the load fails only in a browser. This plugin reads each copied
// device module's imports and emits the tables they name, in the folder the bundler put the module
// in, at the names the imports use. The tables then sit beside every module that imports them,
// whatever the project's assets folder and asset naming pattern are.
//
// Each table, and each module that imports one, takes a name that carries the hash of its final
// bytes. A host may then keep every file under a given name for a year, and a changed table or a
// changed module always has a new address. The table's content depends on the union of the names
// that its importers take, so the build works out every table before it names the modules.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import type { Rollup } from 'vite';
import { narrowParagraphTable } from './shader-list.ts';

/** The prefix of a table's file name, before its kind. */
const TABLE_PREFIX = 'shader-paragraphs-';

/**
 * An import of a table of shared paragraphs, at the top of a device module of its kind, with the
 * names it takes from the table. A table that the build already named by its hash reads the same,
 * so a module that the build reads again keeps its imports. The dot before the hash reads too, so
 * that a file the build wrote before the dash form keeps its imports.
 */
const PARAGRAPH_IMPORT =
	/import\s*\{([^}]*)\}\s*from '\.\/(shader-paragraphs-[a-z0-9-]+?)(?:[.-][0-9a-f]{8})?\.js';/g;

/** The source of an import statement's relative address, for the rewrite below. */
const TABLE_SPECIFIER = /(from\s*'\.\/)(shader-paragraphs-[a-z0-9-]+?)(?:[.-][0-9a-f]{8})?\.js'/g;

/** A name that a table of shared paragraphs exports. */
const TABLE_EXPORT = /^export\s+(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm;

/** One import of a table of shared paragraphs: the table's file name without `.js`, and its names. */
export interface TableImport {
	readonly stem: string;
	readonly names: readonly string[];
}

/**
 * How much of a copied file this reads at first. The shader build writes the imports among the
 * first lines, and a device module is hundreds of kilobytes, so the rest is never read. A device
 * module names a table for each family of paragraphs that it holds, so its imports can run past
 * this much: the reader then takes a larger part of the file, up to the end of its imports.
 */
const IMPORT_WINDOW = 4096;

/** A file's first `bytes` bytes as text. */
function headOf(source: string | Uint8Array, bytes: number): string {
	if (typeof source === 'string') return source.slice(0, bytes);
	return new TextDecoder().decode(source.subarray(0, bytes));
}

/**
 * The paragraph tables that a device module imports, with the names it takes from each. A module
 * imports its kind's table and one for each feature family whose paragraphs it holds, so the module
 * of a relief feature imports several. The imports end at the first blank line after them.
 */
function tableImports(read: (bytes: number) => string, length: number): TableImport[] {
	let window = Math.min(IMPORT_WINDOW, length);
	for (;;) {
		const head = read(window);
		// A device module's imports follow its short header, so a file with none in the first
		// window is no device module and holds no table.
		const first = head.indexOf('import ');
		if (first < 0) return [];
		const complete = window >= length || head.indexOf('\n\n', first) >= 0;
		if (complete)
			return [...head.matchAll(PARAGRAPH_IMPORT)].map((match) => ({
				stem: match[2] as string,
				names: (match[1] as string)
					.split(',')
					.map((name) => name.trim())
					.filter((name) => name !== ''),
			}));
		window = Math.min(window * 2, length);
	}
}

/**
 * The tables that a device module on disk imports, with the names it takes from each. The file is
 * read from its start only, so a build covers the whole generated set without holding any of it
 * in memory.
 */
export function tableImportsOfFile(file: string): TableImport[] {
	const fd = openSync(file, 'r');
	try {
		const length = statSync(file).size;
		const read = (bytes: number) => {
			const buffer = Buffer.alloc(Math.min(bytes, length));
			const count = readSync(fd, buffer, 0, buffer.length, 0);
			return buffer.subarray(0, count).toString('utf8');
		};
		return tableImports(read, length);
	} finally {
		closeSync(fd);
	}
}

/** The hash that a file's final bytes give it: the first eight hexadecimal digits of SHA-256. */
export function contentHash(source: string | Uint8Array): string {
	return createHash('sha256').update(source).digest('hex').slice(0, 8);
}

/** The kind of a table: its file name without the shared prefix and `.js`, such as `wgsl-morph`. */
function kindOf(path: string): string {
	return basename(path, '.js').slice(TABLE_PREFIX.length);
}

/** A module of a build that imports tables of shared paragraphs. */
export interface TableUse {
	/** The module's file in the build's output, which a build error names. */
	readonly module: string;
	/** The table's source file, found beside the module's source file. */
	readonly path: string;
	/** The names that the module imports from the table. */
	readonly names: readonly string[];
	/** The folder of the build's output that holds the module, where the table must sit. */
	readonly folder: string;
}

/** A table of shared paragraphs, as the build emits it. */
export interface PlannedTable {
	/** Its content-addressed file name, such as `shader-paragraphs-wgsl-1a2b3c4d.js`. */
	readonly name: string;
	/** Its final bytes, which its name hashes. */
	readonly source: Buffer;
}

/** Each table's final content and name, by the source file that the table comes from. */
export type TablePlan = ReadonlyMap<string, PlannedTable>;

/**
 * Works out each table's final content and name before any module that imports it takes a name. A
 * build with a list of permutation words keeps only the paragraphs that the importing modules
 * name, so a table's content follows the union of those names. A build without a list keeps the
 * table whole. Fails when a module imports a name that its table does not export, so the browser's
 * missing-export error becomes a build error that names the module, the table and the names.
 */
export function planParagraphTables(uses: readonly TableUse[], narrow: boolean): TablePlan {
	/** The names that the importers take from each table, and the modules that take them. */
	const byPath = new Map<string, { names: Set<string>; modules: Map<string, Set<string>> }>();
	for (const use of uses) {
		let table = byPath.get(use.path);
		if (table === undefined) {
			table = { names: new Set(), modules: new Map() };
			byPath.set(use.path, table);
		}
		for (const name of use.names) {
			table.names.add(name);
			let modules = table.modules.get(name);
			if (modules === undefined) {
				modules = new Set();
				table.modules.set(name, modules);
			}
			modules.add(use.module);
		}
	}
	const plan = new Map<string, PlannedTable>();
	for (const [path, table] of byPath) {
		const whole = readFileSync(path);
		const text = narrow
			? Buffer.from(narrowParagraphTable(whole.toString('utf8'), table.names, path))
			: whole;
		const exported = new Set(
			[...text.toString('utf8').matchAll(TABLE_EXPORT)].map((match) => match[1] as string),
		);
		const missing = [...table.names].filter((name) => !exported.has(name)).sort();
		if (missing.length > 0) {
			const modules = [...new Set(missing.flatMap((name) => [...(table.modules.get(name) ?? [])]))];
			throw new Error(
				`null3D: ${modules.join(', ')} imports ${missing.join(', ')} from ${basename(path)}, and that table does not export ${missing.length === 1 ? 'it' : 'them'}. Run \`bun run shaders\` again, and reinstall @null3d/engine if the build still fails.`,
			);
		}
		plan.set(path, {
			name: `${TABLE_PREFIX}${kindOf(path)}-${contentHash(text)}.js`,
			source: Buffer.from(text),
		});
	}
	return plan;
}

/**
 * The text of a device module with each table import pointing at the table's content-addressed
 * file. `names` maps each table's stem, such as `shader-paragraphs-wgsl`, to its final file name.
 */
export function rewriteTableImports(text: string, names: ReadonlyMap<string, string>): string {
	return text.replace(TABLE_SPECIFIER, (match, before: string, stem: string) => {
		const name = names.get(stem);
		return name === undefined ? match : `${before}${name}'`;
	});
}

/**
 * The file of the table that `file` imports, or undefined when the engine's package does not hold
 * it: a table the build did not write, which would otherwise fail as a load in a browser and never
 * in the build.
 */
function tablePath(
	file: Rollup.OutputAsset,
	stem: string,
	root: string,
	workerFiles: ReadonlyMap<string, { readonly moduleIds: readonly string[] }> | undefined,
): string | undefined {
	const names =
		file.originalFileNames.length > 0
			? file.originalFileNames
			: (workerFiles?.get(file.fileName)?.moduleIds ?? []);
	for (const name of names) {
		// A build names a copied file as the page's root sees it, relative or absolute; the table
		// sits beside the file it came from.
		const folder = isAbsolute(name) ? dirname(name) : resolve(root, dirname(name));
		const path = join(folder, `${stem}.js`);
		if (existsSync(path)) return path;
	}
	return undefined;
}

/** A source path as a message names it: from the project's root when it is inside it. */
function displayPath(root: string, name: string): string {
	const path = isAbsolute(name) ? relative(root, name) : name;
	return path.split(sep).join('/');
}

/** A bundle asset's original name without its extension, or its file name when it has none. */
function assetStem(file: Rollup.OutputAsset): string {
	const name = file.name?.length ? file.name : file.fileName;
	return basename(name).replace(/\.[cm]?js$/, '');
}

/** Replaces every mention of a renamed file in the bundle's scripts and text assets. */
function renameReferences(bundle: Rollup.OutputBundle, from: string, to: string): void {
	for (const file of Object.values(bundle)) {
		if (file.fileName === to) continue;
		if (file.type === 'chunk') {
			if (file.code.includes(from)) file.code = file.code.replaceAll(from, to);
			continue;
		}
		if (!/\.(?:[cm]?js|html|css|json)$/.test(file.fileName)) continue;
		const text =
			typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source);
		if (!text.includes(from)) continue;
		file.source = text.replaceAll(from, to);
	}
}

/** What a build must give `emitParagraphTables` beyond the bundle it reads. */
export interface ParagraphTableOptions {
	/** The project's root, which a relative source name resolves against. */
	readonly root?: string;
	/** True for a build with a list of permutation words, which keeps only the named paragraphs. */
	readonly narrow?: boolean;
	/** What each worker build made, which names the source of a worker's copied file. */
	readonly workerFiles?: ReadonlyMap<string, { readonly moduleIds: readonly string[] }>;
	/** The modules that the bundle lacks, such as the shader files that the build copies itself. */
	readonly uses?: readonly TableUse[];
}

/** What `emitParagraphTables` gives the caller. */
export interface ParagraphTables {
	/** The tables that each bundle file names, by the file's final output name. */
	readonly files: Map<string, string[]>;
	/** Each table's final content and name, by the source file that it comes from. */
	readonly plan: TablePlan;
	/** The tables that the build emits, by each table's place in the output. */
	readonly tables: Map<string, PlannedTable>;
	/** The bundle files that this call renamed, by the name each had before. */
	readonly renamed: Map<string, string>;
}

/**
 * Emits each shared table of shader paragraphs beside the modules that import it, gives the files
 * of the tables that each bundle file names, and names each bundle asset that imports one by the
 * hash of its final bytes. A build's bundle is the same after a second call, because a table is
 * emitted once for each folder it belongs in.
 */
export function emitParagraphTables(
	this: Rollup.PluginContext,
	bundle: Rollup.OutputBundle,
	options: ParagraphTableOptions = {},
): ParagraphTables {
	const { root = process.cwd(), narrow = false, workerFiles, uses = [] } = options;
	const all: TableUse[] = [...uses];
	const naming = new Map<Rollup.OutputAsset, TableUse[]>();
	for (const file of Object.values(bundle)) {
		if (file.type !== 'asset') continue;
		const imports = tableImports((bytes) => headOf(file.source, bytes), file.source.length);
		if (imports.length === 0) continue;
		const source =
			file.originalFileNames[0] ?? workerFiles?.get(file.fileName)?.moduleIds[0] ?? file.fileName;
		const own = imports.map(({ stem, names }) => {
			const path = tablePath(file, stem, root, workerFiles);
			if (!path)
				return this.error(
					`null3D: ${displayPath(root, source)} imports ${stem}.js, which the engine's shader modules do not hold. Run \`bun run shaders\` again, and reinstall @null3d/engine if the build still fails.`,
				) as never;
			return {
				module: displayPath(root, source),
				path,
				names,
				folder: posix.dirname(file.fileName),
			};
		});
		naming.set(file, own);
		all.push(...own);
	}
	const plan = planParagraphTables(all, narrow);
	/** The final name of the table that a module's source file names. */
	const nameOf = (path: string): string => {
		const table = plan.get(path);
		if (table === undefined)
			throw new Error(`null3D: the build planned no table for ${basename(path)}.`);
		return table.name;
	};
	// Each table keeps the folder of every module that names it, so a relative import resolves.
	const tables = new Map<string, PlannedTable>();
	for (const use of all) {
		const table = plan.get(use.path);
		if (table === undefined) continue;
		const output = posix.join(use.folder, table.name);
		if (tables.has(output)) continue;
		tables.set(output, table);
		this.emitFile({ type: 'asset', fileName: output, source: table.source });
	}
	const files = new Map<string, string[]>();
	const renamed = new Map<string, string>();
	const renames: { from: string; to: string; file: Rollup.OutputAsset }[] = [];
	for (const [file, own] of naming) {
		const names = new Map(own.map((use) => [basename(use.path, '.js'), nameOf(use.path)]));
		const text =
			typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source);
		const rewritten = rewriteTableImports(text, names);
		const loads = own.map((use) => posix.join(use.folder, nameOf(use.path)));
		const source = Buffer.isBuffer(file.source) ? file.source : Buffer.from(file.source);
		const after = Buffer.from(rewritten);
		if (after.equals(source)) {
			files.set(file.fileName, loads);
			continue;
		}
		const to = posix.join(
			posix.dirname(file.fileName),
			`${assetStem(file)}-${contentHash(after)}.js`,
		);
		files.set(to, loads);
		if (bundle[to] !== undefined)
			this.error(
				`null3D: two shader files would share the name ${to}. Run \`bun run shaders\` again, and reinstall @null3d/engine if the build still fails.`,
			);
		renames.push({ from: file.fileName, to, file: { ...file, fileName: to, source: after } });
	}
	for (const { from, to, file } of renames) {
		delete bundle[from];
		bundle[to] = file;
		renamed.set(from, to);
		renameReferences(bundle, from, to);
	}
	return { files, plan, tables, renamed };
}
