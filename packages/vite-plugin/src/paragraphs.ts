// The shared tables of shader paragraphs, one for each GPU path. The shader build writes a
// paragraph that many of a target's device modules hold once, in a module of its own beside them,
// and each device module imports that module by a relative path.
//
// The build copies each device module itself, outside the bundle, so the imports survive exactly as
// the shader build wrote them. Nothing else names the tables, so the bundler never emits them, and
// the load fails only in a browser. The plugin reads each copied device module's imports and emits
// the tables they name in the copies' folder, so each table sits beside every module that imports
// it.
//
// Each table, and each module that imports one, takes a name that carries the hash of its final
// bytes. A host may then keep every file under a given name for a year, and a changed table or a
// changed module always has a new address. The plugin plans a module's tables when a script first
// names the module, before the bundler hashes that script, so the script's name follows theirs.
// A plan therefore reads only what the build knows from its start: the files of the shader set and
// the project's list, never the modules that the build has reached.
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
import { basename, dirname, join } from 'node:path';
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

/** The names that a set's device modules take from each table, by the table's stem. */
export type TableNames = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * The names that the device modules in `files` take from each table. Each file's head is read once,
 * and the union holds each name once, so a build keeps no list of names for each of the thousands
 * of modules.
 */
export function tableNamesOf(files: Iterable<string>): TableNames {
	const union = new Map<string, Set<string>>();
	for (const file of files)
		for (const { stem, names } of tableImportsOfFile(file)) {
			let table = union.get(stem);
			if (table === undefined) {
				table = new Set();
				union.set(stem, table);
			}
			for (const name of names) table.add(name);
		}
	return union;
}

/** A table of shared paragraphs, as the build emits it. */
export interface PlannedTable {
	/** Its content-addressed file name, such as `shader-paragraphs-wgsl-1a2b3c4d.js`. */
	readonly name: string;
	/** Its final bytes, which its name hashes. */
	readonly source: Buffer;
	/** The names that it exports. */
	readonly exports: ReadonlySet<string>;
}

/**
 * Works out the final content and name of the table at `path`. A build with a list of permutation
 * words gives `names`, and the table keeps those paragraphs alone. A build without a list keeps
 * the table whole.
 */
export function planParagraphTable(path: string, names?: ReadonlySet<string>): PlannedTable {
	const whole = readFileSync(path);
	const source =
		names === undefined
			? whole
			: Buffer.from(narrowParagraphTable(whole.toString('utf8'), names, path));
	return {
		name: `${TABLE_PREFIX}${kindOf(path)}-${contentHash(source)}.js`,
		source,
		exports: new Set(
			[...source.toString('utf8').matchAll(TABLE_EXPORT)].map((match) => match[1] as string),
		),
	};
}

/**
 * The planned table of each import of a device module, by the table's stem. `module` names the
 * device module in an error, `source` is its file in the shader set, beside which its tables sit,
 * and `plan` gives the plan of the table at a path. Throws when the set lacks a table, or when a
 * table lacks a name that the module takes.
 */
export function tablesOfImports(
	imports: readonly TableImport[],
	module: string,
	source: string,
	plan: (path: string) => PlannedTable,
): Map<string, PlannedTable> {
	const tables = new Map<string, PlannedTable>();
	for (const { stem, names } of imports) {
		const path = join(dirname(source), `${stem}.js`);
		if (!existsSync(path))
			throw new Error(
				`null3D: ${module} imports ${stem}.js, which the engine's shader modules do not hold. ${REBUILD_SHADERS}`,
			);
		const table = plan(path);
		const missing = names.filter((name) => !table.exports.has(name)).sort();
		if (missing.length > 0)
			throw new Error(
				`null3D: ${module} imports ${missing.join(', ')} from ${stem}.js, and that table does not export ${missing.length === 1 ? 'it' : 'them'}. ${REBUILD_SHADERS}`,
			);
		tables.set(stem, table);
	}
	return tables;
}

/** The end of an error about a shader set whose files do not fit together. */
const REBUILD_SHADERS =
	'Run `bun run shaders` again, and reinstall @null3d/engine if the build still fails.';

/**
 * The text of a device module with each table import pointing at the table's content-addressed
 * file. `tables` holds each planned table by its stem, such as `shader-paragraphs-wgsl`.
 */
export function rewriteTableImports(
	text: string,
	tables: ReadonlyMap<string, Pick<PlannedTable, 'name'>>,
): string {
	return text.replace(TABLE_SPECIFIER, (match, before: string, stem: string) => {
		const name = tables.get(stem)?.name;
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
 * Throws for a file that names no import, which needs no rewrite.
 */
export function rewriteCopyFile(
	source: string,
	target: string,
	tables: ReadonlyMap<string, Pick<PlannedTable, 'name'>>,
): string {
	const input = openSync(source, 'r');
	let output: number | undefined;
	try {
		const length = statSync(source).size;
		const head = readHead(input, length);
		if (head === undefined) throw new Error(`null3D: ${source} imports no table of paragraphs.`);
		const rewritten = Buffer.from(rewriteTableImports(head.text, tables), 'utf8');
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
