import { describe, expect, it } from 'bun:test';
import { wgslModuleTexts } from '../../../../../tests/lib/shader-builds.ts';
import { LEFT_OUT_PARTS, leftOutFunctions } from '../../shared/left-out';
import { leaveOut } from './leave-out';

const NAMES = leftOutFunctions(LEFT_OUT_PARTS);

/** The functions that ask whether the frame holds reflection probes and a probe grid. */
const PROBE_CHECKS = ['has_probe_grid', 'has_probes'] as const;

/**
 * The text of the function that `head` opens in `source`, to its closing line, or undefined if it
 * holds none. A generated part can end inside another function, so the text ends at its own line.
 */
function functionText(source: string, head: string): string | undefined {
	const at = source.indexOf(head);
	const end = at < 0 ? -1 : source.indexOf('\n}', at);
	return end < 0 ? undefined : source.slice(at, end + 2);
}

describe('leaving lighting out of a shader', () => {
	it('gives the function its answer for a frame without that light, and keeps the rest', () => {
		const source =
			'fn before() -> f32 { return 1f; }\nfn area_light(kind: u32) -> Reflected {\n    if (kind == 2u) { return tube(); }\n    return rectangle();\n}\nfn after() -> f32 { return 2f; }\n';
		expect(leaveOut(source, ['area_lights'])).toBe(
			'fn before() -> f32 { return 1f; }\nfn area_light(kind: u32) -> Reflected {\n    return Reflected();\n}\nfn after() -> f32 { return 2f; }\n',
		);
	});

	it('keeps the code that a kind shares with one the page did not leave out', () => {
		const source =
			'fn probe_surrounding(at: vec3<f32>) -> Surrounding {\n    return look(at);\n}\n';
		expect(leaveOut(source, ['environment'])).toBe(source);
		expect(leaveOut(source, ['environment', 'probes'])).toBe(
			'fn probe_surrounding(at: vec3<f32>) -> Surrounding {\n    return Surrounding();\n}\n',
		);
	});

	it('leaves a shader without that light as it is', () => {
		const source = 'fn area_light_2(kind: u32) -> f32 { return 1f; }';
		expect(leaveOut(source, LEFT_OUT_PARTS)).toBe(source);
	});

	it('returns the value of a frame without that light from each function of every engine shader', () => {
		const returns: Record<string, string> = {
			cluster_sample: 'ClusterSample',
			area_light: 'Reflected',
			clustered_light: 'Reflected',
			environment_radiance: 'vec3<f32>',
			environment_irradiance: 'vec3<f32>',
			probe_light: 'ProbeLight',
			probe_grid_light: 'GridLight',
			probe_grid_behind: 'vec3<f32>',
			probe_surrounding: 'Surrounding',
			screen_reflection: 'vec4<f32>',
			screen_read: 'ScreenRead',
			shadow_catcher: 'vec4<f32>',
		};
		// The shader compiler numbers a name that it meets twice, which the edit would not find.
		const heads = new RegExp(`fn (${NAMES.join('|')})(_\\d*)?\\([^{]*?\\) -> ([^{]+?) \\{`, 'g');
		const seen = new Set<string>();
		const cut = new Set<string>();
		const wrong = new Set<string>();
		for (const source of wgslModuleTexts()) {
			for (const { 0: head, 1: name = '', 2: number, 3: type, index } of source.matchAll(heads)) {
				seen.add(name);
				if (number !== undefined || type !== returns[name]) wrong.add(head);
				// A part that holds its text escaped, or ends inside it, has no whole function to cut.
				const own = functionText(source.slice(index), `fn ${name}(`);
				const off = name === 'screen_read' ? screenReadOff(source) : `${type}()`;
				if (own === undefined || off === undefined) continue;
				cut.add(name);
				if (leaveOut(own, LEFT_OUT_PARTS) !== `${head}\n    return ${off};\n}`) wrong.add(head);
			}
		}
		expect([...wrong]).toEqual([]);
		expect([...seen].sort()).toEqual([...NAMES].sort());
		expect([...cut].sort()).toEqual([...NAMES].sort());
	});

	// Apple's shader compiler failed on a lit water build whose probe checks were constants while
	// the rest of its light was left out, so no kind turns those checks into constants.
	it('leaves the checks for reflection probes and a probe grid reading the frame', () => {
		const seen = new Set<string>();
		const fixed: string[] = [];
		for (const text of wgslModuleTexts())
			for (const name of PROBE_CHECKS) {
				const check = functionText(text, `fn ${name}(`);
				if (check === undefined) continue;
				seen.add(name);
				if (leaveOut(check, LEFT_OUT_PARTS) !== check) fixed.push(name);
			}
		expect(fixed).toEqual([]);
		expect([...seen].sort()).toEqual([...PROBE_CHECKS]);
	});
});

/**
 * The screen read of a frame with no screen pass: the mark of no screen values for its first
 * member and zero for the rest, as the structure in `source` lists them, or undefined where
 * `source` lacks the structure.
 */
function screenReadOff(source: string): string | undefined {
	// A part can hold the GLSL form of the structure too, whose members name no type after a colon.
	const members = /struct ScreenRead \{(\s+\w+: [^}]*)\}/.exec(source)?.[1];
	if (members === undefined) return undefined;
	const types = [...members.matchAll(/\w+: ([^,\n]+),?/g)].map(
		({ 1: type }) => `${type?.trim()}()`,
	);
	return `ScreenRead(${['NO_SCREEN_VALUES', ...types.slice(1)].join(', ')})`;
}
