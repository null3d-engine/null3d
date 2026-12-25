// Every thread that runs the engine evaluates the main shader module, and its text stays in that
// thread's memory. So the module holds only what the engine itself draws with on every page: a debug
// view's or a test page's shader gets a module of its own, which `first_use = true` in the shader
// manifest gives it.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHADERS } from '../generated/shaders';

const text = readFileSync(join(import.meta.dirname, '../generated/shaders.ts'), 'utf8');

describe('the shader module that every thread loads', () => {
	it("holds the GPU timer's shader alone", () => {
		expect(Object.keys(SHADERS)).toEqual(['timer_mark']);
		expect([...text.matchAll(/^export const (\w+_SHADER)\b/gm)].map(([, name]) => name)).toEqual([
			'TIMER_MARK_SHADER',
		]);
	});

	it('imports no module of shaders as it loads', () => {
		expect(text).not.toMatch(/^(import|export) [^;]*from '\.\/shaders-/m);
	});
});
