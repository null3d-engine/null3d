import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { glslParagraphs } from '../../../../tests/lib/shader-builds.ts';
import { SHADERS as OBJECT_PARTS_GLSL } from '../generated/shaders-object-parts-glsl';
import { partJoiner } from '../gpu/part-joiner';
import { leaveOutGlsl } from '../gpu/webgl2/leave-out';
import { leaveOut } from '../gpu/webgpu/leave-out';
import { blockEnd, LEFT_OUT_PARTS, type LeftOutPart } from './left-out';

/**
 * The kinds that must all be left out before each function's code goes, written out apart from
 * the engine's own table, so a wrong row there fails here.
 */
const NEEDS: Readonly<Record<string, readonly LeftOutPart[]>> = {
	cluster_sample: ['local_lights'],
	area_light: ['area_lights'],
	clustered_light: ['local_lights', 'area_lights'],
	environment_radiance: ['environment'],
	environment_irradiance: ['environment'],
	probe_light: ['probes'],
	probe_grid_light: ['probes'],
	probe_grid_behind: ['probes'],
	probe_surrounding: ['environment', 'probes'],
	screen_reflection: ['screen_reflections'],
	screen_read: ['screen_light', 'screen_reflections'],
	shadow_catcher: ['shadow_catcher'],
};

/** Where one paragraph of a generated file ends and the next begins. */
const SEAM = '`;\nexport const ';

/** Each kind alone, and each pair of kinds. */
const LISTS: readonly (readonly LeftOutPart[])[] = LEFT_OUT_PARTS.flatMap((part, i) => [
	[part],
	...LEFT_OUT_PARTS.slice(i + 1).map((other) => [part, other]),
]);

/** The shader library's WGSL source files, the shaders' own and their library's. */
function* wgslSources(): Generator<string> {
	const root = join(import.meta.dir, '../../../../crates/null3d-shaders/wgsl');
	for (const dir of [root, join(root, 'lib')])
		for (const name of readdirSync(dir).sort())
			if (name.endsWith('.wgsl')) yield readFileSync(join(dir, name), 'utf8');
}

/** The probe grid's part in GLSL, whose full function bodies a built shader takes on first use. */
const GLSL_PARTS = partJoiner('glsl', OBJECT_PARTS_GLSL.object_parts);

/**
 * The GLSL paragraphs with the probe grid's part joined into the shaders that fit it, as a scene
 * that uses a probe grid draws. A built shader without the part holds its short form, whose body
 * the leave-out cut already gives, so cutting that text changes nothing.
 */
function* glslWithParts(): Generator<string> {
	for (const text of glslParagraphs()) {
		yield GLSL_PARTS.fits('probe_grid', text) ? GLSL_PARTS.join('probe_grid', text).source : text;
	}
}

/** Each GPU path: the texts that its builds hold, how a function opens there, and its cut. */
const PATHS = [
	{
		// The shader library's own WGSL holds each function whole, where the generated paragraphs
		// split some of them.
		name: 'WebGPU',
		texts: wgslSources,
		head: (name: string) => new RegExp(`\\bfn ${name}\\(`, 'g'),
		cut: leaveOut,
	},
	{
		name: 'WebGL2',
		texts: glslWithParts,
		head: (name: string) => new RegExp(`^\\w+ ${name}\\(`, 'gm'),
		cut: leaveOutGlsl,
	},
] as const;

/**
 * The first whole text of each function that a path's texts hold: a function whose braces close at
 * its last line, within one paragraph of a generated file.
 */
function functionTexts(path: (typeof PATHS)[number]): Map<string, string> {
	const found = new Map<string, string>();
	for (const text of path.texts())
		for (const name of Object.keys(NEEDS))
			for (const { index: at } of text.matchAll(path.head(name))) {
				if (found.has(name)) break;
				const end = text.indexOf('\n}', at);
				const own = end < 0 ? '' : text.slice(at, end + 2);
				const open = own.indexOf('{');
				if (open > 0 && blockEnd(own, open) === own.length && !own.includes(SEAM))
					found.set(name, own);
			}
	return found;
}

describe('the kinds of lighting that a page can leave out', () => {
	for (const path of PATHS)
		it(`each cut only their own functions, alone and in pairs, on ${path.name}`, () => {
			const functions = functionTexts(path);
			expect([...functions.keys()].sort()).toEqual(Object.keys(NEEDS).sort());
			const wrong: string[] = [];
			for (const list of LISTS) {
				const cut = [...functions].filter(([, text]) => path.cut(text, list) !== text);
				const expected = Object.entries(NEEDS).filter(([, needs]) =>
					needs.every((part) => list.includes(part)),
				);
				const names = (pairs: readonly (readonly [string, unknown])[]) =>
					pairs.map(([name]) => name).sort();
				if (names(cut).join() !== names(expected).join())
					wrong.push(`${list.join('+')}: ${names(cut).join(', ') || 'none'}`);
			}
			expect(wrong).toEqual([]);
		});
});
