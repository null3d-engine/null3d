import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { SHADER_COVER_FILE } from './report-collector.ts';
import {
	coverModuleList,
	coverPartBytes,
	coverParts,
	PERMUTATION_BITS,
	writeShaderCover,
} from './shader-cover.ts';
import {
	glslProgramNamesByModule,
	glslProgramsByName,
	pipelinesOfModule,
} from './shader-programs.ts';

/** The most bytes of shader modules that one part downloads: Safari stalls on the whole set. */
const MOST_BYTES_PER_PART = 200_000_000;

describe("the shaders page's cover of the engine's builds", () => {
	const chosen = coverParts().flatMap((part) => part.flatMap(({ programs }) => programs));
	const every = new Set([...glslProgramNamesByModule().values()].flat());

	it('holds a program of every shader, pipeline and permutation bit of the engine, each once', () => {
		const group = (name: string) => name.replace(/\..*\./, '.');
		expect(new Set(chosen.map(group))).toEqual(new Set([...every].map(group)));
		const bitsIn = (names: Iterable<string>) =>
			PERMUTATION_BITS.filter((bit) =>
				[...names].some((name) => `_${name.split('.')[1]}_`.includes(`_${bit}_`)),
			);
		expect(bitsIn(chosen)).toEqual(bitsIn(every));
		expect(new Set(chosen).size).toBe(chosen.length);
		expect(chosen.every((name) => every.has(name))).toBe(true);
	});

	it('compiles a small share of the programs, from modules that a Mac can download', () => {
		expect(chosen.length).toBeLessThan(2000);
		for (const part of coverParts()) expect(coverPartBytes(part)).toBeLessThan(MOST_BYTES_PER_PART);
	});

	it('reads as many programs of each build from the modules as the other counts do', () => {
		const counts = new Map<string, number>();
		for (const names of glslProgramNamesByModule().values())
			for (const name of names) {
				const build = name.slice(0, name.lastIndexOf('.'));
				counts.set(build, (counts.get(build) ?? 0) + 1);
			}
		const held = [...glslProgramsByName()].filter(([, count]) => count > 0);
		expect([...counts].sort()).toEqual(held.sort());
		expect([...every].filter((name) => name.endsWith('.'))).toEqual([]);
	});

	it('writes the parts where the dev server reads them', () => {
		writeShaderCover();
		expect(JSON.parse(readFileSync(SHADER_COVER_FILE, 'utf8'))).toEqual(coverParts());
		expect(coverParts().flat()).toHaveLength(coverModuleList().length);
	});
});

describe('the pipelines that a module names', () => {
	it('reads each build with the pipelines of its programs, and a build with none', () => {
		const text = [
			'const webgl2_skin = {',
			'export const SHADERS = {',
			'\tlit: {',
			'\t\twebgl2_skin: {',
			'\t\t\tpermutation: 64,',
			'\t\t\tglsl: {',
			'\t\t\t\tmain: {',
			'\t\t\t\t\tvertex: {',
			'\t\t\t\t},',
			'\t\t\t\tmask: {',
			'\t\t\t\t\tvertex: {',
			'\t\twebgpu_skin: {',
			'\t\t\tpermutation: 64,',
		].join('\n');
		expect([...pipelinesOfModule(text)]).toEqual([
			['lit.webgl2_skin', ['main', 'mask']],
			['lit.webgpu_skin', []],
		]);
	});
});
