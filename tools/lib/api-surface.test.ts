import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	apiPackage,
	readSurfaces,
	SNAPSHOT,
	snapshotPath,
	surfaceDifferences,
	VERSION_MARK,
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
export { Engine, type EngineOptions, createEngine } from './engine';
export type { Mode } from './mode';
export * as vec from './vec';
export const VERSION = '1.2.3';
export const PLUGIN_INTERFACE_VERSION = 2;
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
import { Engine, type Mode } from '@null3d/engine';

export function fit(engine: Engine, mode: Mode): Engine {
	return engine;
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
	'packages/addon/package.json': JSON.stringify({
		name: '@null3d/addon',
		version: '1.2.3',
		exports: { '.': { 'null3d-source': './src/index.ts', types: './lib/index.d.ts' } },
		bin: { addon: './bin/addon.js' },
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
		expect(apiPackage(root, 'addon').commands).toEqual(['addon']);
	});
});

describe('readSurfaces', () => {
	const surfaces = readSurfaces(root);
	const engine = surfaces.get('engine') ?? '';
	const addon = surfaces.get('addon') ?? '';

	it('reads every published package and no private one', () => {
		expect([...surfaces.keys()].sort()).toEqual(['addon', 'engine']);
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

	it('shows a type that the API names and no entry point exports', () => {
		expect(engine).toContain(`// Hidden, from packages/engine/src/engine.ts
interface Hidden {
	depth: number;
}`);
	});

	it("reads an add-on against the engine's declarations, and names the engine's exports by name", () => {
		expect(addon).toContain('export declare function fit(engine: Engine, mode: Mode): Engine;');
		expect(addon).toContain('// Commands: addon');
		expect(addon).not.toContain('Types that the API names');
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
