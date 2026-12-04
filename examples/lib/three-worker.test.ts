import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { DrawnFrames, measuredFigures } from './three-worker';

describe('the three.js worker', () => {
	test('frames that draw nothing are not drawn frames', () => {
		const drawn = new DrawnFrames();
		drawn.note(0, 10);
		expect(drawn.count).toBe(0);
		expect(drawn.since(0)).toBe(false);
		drawn.note(3, 20);
		expect(drawn.count).toBe(1);
		expect(drawn.since(20)).toBe(true);
		expect(drawn.since(21)).toBe(false);
	});

	test('a measurement with no drawn frame has no frame rate, whatever the empty frames ran at', () => {
		const means = new Float64Array([120, 120, 0.002, 0.001, 0.001, 0]);
		expect(measuredFigures(means, false)).toEqual({
			frames: 0,
			fps: 0,
			cpuMs: null,
			codeMs: null,
			renderMs: null,
		});
		expect(measuredFigures(means, true).fps).toBe(120);
	});

	// A guard on the wiring: every frame notes its draws, and every measurement goes through the
	// rule, so empty frames can never count as a frame rate again.
	test('every frame and every measurement goes through the drawn-frame rule', () => {
		const source = readFileSync(new URL('./three-worker.ts', import.meta.url), 'utf8');
		expect(source).toContain('this.drawn.note(renderer.info.render.drawCalls');
		const posts = source.match(/type: 'measured'/g) ?? [];
		const ruled = source.match(/type: 'measured', id, \.\.\.measuredFigures\(/g) ?? [];
		expect(posts.length).toBeGreaterThan(0);
		expect(ruled.length).toBe(posts.length);
		expect(source).toContain('measuredFigures(means, this.drawn.since(');
	});

	// A guard on the start: a live three.js run starts at its first frame that draws, as null3D's run
	// starts at its first frame, so a warm-up and a measurement never fall in three.js's shader builds.
	test('a live three.js run starts at its first frame that draws', () => {
		const worker = readFileSync(new URL('./three-worker.ts', import.meta.url), 'utf8');
		expect(worker).toContain(
			"if (drawnBefore === 0 && this.drawn.count > 0) this.post({ type: 'drawn' });",
		);
		const page = readFileSync(new URL('./compare.ts', import.meta.url), 'utf8');
		const started = page.slice(page.indexOf("case 'started':"), page.indexOf("case 'held':"));
		expect(started).toContain("case 'drawn':");
		expect(started.split("case 'drawn':")[0]).not.toContain('started({');
		expect(started.split("case 'drawn':")[1]).toContain('if (!held) started({ label });');
	});
});
