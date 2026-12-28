import { describe, expect, it } from 'bun:test';
import { BENCH_SCENES, PAGE_KINDS } from './parity';
import { PHONE_SCENES, shortRunKinds, TOO_SLOW_FOR_SWIFTSHADER } from './short-runs';

describe('shortRunKinds', () => {
	it('runs every scene on every page of a real GPU', () => {
		for (const scene of BENCH_SCENES) expect(shortRunKinds(scene, false)).toEqual(PAGE_KINDS);
	});

	it('runs every scene on SwiftShader, and one scene on every page', () => {
		for (const scene of BENCH_SCENES)
			expect(shortRunKinds(scene, true), scene).toContain('null3d-webgl2');
		expect(shortRunKinds('s1', true)).toEqual(PAGE_KINDS);
		expect(shortRunKinds('s2', true)).toEqual(['null3d-webgl2']);
	});

	it("runs a phone scene's trace on three.js where SwiftShader draws the page in time", () => {
		const traced = PHONE_SCENES.filter((scene) =>
			shortRunKinds(scene, true).includes('threejs-webgl'),
		);
		expect(traced).toEqual(['s5']);
		for (const scene of traced)
			expect(TOO_SLOW_FOR_SWIFTSHADER).not.toContain(`${scene} on threejs-webgl`);
	});
});
