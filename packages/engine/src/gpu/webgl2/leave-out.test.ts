import { describe, expect, it } from 'bun:test';
import { glslParagraphs } from '../../../../../tests/lib/shader-builds.ts';
import { blockEnd, LEFT_OUT_PARTS, leftOutFunctions } from '../../shared/left-out';
import { leaveOutGlsl } from './leave-out';

describe('leaving lighting out of a GLSL shader', () => {
	it('returns the zero value of a function that returns one, and keeps the rest', () => {
		const source =
			'float before() {\n    return 1.0;\n}\nvec4 screen_reflection(vec2 hit) {\n    if (hit.y > 0.0) {\n        return vec4(hit, 0.0, 1.0);\n    }\n    return vec4(0.0);\n}\nfloat after() {\n    return 2.0;\n}\n';
		expect(leaveOutGlsl(source, ['screen_reflections'])).toBe(
			'float before() {\n    return 1.0;\n}\nvec4 screen_reflection(vec2 hit) {\n    return vec4(0.0);\n}\nfloat after() {\n    return 2.0;\n}\n',
		);
	});

	it("sets each inout member of a structure that a function fills, with the screen read's own answer", () => {
		const source =
			'void screen_read(vec3 pixel, bool blended, inout vec4 param_1, inout vec2 param_2, inout highp uint param_3) {\n    param_1 = texture(map, pixel.xy);\n}\n';
		expect(leaveOutGlsl(source, ['screen_light', 'screen_reflections'])).toBe(
			'void screen_read(vec3 pixel, bool blended, inout vec4 param_1, inout vec2 param_2, inout highp uint param_3) {\n    param_1 = NO_SCREEN_VALUES;\n    param_2 = vec2(0.0);\n    param_3 = 0u;\n}\n',
		);
	});

	it('keeps a function whose type it has no zero value for', () => {
		const source = 'Light probe_light(vec3 at) {\n    return lights[0];\n}\n';
		expect(leaveOutGlsl(source, ['probes'])).toBe(source);
	});

	it('keeps the code that a kind shares with one the page did not leave out', () => {
		const source = 'void screen_read(inout vec4 param_1) {\n    param_1 = vec4(1.0);\n}\n';
		expect(leaveOutGlsl(source, ['screen_light'])).toBe(source);
	});

	it('gives the lighting that is off from every function of the table in the WebGL2 builds', () => {
		const names = leftOutFunctions(LEFT_OUT_PARTS);
		const heads = new RegExp(`^(?:\\w+ )*?(\\w+) (${names.join('|')})\\(([^)]*)\\) \\{$`, 'gm');
		const seen = new Set<string>();
		const wrong: string[] = [];
		for (const text of glslParagraphs())
			for (const { 0: head, 1: type = '', 2: name = '', 3: params = '', index } of text.matchAll(
				heads,
			)) {
				seen.add(name);
				const open = index + head.length - 1;
				const cut = leaveOutGlsl(text.slice(index, blockEnd(text, open)), LEFT_OUT_PARTS);
				const body = cut.slice(head.length, -1).trim();
				if (body !== offBody(type, name, params)) wrong.push(`${head}\n    ${body}`);
			}
		expect(wrong).toEqual([]);
		expect([...seen].sort()).toEqual([...names].sort());
	});

	// Apple's shader compiler failed on a lit water build whose probe checks were constants while
	// the rest of its light was left out, so no kind turns those checks into constants.
	it('leaves the checks for reflection probes and a probe grid reading the frame', () => {
		const checks = ['has_probe_grid', 'has_probes'];
		const seen = new Set<string>();
		const fixed: string[] = [];
		for (const text of glslParagraphs())
			for (const name of checks) {
				const check = functionText(text, `bool ${name}(`);
				if (check === undefined) continue;
				seen.add(name);
				if (leaveOutGlsl(check, LEFT_OUT_PARTS) !== check) fixed.push(name);
			}
		expect(fixed).toEqual([]);
		expect([...seen].sort()).toEqual([...checks]);
	});
});

/**
 * The body that gives a function's light while its kind is off: zero for its value, or for each
 * member that it fills, and the screen read's mark of no screen values for its first member.
 */
function offBody(type: string, name: string, params: string): string {
	const zero = (of: string) =>
		({ float: '0.0', int: '0', uint: '0u', bool: 'false' })[of] ??
		`${of}(${({ i: '0', u: '0u', b: 'false' } as Record<string, string>)[of[0] ?? ''] ?? '0.0'})`;
	if (type !== 'void') return `return ${zero(type)};`;
	return params
		.split(',')
		.map((param) => param.trim().split(/\s+/))
		.filter((words) => words[0] === 'inout' || words[0] === 'out')
		.map((words, i) => {
			const value =
				i === 0 && name === 'screen_read' ? 'NO_SCREEN_VALUES' : zero(words.at(-2) ?? '');
			return `${words.at(-1)} = ${value};`;
		})
		.join('\n    ');
}

/**
 * The text of the function that `head` opens in `source`, to its closing line, or undefined if it
 * holds none. A generated part can end inside another function, so the text ends at its own line.
 */
function functionText(source: string, head: string): string | undefined {
	const at = source.indexOf(head);
	return at < 0 ? undefined : source.slice(at, source.indexOf('\n}', at) + 2);
}
