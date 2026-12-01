import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	apiLimit,
	apiPackage,
	readSurfaces,
	SNAPSHOT,
	snapshotDiff,
	snapshotPath,
	surfaceDifferences,
	VERSION_MARK,
	writeSnapshots,
} from './api-surface';
import { fixture } from './fixture';

const OPTIONS = {
	strict: true,
	target: 'ES2022',
	module: 'ESNext',
	moduleResolution: 'bundler',
	lib: ['ES2022'],
	customConditions: ['null3d-source'],
	skipLibCheck: true,
};

const ENGINE = `
export { Engine, type EngineOptions, createEngine, Loader } from './engine';
export type { Mode } from './mode';
export type { Post } from './post';
export type { Pass } from './pass';
export type * from './kinds';
export { shape, size } from './engine2';
export * as vec from './vec';
export const VERSION = '1.2.3';
export const PLUGIN_INTERFACE_VERSION = 2;
`;

// A class that the engine exports as a type only, whose constructor takes a type that no entry
// point exports: users cannot call the constructor.
const POST = `
class Core {
	glue = 1;
}

export class Post {
	constructor(readonly core: Core) {}
	draw(): void {}
}
`;

const KINDS = `
export class Kind {
	size = 1;
}

export interface KindOptions {
	size: number;
}
`;

// A second type named Hidden, and a type of a name that no other type has.
const ENGINE_TWO = `
interface Hidden {
	width: number;
}

interface Size {
	height: number;
}

export function shape(): Hidden {
	return { width: 1 };
}

export function size(): Size {
	return { height: 1 };
}
`;

const ARGS = `
/** @typedef {Record<string, { type: 'string' | 'boolean', short?: string, multiple?: boolean, default?: string | boolean }>} Table */

/**
 * @template {Table} T
 * @param {readonly string[]} args
 * @param {T} config
 */
export function readOptions(args, config) {
	return readArguments(args, config, false);
}

/**
 * @template {Table} T
 * @param {readonly string[]} args
 * @param {T} config
 * @param {boolean} positionals
 */
export function readArguments(args, config, positionals) {
	return { args, config, positionals };
}
`;

const CLI = `
const COMMANDS = {
	make: { summary: 'Makes a thing', load: () => import('./make.js') },
	kit: { summary: 'Kit commands', load: () => import('./kit.js') },
	sound: { summary: 'Sound commands', load: () => import('./sound.js') },
};

/** @param {readonly string[]} args */
export async function main(args) {
	const command = COMMANDS[/** @type {'make'} */ (args[0])];
	return command.load();
}
`;

const MAKE = `
import { readArguments } from './args.js';
import { CONFIG_FILE } from './config.js';

const OPTIONS = /** @type {const} */ ({
	out: { type: 'string', short: 'o' },
	page: { type: 'string', multiple: true },
	help: { type: 'boolean', short: 'h', default: false },
});

const TEXT = /** @type {string} */ (CONFIG_FILE);
const tool = (/** @type {string} */ name, /** @type {object} */ config) => ({ name, config });

export function serve() {
	tool('list_things', { title: 'List things', inputSchema: { filter: TEXT, limit: 1 } });
	tool('stop', { title: 'Stop', inputSchema: {} });
}

/** @param {readonly string[]} args */
export function run(args) {
	return readArguments(args, OPTIONS, true);
}
`;

const KIT = `
const COMMANDS = {
	pack: { summary: 'Packs', load: () => import('./kit/pack.js') },
};

/** @param {readonly string[]} args */
export function run(args) {
	return COMMANDS.pack.load().then((m) => m.run(args));
}
`;

const KIT_PACK = `
import { readOptions } from '../args.js';

const OPTIONS = /** @type {const} */ ({ level: { type: 'string', default: '3' } });

/** @param {readonly string[]} args */
export function run(args) {
	return readOptions(args, OPTIONS);
}
`;

// A command with subcommands names them in a table, each with its own options.
const SOUND = `
const COMMANDS = {
	check: { summary: 'Checks', load: () => import('./sound/check.js') },
	play: { summary: 'Plays', load: () => import('./sound/play.js') },
};

/** @param {readonly string[]} args */
export function run(args) {
	return COMMANDS.play.load().then((m) => m.run(args));
}
`;

const SOUND_CHECK = `
import { readOptions } from '../args.js';

const CHECK = /** @type {const} */ ({ strict: { type: 'boolean' } });

/** @param {readonly string[]} args */
export function run(args) {
	const values = readOptions(args, CHECK);
	return values;
}
`;

const SOUND_PLAY = `
import { readOptions } from '../args.js';

const OPTIONS = /** @type {const} */ ({ volume: { type: 'string' } });

/** @param {readonly string[]} args */
export function run(args) {
	return readOptions(args, OPTIONS);
}
`;

// A class that the engine exports as a type only, whose value an add-on's declaration names with
// typeof: users can call its constructor through that value.
const PASS = `
export class Pass {
	constructor(depth: number) {}
	draw(): void {}
}
`;

const ENGINE_PARTS = `
import type { Mode } from './mode';

/** What a page passes. */
export interface EngineOptions {
	mode?: Mode;
	/** @internal */
	secret?: number;
	canvas: string;
}

interface Hidden {
	depth: number;
}

export class Loader {
	private constructor() {}
	static make(): Loader {
		return new Loader();
	}
}

export class Engine {
	/** @internal */
	constructor(readonly name: string) {}
	private count = 0;
	#mark = 1;
	resize(width: number, height: number): void {}
	get size(): number {
		return this.count + this.#mark;
	}
	/** @internal */
	inner(): void {}
	static readonly KIND = 'engine';
	hidden(): Hidden {
		return { depth: 1 };
	}
}

export function createEngine(options: EngineOptions) {
	return new Engine(options.canvas);
}
`;

const ADDON = `
import { Engine, type Mode, type Pass } from '@null3d/engine';

export function fit(engine: Engine, mode: Mode): Engine {
	return engine;
}

export interface AddonSettings {
	readonly pass?: typeof Pass;
}
`;

const root = fixture({
	'packages/engine/package.json': JSON.stringify({
		name: '@null3d/engine',
		version: '1.2.3',
		exports: {
			'.': { 'null3d-source': './src/index.ts', types: './lib/index.d.ts' },
			'./internal': { 'null3d-source': './src/internal.ts' },
			'./vec': { 'null3d-source': './src/vec.ts', types: './lib/vec.d.ts' },
			'./mode': { 'null3d-source': './src/mode.ts', types: './lib/mode.d.ts' },
			'./wasm/*': './dist/wasm/*',
			'./package.json': './package.json',
		},
	}),
	'packages/engine/tsconfig.json': JSON.stringify({ compilerOptions: OPTIONS }),
	'packages/engine/src/index.ts': ENGINE,
	'packages/engine/src/engine.ts': ENGINE_PARTS,
	'packages/engine/src/mode.ts': "export type Mode = 'slow' | 'fast' | 'auto';\n",
	'packages/engine/src/vec.ts':
		'export function add(out: number[], a: number[]): number[] {\n\treturn out;\n}\n',
	'packages/engine/src/internal.ts': 'export const TEST_ONLY = 1;\n',
	'packages/engine/src/post.ts': POST,
	'packages/engine/src/kinds.ts': KINDS,
	'packages/engine/src/engine2.ts': ENGINE_TWO,
	'packages/tool/package.json': JSON.stringify({
		name: '@null3d/tool',
		version: '1.2.3',
		exports: { './rules': './src/rules.js' },
		bin: { tool: './bin/tool.js' },
	}),
	'packages/tool/tsconfig.json': JSON.stringify({
		compilerOptions: { ...OPTIONS, allowJs: true, checkJs: true },
	}),
	'packages/tool/bin/tool.js': "import { main } from '../src/cli.js';\n\nawait main([]);\n",
	'packages/tool/src/rules.js':
		'/** @param {string} id */\nexport function ruleFor(id) {\n\treturn id;\n}\n',
	'packages/tool/src/args.js': ARGS,
	'packages/tool/src/cli.js': CLI,
	'packages/tool/src/make.js': MAKE,
	'packages/tool/src/kit.js': KIT,
	'packages/tool/src/kit/pack.js': KIT_PACK,
	'packages/tool/src/sound.js': SOUND,
	'packages/tool/src/sound/check.js': SOUND_CHECK,
	'packages/tool/src/sound/play.js': SOUND_PLAY,
	'packages/engine/src/pass.ts': PASS,
	'packages/tool/src/config.js':
		"export const CONFIG_FILE = 'tool.json';\n\nexport const SETTINGS = ['size', 'name'];\n",
	'packages/addon/package.json': JSON.stringify({
		name: '@null3d/addon',
		version: '1.2.3',
		exports: { '.': { 'null3d-source': './src/index.ts', types: './lib/index.d.ts' } },
	}),
	// Other options put the add-on in a program of its own, which reaches the engine through
	// node_modules, as a package that another package imports.
	'packages/addon/tsconfig.json': JSON.stringify({
		compilerOptions: { ...OPTIONS, noUnusedLocals: false },
	}),
	'packages/addon/src/index.ts': ADDON,
	'packages/private/package.json': JSON.stringify({ name: '@null3d/private', private: true }),
});
mkdirSync(join(root, 'node_modules/@null3d'), { recursive: true });
symlinkSync(join(root, 'packages/engine'), join(root, 'node_modules/@null3d/engine'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('apiPackage', () => {
	it('lists the public entry points, the main one first, and leaves out the repository-only one', () => {
		const pkg = apiPackage(root, 'engine');
		expect(pkg.entries.map((e) => [e.specifier, e.module !== undefined])).toEqual([
			['@null3d/engine', true],
			['@null3d/engine/mode', true],
			['@null3d/engine/vec', true],
			['@null3d/engine/wasm/*', false],
		]);
		expect(apiPackage(root, 'tool').commands).toEqual([
			{ name: 'tool', bin: join(root, 'packages/tool/bin/tool.js') },
		]);
		expect(apiPackage(root, 'tool').entries.map((e) => e.declared)).toEqual([false]);
	});

	it("names a package's single command by the package's name without its scope", () => {
		const one = fixture({
			'packages/one/package.json': JSON.stringify({
				name: '@null3d/one',
				version: '1.2.3',
				bin: './bin/one.js',
			}),
		});
		try {
			expect(apiPackage(one, 'one').commands.map((c) => c.name)).toEqual(['one']);
		} finally {
			rmSync(one, { recursive: true, force: true });
		}
	});
});

describe('readSurfaces', () => {
	const surfaces = readSurfaces(root);
	const engine = surfaces.get('engine') ?? '';
	const addon = surfaces.get('addon') ?? '';

	const tool = surfaces.get('tool') ?? '';

	it('reads every published package and no private one', () => {
		expect([...surfaces.keys()].sort()).toEqual(['addon', 'engine', 'tool']);
	});

	it('shows each export as the built declarations give it, without internal or private members', () => {
		// The constructor is internal, so the class gets the pack's protected one. Its parameter
		// property stays a public member.
		expect(engine).toContain(`export declare class Engine {
	protected constructor();
	static readonly KIND = "engine";
	hidden(): Hidden;
	readonly name: string;
	resize(width: number, height: number): void;
	get size(): number;
}`);
		expect(engine).toContain(`export interface EngineOptions {
	canvas: string;
	mode?: Mode;
}`);
		expect(engine).toContain(
			'export declare function createEngine(options: EngineOptions): Engine;',
		);
		expect(engine).not.toContain('secret');
		expect(engine).not.toContain('inner');
		expect(engine).not.toContain('count');
		expect(engine).not.toContain('TEST_ONLY');
	});

	it('puts the members of a union in a fixed order', () => {
		expect(engine).toContain(`export type Mode = 'auto' | 'fast' | 'slow';`);
	});

	it('shows the release version as a mark, and states the plugin interface version', () => {
		expect(engine).toContain(`export declare const VERSION = "${VERSION_MARK}";`);
		expect(engine).not.toContain('1.2.3');
		expect(engine).toContain('// Plugin interface version: 2');
	});

	it('names the entry point of a namespace and of a symbol that an earlier entry point exports', () => {
		expect(engine).toContain("export * as vec from '@null3d/engine/vec';");
		expect(engine).toContain(
			"// Entry point @null3d/engine/mode\n\nexport { Mode } from '@null3d/engine';",
		);
		expect(engine).toContain(
			'// Entry point @null3d/engine/wasm/*\n\n// Files only, with no module.',
		);
	});

	it('marks an export of a type only, and leaves out the constructor that users cannot call', () => {
		expect(engine).toContain(`declare class Post {
	readonly core: Core;
	draw(): void;
}
export type { Post };`);
		expect(engine).not.toContain('constructor(core');
		expect(engine).toContain(`declare class Kind {
	size: number;
}
export type { Kind };`);
		// A type has no value to export, so the mark would say nothing.
		expect(engine).toContain('export interface KindOptions {');
	});

	it('shows the constructor of a type-only class whose value a declaration names with typeof', () => {
		expect(engine).toContain(`declare class Pass {
	constructor(depth: number);
	draw(): void;
}
export type { Pass };`);
		expect(addon).toContain('readonly pass?: typeof Pass;');
	});

	it('keeps a private constructor, which stops users from constructing the class', () => {
		expect(engine).toContain(`export declare class Loader {
	private constructor();
	static make(): Loader;
}`);
	});

	it('shows a type that the API names and no entry point exports, with its file only when two share a name', () => {
		expect(engine).toContain(`// Hidden, from packages/engine/src/engine.ts
interface Hidden {
	depth: number;
}`);
		expect(engine).toContain(`// Hidden, from packages/engine/src/engine2.ts
interface Hidden {
	width: number;
}`);
		expect(engine).toContain('interface Size {\n\theight: number;\n}');
		expect(engine).not.toContain('// Size, from');
	});

	it("records each command with its options, an agent tool's input and the config file's settings", () => {
		expect(tool).toContain(`tool kit pack
	--level: string = "3"`);
		expect(tool).toContain(`tool make <arguments>
	--help, -h: boolean = false
	--out, -o: string
	--page: string, repeatable`);
		expect(tool).toContain(`tool sound check
	--strict: boolean
tool sound play
	--volume: string`);
		expect(tool).toContain(`list_things
	filter: string
	limit: number
stop`);
		expect(tool).toContain('the "tests" list of tool.json\n\nname\nsize');
	});

	it('says that an entry point of plain JavaScript ships no declarations', () => {
		expect(tool).toContain(
			'//   @null3d/tool/rules (JavaScript with no declarations: its types come from its JSDoc)',
		);
		expect(tool).toContain('export function ruleFor(id: string): string;');
	});

	it("reads an add-on against the engine's declarations, and names the engine's exports by name", () => {
		expect(addon).toContain('export declare function fit(engine: Engine, mode: Mode): Engine;');
		expect(addon).not.toContain('Types that the API names');
	});
});

describe('a name that an entry point exports, and whose declaration is marked @internal', () => {
	const internal = fixture({
		'packages/engine/package.json': JSON.stringify({
			name: '@null3d/engine',
			version: '1.2.3',
			exports: { '.': { 'null3d-source': './src/index.ts', types: './lib/index.d.ts' } },
		}),
		'packages/engine/tsconfig.json': JSON.stringify({ compilerOptions: OPTIONS }),
		'packages/engine/src/index.ts': "export { open, secret } from './parts';\n",
		'packages/engine/src/parts.ts':
			'export const open = 1;\n\n/** @internal */\nexport const secret = 2;\n',
	});
	afterAll(() => rmSync(internal, { recursive: true, force: true }));

	it('stops the check with the cause and the fix', () => {
		expect(() => readSurfaces(internal)).toThrow(
			'@null3d/engine exports secret, which its shipped declarations do not declare: a declaration marked @internal leaves them, while its export stays. Remove the export, or the @internal tag.',
		);
	});
});

describe('a command that reads two option tables', () => {
	const two = fixture({
		'packages/tool/package.json': JSON.stringify({
			name: '@null3d/tool',
			version: '1.2.3',
			bin: { tool: './bin/tool.js' },
		}),
		'packages/tool/tsconfig.json': JSON.stringify({
			compilerOptions: { ...OPTIONS, allowJs: true, checkJs: true },
		}),
		'packages/tool/bin/tool.js': "import { main } from '../src/cli.js';\n\nawait main([]);\n",
		'packages/tool/src/args.js': ARGS,
		'packages/tool/src/cli.js':
			"const COMMANDS = { sound: { load: () => import('./sound.js') } };\n\nexport const main = (/** @type {string[]} */ args) => COMMANDS.sound.load().then((m) => m.run(args));\n",
		// Its subcommand is a word that the code tests, which no table names.
		'packages/tool/src/sound.js': `import { readOptions } from './args.js';

const PLAY = /** @type {const} */ ({ volume: { type: 'string' } });
const CHECK = /** @type {const} */ ({ strict: { type: 'boolean' } });

/** @param {readonly string[]} args */
export function run(args) {
	return args[0] === 'check' ? readOptions(args, CHECK) : readOptions(args, PLAY);
}
`,
	});
	afterAll(() => rmSync(two, { recursive: true, force: true }));

	it('stops the check, since the words of its subcommands would go unrecorded', () => {
		expect(() => readSurfaces(two)).toThrow(
			'tool sound reads 2 option tables. Name its subcommands in a COMMANDS table, as the assets command does, so that the snapshot records the words that users type.',
		);
	});
});

describe('surfaceDifferences', () => {
	it('names a missing snapshot, a changed one and one of a package that is not published', () => {
		const surfaces = new Map([
			['engine', 'the engine\n'],
			['addon', 'the add-on\n'],
		]);
		writeFileSync(snapshotPath(root, 'engine'), 'the engine\n');
		writeFileSync(snapshotPath(root, 'private'), 'old\n');
		expect(surfaceDifferences(root, surfaces)).toEqual([
			{ folder: 'addon', snapshot: undefined, surface: 'the add-on\n' },
			{ folder: 'private', snapshot: 'old\n' },
		]);
		writeFileSync(snapshotPath(root, 'engine'), 'an older engine\n');
		expect(surfaceDifferences(root, surfaces)[0]).toEqual({
			folder: 'engine',
			snapshot: 'an older engine\n',
			surface: 'the engine\n',
		});
		for (const folder of ['engine', 'private']) rmSync(join(root, 'packages', folder, SNAPSHOT));
	});
});

describe('snapshotDiff', () => {
	it("prints the changed lines without git's own header", () => {
		const text = snapshotDiff('a\nb\nc\n', 'a\nB\nc\n');
		expect(text).toContain('-b\n+B');
		expect(text).not.toContain('diff --git');
		expect(text).not.toContain('+++');
	});

	it('prints a missing snapshot as added lines', () => {
		expect(snapshotDiff(undefined, 'new\n')).toContain('+new');
	});
});

describe('writeSnapshots', () => {
	it('writes a changed snapshot and removes one of a package that is not published', () => {
		const at = fixture({ 'packages/a/x': '', 'packages/gone/api-snapshot.txt': 'old\n' });
		try {
			expect(
				writeSnapshots(at, [
					{ folder: 'a', surface: 'the api\n' },
					{ folder: 'gone', snapshot: 'old\n' },
				]),
			).toEqual([`wrote packages/a/${SNAPSHOT}`, `removed packages/gone/${SNAPSHOT}`]);
			expect(readFileSync(snapshotPath(at, 'a'), 'utf8')).toBe('the api\n');
			expect(existsSync(snapshotPath(at, 'gone'))).toBe(false);
		} finally {
			rmSync(at, { recursive: true, force: true });
		}
	});
});

describe('apiLimit', () => {
	it('reads nothing while the shader modules are out of date', () => {
		expect(apiLimit(root, false).state).toBe('unmeasured');
	});

	it('holds when every snapshot matches, and is past it when one differs', () => {
		for (const [folder, surface] of readSurfaces(root))
			writeFileSync(snapshotPath(root, folder), surface);
		try {
			expect(apiLimit(root, true)).toEqual({
				state: 'within',
				detail: `each of 3 packages matches its ${SNAPSHOT}`,
			});
			writeFileSync(snapshotPath(root, 'addon'), 'an older add-on\n');
			const past = apiLimit(root, true);
			expect(past.state).toBe('past');
			expect(past.detail).toContain('the first is packages/addon');
		} finally {
			for (const folder of ['addon', 'engine', 'tool']) rmSync(snapshotPath(root, folder));
		}
	});
});
