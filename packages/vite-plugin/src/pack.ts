// Compiled shaders as a module carries them. The builds of one material or effect share most of
// their text: a custom material joins the same library functions into every variant of the
// standard material, for both GPU paths, and many builds share whole stages. Written out in full, a
// sketch with a few such materials made a module of tens of megabytes. So a module keeps each
// top-level block of text once, and each distinct source once, as the list of its blocks' numbers.
// WGSL and GLSL have tables of their own, as a page draws with one GPU path and needs the text of
// that path only. A shader's records name each source by its number in its path's table. A
// function that the plugin adds to the end of the module gives each source field a getter, which
// builds the source's text when something reads it, so the engine and the project's code get the
// same values as before. The module keeps no built text: the sketch reads each source once, when it
// sends the shader to the thread that draws, so the text lives only in that thread. The other
// path's text is never built. The records and the tables go into the module as JSON text, which `JSON.parse`
// reads faster than an object literal of the same size, and which the transforms after the plugin
// leave on one line. The function makes no code from strings, so a strict Content Security Policy
// allows it.
import type { CompiledWgsl, ShaderVariant } from './shader-types.ts';

/**
 * The function that the plugin adds to a module, which rebuilds the module's compiled shaders.
 */
export const UNPACK = '__null3dShader';

/** The text before the two tables of an unpacked module: the WGSL table, then the GLSL one. */
const PATHS_START = '__null3dShader.paths = [';

/** The text before the call that a module makes to unpack each compiled shader. */
const CALL_START = '__null3dShader(';

/** A JavaScript string literal of a module's text, by where it starts and ends. */
interface Literal {
	readonly start: number;
	/** The place just past its closing quote. */
	readonly end: number;
}

/** The place of the first character at or after `at` that is not white space. */
function skipSpace(text: string, at: number): number {
	let i = at;
	while (/\s/.test(text[i] ?? '')) i++;
	return i;
}

/**
 * The string literal in double quotes that starts at `start`, or undefined when none does. It steps
 * from quote to quote and counts the backslashes before each, so a literal of megabytes takes time
 * that grows with its length. A regular expression of the same literal makes some engines give up
 * on a long one and report no match.
 */
function literalAt(text: string, start: number): Literal | undefined {
	if (text[start] !== '"') return undefined;
	for (let from = start + 1; ; ) {
		const quote = text.indexOf('"', from);
		if (quote < 0) return undefined;
		let slashes = 0;
		while (text[quote - 1 - slashes] === '\\') slashes++;
		if (slashes % 2 === 0) return { start, end: quote + 1 };
		from = quote + 1;
	}
}

/** The two tables of a packed module in its text, each the literal that `tablesOf` writes. */
function pathsTables(text: string): [Literal, Literal] | undefined {
	const at = text.indexOf(PATHS_START);
	if (at < 0) return undefined;
	const wgsl = literalAt(text, skipSpace(text, at + PATHS_START.length));
	if (wgsl === undefined) return undefined;
	const comma = skipSpace(text, wgsl.end);
	if (text[comma] !== ',') return undefined;
	const glsl = literalAt(text, skipSpace(text, comma + 1));
	if (glsl === undefined || text[skipSpace(text, glsl.end)] !== ']') return undefined;
	return [wgsl, glsl];
}

/** The first argument of each call that a packed module makes to unpack a compiled shader. */
function packCalls(text: string): Literal[] {
	const calls: Literal[] = [];
	for (let at = text.indexOf(CALL_START); at >= 0; at = text.indexOf(CALL_START, at + 1)) {
		const literal = literalAt(text, skipSpace(text, at + CALL_START.length));
		if (literal !== undefined) calls.push(literal);
	}
	return calls;
}

/** The text of `literal` in `text`, with its quotes. */
const textOf = (text: string, literal: Literal) => text.slice(literal.start, literal.end);

/** `text` with each literal of `changes` replaced by its new text. */
function spliced(text: string, changes: readonly (readonly [Literal, string])[]): string {
	const parts: string[] = [];
	let from = 0;
	for (const [literal, replacement] of [...changes].sort(([a], [b]) => a.start - b.start)) {
		parts.push(text.slice(from, literal.start), replacement);
		from = literal.end;
	}
	parts.push(text.slice(from));
	return parts.join('');
}

/** The entries of a build-set loader that hold the sets of one GPU path, one on each line. */
const SET_ENTRY =
	/[ \t]*"(?:material|effect|toneCurve) glsl \d+": \(\) => import\("[^"]*"\),\r?\n/g;

/** The JSON text of a table that holds no text, in the form that the module's tables take. */
const EMPTY_TABLE = JSON.stringify(JSON.stringify({ blocks: [], lists: [] }));

/**
 * Why a packed shader module cannot be narrowed: its text is not the form that the pack writes.
 * `what` says what the build was to do with it.
 */
function unreadablePack(file: string, what = 'drop the WebGL2 builds of'): Error {
	return new Error(
		`null3D cannot ${what} ${file}: the module is not in the form that the null3D plugin packs a compiled shader in. Install the same version of @null3d/vite-plugin as the package that wrote it.`,
	);
}

/** A path's table of a packed module: each distinct block of text, and each source's blocks. */
interface TextTable {
	readonly blocks: readonly string[];
	readonly lists: readonly (readonly number[])[];
}

/**
 * The compiled shaders of a packed module, in the order that the module unpacks them, each with
 * its sources' text in place of their numbers, as the module's own function gives them. `pick`
 * takes the shaders before their text is built, and gives those whose text to build, so that no
 * text is built for a part that it drops. `what` says what the build is to do with the module, for
 * the message when the text is not in the form that `ShaderPack` writes.
 */
export function unpackShaderModule(
	text: string,
	file: string,
	what: string,
	pick: (shaders: unknown[]) => unknown[] = (shaders) => shaders,
): unknown[] {
	const found = pathsTables(text);
	if (found === undefined) throw unreadablePack(file, what);
	const parse = (literal: string): unknown => {
		try {
			return JSON.parse(JSON.parse(literal) as string);
		} catch {
			throw unreadablePack(file, what);
		}
	};
	const tables = found.map((literal) => parse(textOf(text, literal))) as TextTable[];
	const sourceOf = (n: number): string => {
		const table = tables[n < 0 ? 1 : 0];
		const list = table?.lists[n < 0 ? -1 - n : n];
		if (list === undefined) throw unreadablePack(file, what);
		return list
			.map((block) => {
				const piece = table?.blocks[block];
				if (piece === undefined) throw unreadablePack(file, what);
				return piece;
			})
			.join('');
	};
	const walk = (item: unknown): void => {
		if (item === null || typeof item !== 'object') return;
		const record = item as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			const field = record[key];
			if (key === SOURCE && typeof field === 'number') record[key] = sourceOf(field);
			else walk(field);
		}
	};
	const calls = packCalls(text);
	if (calls.length === 0) throw unreadablePack(file, what);
	const shaders = pick(calls.map((call) => parse(textOf(text, call))));
	for (const shader of shaders) walk(shader);
	return shaders;
}

/** A GPU path, as a build's field of its output names it. */
export type Target = 'wgsl' | 'glsl';

/** One build of a shader or of a piece, with its output for each GPU path, or null. */
type Build = { readonly [Path in Target]: object | null };

/**
 * The builds of `builds` that have output for the GPU path `target`, without output for the other
 * path. A build of the other path alone goes whole: a build's name says nothing of its output, and
 * a reader takes every name that it finds for a build.
 */
export function onlyTarget<T extends Build>(
	builds: Readonly<Record<string, T>>,
	target: Target,
): Record<string, T> {
	const other: Target = target === 'wgsl' ? 'glsl' : 'wgsl';
	const kept: Record<string, T> = {};
	for (const [name, build] of Object.entries(builds))
		if (build[target] !== null) kept[name] = { ...build, [other]: null };
	return kept;
}

/**
 * The compiled WGSL of `shader` with every build and piece of the WebGL2 path removed, for a build
 * that ships WebGPU alone: a whole shader keeps no WebGL2 variant, and the other kinds keep the
 * variants and pieces that WebGPU draws with. The text of the other path then never reaches the
 * module or a set that the build writes.
 */
export function withoutGlsl(shader: CompiledWgsl): CompiledWgsl {
	switch (shader.kind) {
		case 'shader':
			return { ...shader, webgl2: null };
		case 'material':
			return { ...shader, variants: onlyTarget(shader.variants, 'wgsl') };
		case 'effect':
		case 'toneCurve':
			return {
				...shader,
				variants: onlyTarget(shader.variants, 'wgsl'),
				pieces: {
					group: onlyTarget(shader.pieces.group, 'wgsl'),
					fold: onlyTarget(shader.pieces.fold, 'wgsl'),
				},
			};
		case 'skyLayer':
			return {
				...shader,
				variants: onlyTarget(shader.variants, 'wgsl'),
				map: onlyTarget(shader.map, 'wgsl'),
			};
	}
}

/** What one call of a packed module unpacks: a compiled shader, or the builds of a set's shaders. */
type PackedRecords = CompiledWgsl | readonly Readonly<Record<string, ShaderVariant>>[];

/** `records` with every build and piece of the WebGL2 path removed. */
function recordsWithoutGlsl(records: PackedRecords): PackedRecords {
	return 'kind' in records
		? withoutGlsl(records)
		: records.map((builds) => onlyTarget(builds, 'wgsl'));
}

/**
 * The text of a packed shader module with its WebGL2 builds removed, for a build that ships WebGPU
 * alone: each record keeps the builds of WebGPU, the module keeps no table of GLSL text, and the
 * loader of build sets loses the entries of the GLSL sets, so their modules are never imported or
 * emitted.
 * Throws when the text is not in the form that `ShaderPack` writes, so a build never ships a module
 * that it misread.
 */
export function narrowShaderPack(text: string, file: string): string {
	const tables = pathsTables(text);
	const calls = packCalls(text);
	if (tables === undefined || calls.length === 0) throw unreadablePack(file);
	const changes: [Literal, string][] = [[tables[1], EMPTY_TABLE]];
	for (const call of calls) {
		let kept: PackedRecords;
		try {
			kept = recordsWithoutGlsl(JSON.parse(JSON.parse(textOf(text, call)) as string));
		} catch {
			throw unreadablePack(file);
		}
		changes.push([call, JSON.stringify(JSON.stringify(kept))]);
	}
	const narrowed = spliced(text, changes);
	return narrowed.replace(SET_ENTRY, '');
}

/**
 * The function of a module whose custom materials' builds load on first use, which imports the
 * builds of a GPU path and a set by its permutation bits, as `material-builds.ts` writes it.
 */
export const LOAD_BUILDS = '__null3dBuilds';

/** The key of each field that holds a shader's text, in a compiled shader's records. */
const SOURCE = 'source';

/** The field of a WGSL module beside its text, which a GLSL stage does not have. */
const WGSL_FIELD = 'pipelines';

/**
 * A source's top-level blocks, each with the line break before it: a block starts at each line that
 * starts with neither white space nor a closing bracket, so a function or struct is one block with
 * its closing line. Joined in order, the blocks give the source back.
 */
const blocksOf = (source: string) => source.split(/(?=\n[^\s}\])])/);

/** A value's number in a table, which adds the value at the end when it is new. */
function numberIn<T>(table: Map<T, number>, value: T): number {
	let n = table.get(value);
	if (n === undefined) {
		n = table.size;
		table.set(value, n);
	}
	return n;
}

/** A JavaScript literal that gives a text: the form in which a pack writes its JSON text. */
export type TextLiteral = (text: string) => string;

/**
 * `text` as a template literal. JSON text holds a quote around every key and string, which a
 * string literal in quotes escapes one by one, so this form of the same text is smaller. It is the
 * form that a minifier gives a module's long strings, for files that the bundle never minifies.
 */
export const templateLiteral: TextLiteral = (text) =>
	`\`${text.replace(/\\|`|\$\{/g, (escaped) => `\\${escaped}`)}\``;

/** The JSON text of the tables of `sources`: each distinct block once, and each source's blocks. */
function tablesOf(sources: Map<string, number>, literal: TextLiteral): string {
	const blocks = new Map<string, number>();
	const lists = [...sources.keys()].map((source) =>
		blocksOf(source).map((block) => numberIn(blocks, block)),
	);
	return literal(JSON.stringify({ blocks: [...blocks.keys()], lists }));
}

/** What the compiler says of a shader with more values between its stages than some phones offer. */
export const TOO_MANY_PLACES = /needs \d+ places for the values between the vertex stage/;

/** The code that gives the address of the builds of the custom material in the variable `shader`. */
export function wordsAddress(path: string, shader: string): string {
	return `new URL(${JSON.stringify(`${path}#`)} + ${shader}.words, import.meta.url).href`;
}

/** The compiled shaders of one module, with the tables of text that they share. */
export class ShaderPack {
	/** Each distinct WGSL source and GLSL source, by its number. */
	private readonly wgsl = new Map<string, number>();
	private readonly glsl = new Map<string, number>();
	private used = false;
	/** The warnings that the module carries to the build of an app. */
	private readonly carried: string[] = [];
	/**
	 * The literal of each JSON text that the module holds. Quotes, the default, are the form that
	 * the plugin reads back from a package's module.
	 */
	private readonly literal: TextLiteral;

	constructor(literal: TextLiteral = JSON.stringify) {
		this.literal = literal;
	}

	/**
	 * Takes the warnings of the module's shaders, and keeps those that an app's build must hear. A
	 * package ships its shaders compiled, so only the module can tell the app's build of them.
	 */
	carry(warnings: readonly string[]): void {
		this.carried.push(...warnings.filter((warning) => TOO_MANY_PLACES.test(warning)));
	}

	/** Whether the module holds no compiled shader, and so needs no function. */
	get empty(): boolean {
		return !this.used;
	}

	/**
	 * The JavaScript expression that takes the place of a compiled shader in the module: a call of
	 * the function with the shader's records as JSON text, each WGSL source as its number and each
	 * GLSL source as -1 less its number. `hot` is the key of the shader's hot updates on the dev
	 * server. `builds` is a shader's place among the module's shaders of its `kind` whose builds
	 * load on first use, which the shader's `builds` function imports through the module's function.
	 */
	value(shader: object, hot?: string, builds?: number, kind?: string): string {
		this.used = true;
		const { wgsl, glsl } = this;
		const packed = JSON.stringify(shader, function (this: object, key: string, value: unknown) {
			if (key !== SOURCE || typeof value !== 'string') return value;
			return WGSL_FIELD in this ? numberIn(wgsl, value) : -1 - numberIn(glsl, value);
		});
		const args = [this.literal(packed)];
		if (hot !== undefined || builds !== undefined)
			args.push(hot === undefined ? 'undefined' : JSON.stringify(hot));
		if (builds !== undefined) args.push(`${LOAD_BUILDS}, ${builds}, ${JSON.stringify(kind ?? '')}`);
		return `${UNPACK}(${args.join(', ')})`;
	}

	/**
	 * The function that the module ends with. A function declaration is set up before any of the
	 * module's code runs, so a shader in the module's first line can call it. It reads a path's
	 * tables the first time a getter needs a source of that path. `words` is the dev server's path
	 * for custom materials' builds, which each material's id joins as an address.
	 */
	unpacker(words?: string): string {
		const tables = `[${tablesOf(this.wgsl, this.literal)}, ${tablesOf(this.glsl, this.literal)}]`;
		return `
function ${UNPACK}(text, hot, load, index, kind) {
	const paths = ${UNPACK}.paths || (${UNPACK}.paths = ${tables}.map((json) => ({ json })));
	const sourceOf = (n) => {
		const path = paths[n < 0 ? 1 : 0];
		const tables = path.tables || (path.tables = JSON.parse(path.json));
		return tables.lists[n < 0 ? -1 - n : n].map((block) => tables.blocks[block]).join('');
	};
	const walk = (item) => {
		for (const key in item) {
			const field = item[key];
			if (key === ${JSON.stringify(SOURCE)} && typeof field === 'number')
				Object.defineProperty(item, key, { get: () => sourceOf(field), enumerable: true });
			else if (field !== null && typeof field === 'object') walk(field);
		}
	};
	const shader = JSON.parse(text);
	walk(shader);
	if (hot !== undefined) shader.hot = hot;
	if (load !== undefined)
		shader.builds = (target, set) => load(kind, target, set).then((module) => module.default[index] || {});
${words === undefined ? '' : `	if (shader.words) shader.words = ${wordsAddress(words, 'shader')};\n`}	return shader;
}
${this.carried.length > 0 ? `${UNPACK}.warnings = ${JSON.stringify(this.carried)};\n` : ''}`;
	}
}
