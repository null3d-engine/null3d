import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { workflowMatrices } from './ci-passes';
import { moduleShare, wgslModules } from './wgsl-modules';

const ROOT = join(import.meta.dir, '../..');

describe("the packing test's modules", () => {
	const modules = wgslModules(ROOT);
	const weights = new Map(modules.map(({ name, weight }) => [name, weight]));
	const parts = (workflowMatrices(ROOT)['shader-compiler-plugin'] ?? []).flatMap(({ share }) =>
		share ? [moduleShare(modules, String(share))] : [],
	);

	it("puts every module in exactly one of the workflow's parts", () => {
		expect(parts.length).toBeGreaterThan(1);
		expect(parts.flat().sort()).toEqual(moduleShare(modules));
	});

	it('gives the parts about equal weight', () => {
		const loads = parts.map((names) =>
			names.reduce((sum, name) => sum + (weights.get(name) ?? Number.NaN), 0),
		);
		const mean = loads.reduce((sum, load) => sum + load, 0) / loads.length;
		for (const load of loads) expect(Math.abs(load / mean - 1)).toBeLessThan(0.05);
	});

	it('weighs a custom material by the builds that its WGSL has', () => {
		// Plain materials, in a file of its own and 19 in the sketch of the light functions.
		expect(weights.get('tests/fixtures/hot-reload/tint.wgsl')).toBe(1);
		expect(weights.get('tests/pages/sketches/light-hooks-sketch.ts')).toBe(28);
		// A clear coat doubles the builds, and a surface that names its alpha has over four times them.
		expect(weights.get('examples/addons/car-paint/paint.wgsl')).toBe(2);
		expect(weights.get('tests/pages/sketches/custom-dissolve-sketch.ts')).toBe(3.5);
		// Every color of an unlit material holds an opacity, so it has the same builds.
		expect(weights.get('tests/pages/sketches/late-material-sketch.ts')).toBe(3.5);
	});

	it('weighs an effect and a full shader as less than any material', () => {
		expect(weights.get('examples/addons/lens-kit/lens.wgsl')).toBeLessThan(1);
		expect(weights.get('examples/rain/sketch.ts')).toBeLessThan(1);
	});
});
