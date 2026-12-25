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
	return at < 0 ? undefined : source.slice(at, source.indexOf('\n}', at) + 2);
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

	it('returns a value of the declared type from each function of every engine shader', () => {
		const returns: Record<string, string> = {
			cluster_sample: 'ClusterSample',
			area_light: 'Reflected',
			clustered_light: 'Reflected',
			environment_radiance: 'vec3<f32>',
			environment_irradiance: 'vec3<f32>',
			probe_light: 'ProbeLight',
			probe_grid_irradiance: 'vec3<f32>',
			probe_surrounding: 'Surrounding',
			screen_reflection: 'vec4<f32>',
			screen_read: 'ScreenRead',
			shadow_catcher: 'vec4<f32>',
		};
		// The shader compiler numbers a name that it meets twice, which the edit would not find.
		const heads = new RegExp(`fn (${NAMES.join('|')})(_\\d*)?\\([^{]*?\\) -> ([^{]+?) \\{`, 'g');
		const seen = new Set<string>();
		const wrong = new Set<string>();
		for (const source of wgslModuleTexts()) {
			for (const { 0: head, 1: name = '', 2: number, 3: type, index } of source.matchAll(heads)) {
				seen.add(name);
				if (number !== undefined || type !== returns[name]) wrong.add(head);
				const body = source.slice(index, source.indexOf('\n}', index));
				if (name === 'screen_read' && !body.includes('NO_SCREEN_VALUES')) wrong.add(head);
			}
		}
		expect([...wrong]).toEqual([]);
		expect([...seen].sort()).toEqual([...NAMES].sort());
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
