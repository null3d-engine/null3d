import { describe, expect, test } from 'bun:test';
import { DEFAULT_BRIGHTEST, displayBrightest } from './hdr-display';

describe('displayBrightest', () => {
	const screen = { tier: 'webgpu', hdr: true, extended: true, screen: () => true } as const;

	test('shows light past white only for a page that asks for it', () => {
		expect(displayBrightest(undefined, undefined, screen)).toBe(1);
		expect(displayBrightest(false, undefined, screen)).toBe(1);
		expect(displayBrightest(true, undefined, screen)).toBe(DEFAULT_BRIGHTEST);
		expect(displayBrightest({}, undefined, screen)).toBe(DEFAULT_BRIGHTEST);
		expect(displayBrightest({ brightest: 2.5 }, undefined, screen)).toBe(2.5);
	});

	test('keeps a value between white and the most, and ignores one that is no number', () => {
		expect(displayBrightest({ brightest: 0.2 }, undefined, screen)).toBe(1);
		expect(displayBrightest({ brightest: 900 }, undefined, screen)).toBe(16);
		expect(displayBrightest({ brightest: Number.NaN }, undefined, screen)).toBe(DEFAULT_BRIGHTEST);
	});

	test('leaves the canvas as it is where the path, the browser or the screen cannot show it', () => {
		for (const without of [
			{ tier: 'webgl2' },
			{ tier: 'webgpu-compat' },
			{ hdr: false },
			{ extended: false },
			{ screen: () => false },
		] as const)
			expect(displayBrightest(true, undefined, { ...screen, ...without })).toBe(1);
	});

	test('the switch wins over the option, and draws for an HDR screen on any screen', () => {
		const plain = { ...screen, screen: () => false };
		expect(displayBrightest(undefined, true, plain)).toBe(DEFAULT_BRIGHTEST);
		expect(displayBrightest({ brightest: 3 }, true, plain)).toBe(3);
		expect(displayBrightest(true, false, screen)).toBe(1);
		// No switch gives a path or a browser what it lacks.
		expect(displayBrightest(true, true, { ...plain, extended: false })).toBe(1);
	});
});
