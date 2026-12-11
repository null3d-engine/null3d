import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { PACKAGES } from '../../tools/lib/packages.ts';
import { declarationFaults } from './declarations.ts';

const ENGINE = new URL('../../packages/engine/', import.meta.url);
const BAKED_LIGHT = new URL('../../packages/baked-light/', import.meta.url);

/** The engine's shipped modules that ship a declaration file beside them, by folder. */
function declaredModules(): Map<string, string[]> {
	const shipped = new Set(PACKAGES.engine?.required);
	const folders = new Map<string, string[]>();
	for (const file of shipped) {
		const found = /^(.*\/)([^/]+)\.js$/.exec(file);
		if (!found || !shipped.has(`${found[1]}${found[2]}.d.ts`)) continue;
		const [, folder = '', name = ''] = found;
		folders.set(folder, [...(folders.get(folder) ?? []), name]);
	}
	return folders;
}

/** The text of a baked light file with `from` replaced by `to`, which must change it. */
function plant(file: string, from: string, to: string): Record<string, string> {
	const text = readFileSync(new URL(file, BAKED_LIGHT), 'utf8');
	expect(text).toContain(from);
	return { [file]: text.replace(from, to) };
}

test('each module that the engine ships with a declaration file declares what it exports, with the same types both ways', () => {
	const folders = declaredModules();
	expect(Object.fromEntries(folders)).toEqual({
		'levels/': ['planner', 'card-groups', 'pieces'],
		'baked-light/': ['half-float', 'payload', 'placement', 'stats'],
		'textures/': ['index', 'ktx2', 'memory'],
		'quality/': ['settings'],
	});
	for (const [folder, names] of folders)
		expect(declarationFaults(new URL(folder, ENGINE), names)).toEqual([]);
	expect(declarationFaults(BAKED_LIGHT, ['half-float', 'payload', 'placement', 'stats'])).toEqual(
		[],
	);
});

test('the declaration check finds a wrong return type, a wrong constant and an export on one side alone', () => {
	const names = ['payload', 'stats'];
	const check = (planted: Record<string, string>) => declarationFaults(BAKED_LIGHT, names, planted);
	const returned = check(
		plant(
			'stats.d.ts',
			'\tminRadiance?: number,\n): RadianceStats;',
			'\tminRadiance?: number,\n): string;',
		),
	);
	expect(returned).toHaveLength(2);
	for (const fault of returned)
		expect(fault).toMatch(/^stats: .*'radianceStats\(\.\.\.\)'.*'string'/);
	const constant = check(plant('payload.d.ts', 'DIRECTION_BYTES: 3;', 'DIRECTION_BYTES: 4;'));
	expect(constant).toHaveLength(2);
	for (const fault of constant) expect(fault).toMatch(/^payload: .*'DIRECTION_BYTES'/);
	const left = check(
		plant('payload.d.ts', 'export declare function directionSrgbTable(): Uint8Array;', ''),
	);
	expect(left).toContain('payload: the declarations leave out directionSrgbTable');
	const extra = check(
		plant(
			'payload.d.ts',
			'export declare function directionSrgbTable(): Uint8Array;',
			'export declare function directionSrgbTable(): Uint8Array;\nexport declare function extra(): void;',
		),
	);
	expect(extra).toContain('payload: the module does not export extra');
	const unwritten = check(
		plant('payload.js', 'export function directionSrgbTable()', 'function directionSrgbTable()'),
	);
	expect(unwritten).toContain('payload: the module does not export directionSrgbTable');
});
