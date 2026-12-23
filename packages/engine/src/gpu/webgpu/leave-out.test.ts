import { describe, expect, it } from 'bun:test';
import { everyWgslShader } from '../../../../../tests/lib/shader-builds.ts';
import { LEFT_OUT_PARTS } from '../../shared/left-out';
import { leaveOut } from './leave-out';

const NAMES = [
	'area_light',
	'probe_surrounding',
	'probe_grid_irradiance',
	'screen_read',
	'screen_reflection',
	'shadow_catcher',
];

describe('leaving lighting out of a shader', () => {
	it('gives the function its answer for a frame without that light, and keeps the rest', () => {
		const source =
			'fn before() -> f32 { return 1f; }\nfn area_light(kind: u32) -> Reflected {\n    if (kind == 2u) { return tube(); }\n    return rectangle();\n}\nfn after() -> f32 { return 2f; }\n';
		expect(leaveOut(source, ['area_lights'])).toBe(
			'fn before() -> f32 { return 1f; }\nfn area_light(kind: u32) -> Reflected {\n    return Reflected();\n}\nfn after() -> f32 { return 2f; }\n',
		);
	});

	it('leaves a shader without that light as it is', () => {
		const source = 'fn area_light_2(kind: u32) -> f32 { return 1f; }';
		expect(leaveOut(source, LEFT_OUT_PARTS)).toBe(source);
	});

	it('returns a value of the declared type from each function of every engine shader', async () => {
		const returns: Record<string, string> = {
			area_light: 'Reflected',
			probe_surrounding: 'Surrounding',
			probe_grid_irradiance: 'vec3<f32>',
			screen_read: 'ScreenRead',
			screen_reflection: 'vec4<f32>',
			shadow_catcher: 'vec4<f32>',
		};
		// The shader compiler numbers a name that it meets twice, which the edit would not find.
		const heads = new RegExp(`fn (${NAMES.join('|')})(_\\d*)?\\([^{]*?\\) -> ([^{]+?) \\{`, 'g');
		const seen = new Set<string>();
		const wrong = new Set<string>();
		for (const source of wgslSources(await everyWgslShader())) {
			for (const [head, name = '', number, type] of source.matchAll(heads)) {
				seen.add(name);
				if (number !== undefined || type !== returns[name]) wrong.add(head);
				if (name === 'screen_read' && !source.includes('const NO_SCREEN_VALUES')) wrong.add(head);
			}
		}
		expect([...wrong]).toEqual([]);
		expect([...seen].sort()).toEqual([...NAMES].sort());
	});
});

/** Each distinct WGSL text in `value`, at any depth. */
function wgslSources(value: unknown): Set<string> {
	const found = new Set<string>();
	const visited = new Set<object>();
	const visit = (at: unknown): void => {
		if (typeof at !== 'object' || at === null || visited.has(at)) return;
		visited.add(at);
		const { source } = at as { source?: unknown };
		if (typeof source === 'string') found.add(source);
		for (const inner of at instanceof Map ? at.values() : Object.values(at)) visit(inner);
	};
	visit(value);
	return found;
}
