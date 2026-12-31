// The functions of the engine core, as Rust exports them and as TypeScript describes them. Both are
// written by hand, `crates/null3d-wasm/src/lib.rs` and `CoreGlue`, so a function that one side
// renames, or whose arguments it changes, would only fail in a page. This compares the two sources,
// so it needs no build of the core.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { REQUIRED_FUNCTIONS } from './core';

/** The source folder of the crate that exports the core's functions. */
const RUST = join(import.meta.dir, '../../../../crates/null3d-wasm/src');

/** Functions that the build writes into the generated module, which no Rust source holds. */
const FROM_THE_BUILD = ['initSync', 'releaseInstance', 'dropMemoryViews'];

/** The JavaScript type of each Rust type that crosses the boundary. */
const TYPES: Record<string, string> = {
	'': 'void',
	u32: 'number',
	i32: 'number',
	f32: 'number',
	f64: 'number',
	bool: 'boolean',
	'&str': 'string',
	String: 'string',
	'&[f32]': 'Float32Array',
};

/** A type of the core's own, by its JavaScript name. A type that `TYPES` lacks stays as it is. */
const typeOf = (rust: string) => TYPES[rust.trim()] ?? `an unknown type, ${rust.trim()}`;

/** Each function that Rust exports, with its argument types and its answer as JavaScript has them. */
function rustFunctions(): Map<string, string> {
	const exported =
		/#\[wasm_bindgen(?:\(js_name = (\w+)\))?\]\s*(?:#\[[^\]]*\]\s*)*pub fn (\w+)\s*\(([^)]*)\)\s*(?:->\s*([^{]+?)\s*)?\{/g;
	const found = new Map<string, string>();
	for (const file of readdirSync(RUST).filter((name) => name.endsWith('.rs')))
		for (const [, jsName, rustName, parameters = '', answer = ''] of readFileSync(
			join(RUST, file),
			'utf8',
		).matchAll(exported)) {
			const types = parameters
				.split(',')
				.filter((parameter) => parameter.trim() !== '')
				.map((parameter) => typeOf(parameter.slice(parameter.indexOf(':') + 1)));
			found.set((jsName ?? rustName) as string, `(${types.join(', ')}) => ${typeOf(answer)}`);
		}
	return found;
}

/** Each function of an interface in a file of the engine, written as `rustFunctions` writes them. */
function describedFunctions(file: string, name: string): Map<string, string> {
	const path = join(import.meta.dir, file);
	const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
	const found = new Map<string, string>();
	for (const statement of source.statements)
		if (ts.isInterfaceDeclaration(statement) && statement.name.text === name)
			for (const member of statement.members)
				if (ts.isMethodSignature(member)) {
					const types = member.parameters.map((parameter) => parameter.type?.getText(source));
					found.set(
						member.name.getText(source),
						`(${types.join(', ')}) => ${member.type?.getText(source)}`,
					);
				}
	return found;
}

describe("the engine core's functions", () => {
	const rust = rustFunctions();
	const described = new Map([
		...describedFunctions('../errors/core-failure.ts', 'CoreErrors'),
		...describedFunctions('core.ts', 'CoreGlue'),
	]);
	for (const name of FROM_THE_BUILD) described.delete(name);

	test('are found on both sides', () => {
		expect(rust.size).toBeGreaterThan(300);
		expect(described.size).toBeGreaterThan(300);
	});

	test('take and give the types that TypeScript describes', () => {
		const wrong = [...described].filter(([name, type]) => rust.get(name) !== type);
		expect(wrong.map(([name, type]) => `${name}: ${type}, but Rust has ${rust.get(name)}`)).toEqual(
			[],
		);
	});

	test('are all described, so no export goes unused', () => {
		expect([...rust.keys()].filter((name) => !described.has(name))).toEqual([]);
	});

	test('are all in the list that a development build checks as the core loads', () => {
		const listed = new Set<string>(REQUIRED_FUNCTIONS);
		expect([...described.keys()].filter((name) => !listed.has(name))).toEqual([]);
		expect(listed.size).toBe(REQUIRED_FUNCTIONS.length);
	});
});
