// The block that presses a mark is one piece of WGSL in two files, the compute pass and its WebGL2
// form, because a shader cannot import another file of an add-on. This test fails when one of them is
// edited alone, and when the script and the shader space a tire's ribs apart.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const block = (text: string) =>
	text.slice(text.indexOf('// <ground-marks>'), text.indexOf('// </ground-marks>'));

test('both forms of the pass press a mark with the same code', () => {
	const compute = block(read('./marks.wgsl'));
	expect(compute).toContain('fn mark_press(');
	expect(block(read('./marks.fallback.wgsl'))).toBe(compute);
});

test('the script counts the ribs at the distance that the shader draws them', () => {
	const drawn = read('./marks.wgsl').match(/MARK_RIBS: f32 = ([\d.]+)/)?.[1];
	expect(read('./index.ts')).toContain(`const RIBS = ${drawn};`);
});
