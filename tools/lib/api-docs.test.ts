import { describe, expect, it } from 'bun:test';
import { type ApiSymbol, readApi, renderSymbol } from './api-docs';
import { fixture } from './fixture';

const PARTS = `
/**
 * A base.
 *
 * @category api/objects
 */
export class Base {
	/** Inherited. */
	inherited(): void {}
}

/**
 * A child.
 *
 * @category api/objects
 */
export class Child extends Base {
	/** @internal */
	hiddenInternal = 1;
	private hiddenPrivate = 2;

	constructor(
		/** The name. */
		readonly name: string,
		private readonly secret: number,
	) {
		super();
	}

	/** Moves it. */
	move(x: number, order: 'a' | 'b' = 'a'): void {}

	/** The size. */
	get size(): number {
		return this.secret + this.hiddenPrivate;
	}
}

export function undocumented(): void {}

export interface Hidden {
	x: number;
}

/**
 * Options.
 *
 * @category api/objects
 */
export interface Options {
	/** Documented. */
	a: { b: number; c: [number, number] };
	d: string;
	/** Names a type the index does not export. */
	hidden: Hidden;
}

const TABLE = { alpha: 1, beta: 2 } as const;

/**
 * A code.
 *
 * @category api/objects
 */
export type Code = keyof typeof TABLE;

/**
 * Made with \`bunx @null3d/cli assets\`, which needs \`@null3d/engine\` too.
 *
 * @category api/objects
 */
export interface Tooling {
	/**
	 * Checks a page with \`bunx @null3d/cli test\` and the
	 * \`@null3d/engine\` of the project.
	 */
	check: number;
}

/** Keeps views of the memory. */
interface ViewHolder {
	/** Drops the views. */
	dropViews(): void;
}

/**
 * Keeps views.
 *
 * @category api/objects
 */
export class Holder implements ViewHolder {
	/** Drops the views. */
	dropViews(): void {}

	/** Keeps a value. */
	keep(): void {}
}

/**
 * A long union.
 *
 * @category api/objects
 */
export type Long = 'aaaaaaaaaaaaaaaaaaaa' | 'bbbbbbbbbbbbbbbbbbbb' | 'cccccccccccccccccccc' | 'dddddddddddddddddddd' | 'eeeeeeeeeeeeeeeeeeee';
`;

const HELPERS = `
import type { Pair } from './pair';

/** Makes a pair. */
export function make(): [number, number] {
	return [0, 0];
}

/** Adds two pairs into \`out\`. */
export function add<T extends Pair>(out: T, a: Pair, b: Pair): T {
	return out;
}

export function undocumentedHelper(): void {}

export const NOT_A_FUNCTION = 1;
`;

const INDEX = `export { Base, Child, Holder, undocumented } from './parts';
export type { Code, Long, Options, Tooling } from './parts';
export type { Pair } from './pair';
export type { ShaderFeature } from './generated/shader-features';
export type { OtherFeature } from './generated/other';

/**
 * Pair helpers.
 *
 * @category api/math
 */
export * as pair from './helpers';
export * as bare from './helpers';
`;

const root = fixture({
	'packages/engine/tsconfig.json': JSON.stringify({
		compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', lib: ['ES2022'] },
	}),
	'packages/engine/src/index.ts': INDEX,
	'packages/engine/src/parts.ts': PARTS,
	'packages/engine/src/helpers.ts': HELPERS,
	'packages/engine/src/pair.ts':
		'/**\n * Two numbers.\n *\n * @category api/math\n */\nexport type Pair = { [index: number]: number };\n',
	'packages/engine/src/generated/shader-features.ts':
		'/**\n * A shader feature, from a build.\n *\n * @category api/engine\n */\nexport type ShaderFeature = string;\n',
	'packages/engine/src/generated/other.ts':
		'/**\n * Another type, from a build with no tracked source.\n *\n * @category api/engine\n */\nexport type OtherFeature = string;\n',
});
const api = readApi(root);
const named = (name: string) => api.symbols.find((s) => s.name === name) as ApiSymbol;

describe('readApi', () => {
	it('reads a summary, a page and the public members a class declares itself', () => {
		const child = named('Child');
		expect(child).toMatchObject({ kind: 'class', page: 'api/objects', summary: 'A child.' });
		expect(child.extends).toEqual(['Base']);
		expect(child.members.map((m) => m.signature).sort()).toEqual([
			"move(x: number, order: 'a' | 'b' = 'a'): void",
			'readonly name: string',
			'readonly size: number',
		]);
		expect(named('Base').members.map((m) => m.name)).toEqual(['inherited']);
	});

	it("leaves out the members of the engine's own contracts", () => {
		expect(named('Holder').members.map((m) => m.name)).toEqual(['keep']);
	});

	it('links the tracked source of a built file, and drops a built file with none', () => {
		expect(named('Child').source).toBe('packages/engine/src/parts.ts');
		expect(named('pair').source).toBe('packages/engine/src/helpers.ts');
		expect(named('ShaderFeature').source).toBe('crates/null3d-shaders/src/typescript.rs');
		expect(named('OtherFeature').source).toBeUndefined();
	});

	it('prints member types as the source declares them, on one line', () => {
		expect(named('Options').members[0]?.signature).toBe('a: { b: number; c: [number, number]; }');
	});

	it('reports what keeps an export out of the reference', () => {
		const where = '(packages/engine/src/parts.ts)';
		const helpers = '(packages/engine/src/helpers.ts)';
		expect(api.problems.sort()).toEqual([
			`Options ${where} names Hidden, which its package does not export`,
			`Options ${where}: member d has no TSDoc summary`,
			`bare ${helpers} has no @category api/<page> tag`,
			`bare ${helpers} has no TSDoc summary`,
			`bare ${helpers}: member NOT_A_FUNCTION is not a function, which a namespace must hold`,
			`bare ${helpers}: member undocumentedHelper has no TSDoc summary`,
			`pair ${helpers}: member NOT_A_FUNCTION is not a function, which a namespace must hold`,
			`pair ${helpers}: member undocumentedHelper has no TSDoc summary`,
			`undocumented ${where} has no @category api/<page> tag`,
			`undocumented ${where} has no TSDoc summary`,
		]);
	});

	it('reads a namespace export: its comment from the export statement, and its functions', () => {
		const pair = named('pair');
		expect(pair).toMatchObject({
			kind: 'namespace',
			page: 'api/math',
			summary: 'Pair helpers.',
			signature: '',
		});
		expect(pair.members.map((m) => [m.signature, m.summary])).toEqual([
			['make(): [number, number]', 'Makes a pair.'],
			['add<T extends Pair>(out: T, a: Pair, b: Pair): T', 'Adds two pairs into `out`.'],
			['undocumentedHelper(): void', ''],
		]);
	});

	it('keeps a package name in a summary, which the compiler reads as a tag', () => {
		const tooling = named('Tooling');
		expect(tooling.summary).toBe(
			'Made with `bunx @null3d/cli assets`, which needs `@null3d/engine` too.',
		);
		expect(tooling.members[0]?.summary).toBe(
			'Checks a page with `bunx @null3d/cli test` and the `@null3d/engine` of the project.',
		);
	});

	it('shows an alias of private parts as the type it resolves to', () => {
		expect(named('Code').signature).toBe("type Code = 'alpha' | 'beta';");
	});

	it('prints a long union one member per line', () => {
		expect(named('Long').signature.split('\n')).toEqual([
			'type Long =',
			"\t| 'aaaaaaaaaaaaaaaaaaaa'",
			"\t| 'bbbbbbbbbbbbbbbbbbbb'",
			"\t| 'cccccccccccccccccccc'",
			"\t| 'dddddddddddddddddddd'",
			"\t| 'eeeeeeeeeeeeeeeeeeee';",
		]);
	});
});

describe('readApi with a package built on the engine', () => {
	const CONTROLS = `import type { Base, Hidden } from '../../engine/src/parts';

/**
 * Makes a base.
 *
 * @category api/controls
 */
export function makeBase(from: Base): Base {
	return from;
}

/**
 * Takes a type that no entry point exports.
 *
 * @category api/controls
 */
export function takeHidden(hidden: Hidden): Hidden {
	return hidden;
}
`;
	const both = readApi(
		fixture({
			'packages/engine/tsconfig.json': JSON.stringify({
				compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', lib: ['ES2022'] },
			}),
			'packages/engine/src/index.ts': "export { Base } from './parts';\n",
			'packages/engine/src/parts.ts': PARTS,
			'packages/controls/src/index.ts': CONTROLS,
		}),
	);

	it("reads its exports beside the engine's, and lets them name the engine's exports", () => {
		expect(both.symbols.map((s) => `${s.name} ${s.page}`)).toEqual([
			'Base api/objects',
			'makeBase api/controls',
			'takeHidden api/controls',
		]);
		expect(both.problems).toEqual([
			'takeHidden (packages/controls/src/index.ts) names Hidden, which its package does not export',
		]);
	});
});

describe('renderSymbol', () => {
	it('renders a class with its base and a table of members, with pipes escaped', () => {
		const text = renderSymbol(named('Child'));
		expect(text).toStartWith(
			'### `Child`\n\nSource: [packages/engine/src/parts.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/parts.ts).\n\nClass `Child`, which extends `Base`.\n\nA child.',
		);
		expect(text).toContain("| `move(x: number, order: 'a' \\| 'b' = 'a'): void` | Moves it. |");
	});

	it('renders a namespace with a table of its functions', () => {
		const text = renderSymbol(named('pair'));
		expect(text).toStartWith(
			'### `pair`\n\nSource: [packages/engine/src/helpers.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/helpers.ts).\n\nNamespace `pair`.\n\nPair helpers.',
		);
		expect(text).toContain('| `add<T extends Pair>(out: T, a: Pair, b: Pair): T` | Adds two pairs');
	});

	it('renders a type with its declaration', () => {
		expect(renderSymbol(named('Code'))).toBe(
			"### `Code`\n\nSource: [packages/engine/src/parts.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/parts.ts).\n\n```ts\ntype Code = 'alpha' | 'beta';\n```\n\nA code.",
		);
	});

	it('links the tracked source of a declaration that only a build writes', () => {
		const text = renderSymbol(named('ShaderFeature'));
		expect(text).toContain(
			'Source: [crates/null3d-shaders/src/typescript.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/typescript.rs).',
		);
	});

	it('leaves out the link of a built declaration with no tracked source', () => {
		const text = renderSymbol(named('OtherFeature'));
		expect(text).not.toContain('Source:');
	});
});
