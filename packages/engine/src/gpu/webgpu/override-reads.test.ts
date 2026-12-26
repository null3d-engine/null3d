import { describe, expect, it } from 'bun:test';
import { entryPart } from './entry-part';
import { leaveOut } from './leave-out';
import { overridesOf, readConstants } from './override-reads';

const SOURCE = [
	'@id(1000) override position_scale: f32 = 1.0;',
	'@id(1002) override uv_scale: f32 = 1.0;',
	'@id(1100) override bright: bool = true;',
	'fn mesh_uv(uv: vec2f) -> vec2f { return uv * uv_scale; }',
	'fn lift(uv: vec2f) -> vec2f { return mesh_uv(uv) + vec2f(1.0); }',
	'fn screen_reflection(hit: vec2f) -> vec4<f32> {',
	'    if bright { return vec4f(hit, 0.0, 1.0); }',
	'    return vec4<f32>();',
	'}',
	'@vertex',
	'fn vs(@location(0) p: vec3f, @location(2) uv: vec2f) -> @builtin(position) vec4f {',
	'    return vec4f(p * position_scale + vec3f(lift(uv), 0.0), 1.0);',
	'}',
	'@fragment fn fs() -> @location(0) vec4f { return screen_reflection(vec2f()); }',
	'@compute @workgroup_size(64) fn main() { _ = position_scale; }',
].join('\n');

describe('the overrides that an entry point reads', () => {
	it('counts the reads of every function that the entry point calls, at any depth', () => {
		expect([...overridesOf(entryPart(SOURCE, 'vs'))].sort()).toEqual([1000, 1002]);
		expect([...overridesOf(entryPart(SOURCE, 'fs'))]).toEqual([1100]);
		expect([...overridesOf(entryPart(SOURCE, 'main'))]).toEqual([1000]);
	});

	it('loses the read that a left-out function held', () => {
		expect([...overridesOf(entryPart(leaveOut(SOURCE, ['screen_reflections']), 'fs'))]).toEqual([]);
	});

	it('gives a stage only the values that it reads', () => {
		const read = () => overridesOf(entryPart(SOURCE, 'vs'));
		expect(readConstants({ 1000: 2, 1100: 0 }, read)).toEqual({ 1000: 2 });
		expect(readConstants({ 1100: 0 }, read)).toBeUndefined();
		expect(readConstants(undefined, read)).toBeUndefined();
	});
});
