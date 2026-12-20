// The shared tables of shader paragraphs, one for each GPU path. The shader build writes a
// paragraph that many of a target's device modules hold once, in a module of its own beside them,
// and each device module imports that module by a relative path.
//
// The build copies each device module itself, outside the bundle, so the imports survive exactly as
// the shader build wrote them. Nothing else names the tables, so the bundler never emits them, and
// the load fails only in a browser. This plugin reads each copied device module's imports and emits
// the tables they name in the copies' folder, so each table sits beside every module that imports
// it.
//
// Each table, and each module that imports one, takes a name that carries the hash of its final
// bytes. A host may then keep every file under a given name for a year, and a changed table or a
// changed module always has a new address. The table's content depends on the union of the names
// that its importers take, so the build works out every table before it names the modules.
import { createHash } from 'node:crypto';
import {
	closeSync,
	existsSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
	writeSync,
} from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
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

/**
 * The hash that a file's final bytes give it: the first hexadecimal digits of SHA-256, eight unless
 * the caller asks for another number.
 */
export function contentHash(source: string | Uint8Array, length = 8): string {
	return createHash('sha256').update(source).digest('hex').slice(0, length);
}

/** The kind of a table: its file name without the shared prefix and `.js`, such as `wgsl-morph`. */
function kindOf(path: string): string {
	return basename(path, '.js').slice(TABLE_PREFIX.length);
}

/**
 * A module that imports tables of shared paragraphs, as the collector reads it. The names live in
 * the shared union while the module is read, so a build never keeps a list of names for each of the
 * thousands of copied modules.
 */
export interface TableModuleFile {
	/** The module's file on disk, whose head names its tables. */
	readonly file: string;
	/** Its source file, beside which its tables sit. */
	readonly source: string;
	/** Its name in a build error. */
	readonly module: string;
}

/** A table that lacks a name that its importers take. The caller names the modules. */
export class TableExportError extends Error {
	constructor(
		readonly path: string,
		readonly missing: readonly string[],
	) {
		super(`${basename(path)} does not export ${missing.join(', ')}`);
		this.name = 'TableExportError';
	}
}

/** The names that the importing modules take from each table, by the table's source file. */
export type TableNames = ReadonlyMap<string, ReadonlySet<string>>;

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
 * table whole. Throws a `TableExportError` when a table lacks a name that its importers take.
 */
export function planParagraphTables(tables: TableNames, narrow: boolean): TablePlan {
	const plan = new Map<string, PlannedTable>();
	for (const [path, names] of tables) {
		const whole = readFileSync(path);
		const text = narrow
			? Buffer.from(narrowParagraphTable(whole.toString('utf8'), names, path))
			: whole;
		const exported = new Set(
			[...text.toString('utf8').matchAll(TABLE_EXPORT)].map((match) => match[1] as string),
		);
		const missing = [...names].filter((name) => !exported.has(name)).sort();
		if (missing.length > 0) throw new TableExportError(path, missing);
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

/** How much of a module this copies at a time after its import head. */
const COPY_CHUNK = 1024 * 1024;

/** A module's import head: its text, and the byte offset where the head ends in the file. */
interface FileHead {
	readonly text: string;
	readonly end: number;
}

/**
 * Reads a module's import head from its start, growing the window to the first blank line after
 * the imports. Undefined for a file that names no import, which is no device module. The byte
 * offset lets the caller copy the rest of the source without reading it into memory.
 */
function readHead(fd: number, length: number): FileHead | undefined {
	let window = Math.min(IMPORT_WINDOW, length);
	for (;;) {
		const buffer = Buffer.alloc(window);
		const count = readSync(fd, buffer, 0, window, 0);
		const first = buffer.indexOf('import ', 0);
		if (first < 0) return undefined;
		const end = buffer.indexOf('\n\n', first);
		if (end >= 0) {
			const stop = end + 2;
			return { text: buffer.subarray(0, stop).toString('utf8'), end: stop };
		}
		if (window >= length) return { text: buffer.subarray(0, count).toString('utf8'), end: count };
		window = Math.min(window * 2, length);
	}
}

/**
 * Writes the module at `source` to `target` with its table imports pointing at their hashed files,
 * and gives the hash of the bytes written. It reads only the import head, writes that rewritten,
 * and copies the rest of the source in chunks, so a large module never sits in memory whole.
 * Undefined for a file that names no import, which the caller copies as it is.
 */
export function rewriteCopyFile(
	source: string,
	target: string,
	names: ReadonlyMap<string, string>,
): string | undefined {
	const input = openSync(source, 'r');
	let output: number | undefined;
	try {
		const length = statSync(source).size;
		const head = readHead(input, length);
		if (head === undefined) return undefined;
		const rewritten = Buffer.from(rewriteTableImports(head.text, names), 'utf8');
		const hash = createHash('sha256').update(rewritten);
		output = openSync(target, 'w');
		writeSync(output, rewritten);
		const chunk = Buffer.allocUnsafe(Math.min(COPY_CHUNK, Math.max(1, length - head.end)));
		for (let position = head.end; position < length; ) {
			const count = readSync(input, chunk, 0, Math.min(chunk.length, length - position), position);
			if (count <= 0) break;
			hash.update(chunk.subarray(0, count));
			writeSync(output, chunk, 0, count);
			position += count;
		}
		return hash.digest('hex').slice(0, 8);
	} finally {
		if (output !== undefined) closeSync(output);
		closeSync(input);
	}
}

/** What a build gives `emitParagraphTables`. */
export interface ParagraphTableOptions {
	/** The shader files that the build copies itself, which hold every import of a table. */
	readonly copies: readonly TableModuleFile[];
	/** The folder of the build's output that holds the copies, where each table must sit. */
	readonly folder: string;
	/** True for a build with a list of permutation words, which keeps only the named paragraphs. */
	readonly narrow?: boolean;
}

/** What `emitParagraphTables` gives the caller. */
export interface ParagraphTables {
	/** Each table's final content and name, by the source file that it comes from. */
	readonly plan: TablePlan;
	/** The tables that the build emits, by each table's place in the output. */
	readonly tables: Map<string, PlannedTable>;
}

/**
 * Emits each shared table of shader paragraphs that a copied module imports, once, in the copies'
 * folder, and gives each table's final content and name. The caller names each copy that imports
 * a table by the hash of its bytes once the copy's imports name the tables' final names.
 */
export function emitParagraphTables(
	this: Rollup.PluginContext,
	{ copies, folder, narrow = false }: ParagraphTableOptions,
): ParagraphTables {
	/** The names that the importers take from each table, by the table's source file. */
	const names = new Map<string, Set<string>>();
	// Each copy's head is read once and its names join the union, which holds each name once.
	for (const copy of copies) {
		for (const { stem, names: imported } of tableImportsOfFile(copy.file)) {
			const path = join(dirname(copy.source), `${stem}.js`);
			if (!existsSync(path))
				this.error(
					`null3D: ${copy.module} imports ${stem}.js, which the engine's shader modules do not hold. Run \`bun run shaders\` again, and reinstall @null3d/engine if the build still fails.`,
				);
			let table = names.get(path);
			if (table === undefined) {
				table = new Set();
				names.set(path, table);
			}
			for (const name of imported) table.add(name);
		}
	}
	let plan: TablePlan;
	try {
		plan = planParagraphTables(names, narrow);
	} catch (error) {
		if (!(error instanceof TableExportError)) throw error;
		this.error(missingExportMessage(error, copies));
	}
	const tables = new Map<string, PlannedTable>();
	for (const table of plan.values()) {
		const output = posix.join(folder, table.name);
		if (tables.has(output)) continue;
		tables.set(output, table);
		this.emitFile({ type: 'asset', fileName: output, source: table.source });
	}
	return { plan, tables };
}

/**
 * The build error for a table that lacks a name. It reads the modules again, because only a failed
 * build pays for naming them, and a build that keeps a module name for every imported name holds
 * too much memory.
 */
function missingExportMessage(error: TableExportError, copies: readonly TableModuleFile[]): string {
	const missing = new Set(error.missing);
	const modules = new Set<string>();
	for (const copy of copies) {
		const named = tableImportsOfFile(copy.file).some(
			(entry) =>
				join(dirname(copy.source), `${entry.stem}.js`) === error.path &&
				entry.names.some((name) => missing.has(name)),
		);
		if (named) modules.add(copy.module);
	}
	return `null3D: ${[...modules].join(', ') || 'a shader module'} imports ${error.missing.join(', ')} from ${basename(error.path)}, and that table does not export ${error.missing.length === 1 ? 'it' : 'them'}. Run \`bun run shaders\` again, and reinstall @null3d/engine if the build still fails.`;
}
