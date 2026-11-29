import { describe, expect, it } from 'bun:test';
import { generatedModulesWithoutMaps } from './generated-modules.ts';

type Transform = (code: string, id: string) => { code: string; map: { mappings: string } } | null;

describe('the generated modules on the dev server', () => {
	const plugin = generatedModulesWithoutMaps();
	const transform = plugin.transform as Transform;

	it('serves the engine generated modules with an empty map, so the server writes none', () => {
		// The code changes by a final line break: Vite drops the map of a transform that changed
		// nothing, and then writes its own.
		const code = 'export const SHADERS = {};';
		for (const id of [
			'/repo/packages/engine/src/generated/shaders-coat-sheen-glsl-tone-map.js',
			'/repo/packages/engine/src/generated/shaders.ts',
			'/repo/packages/engine/src/generated/core.ts?v=1',
		])
			expect(transform(code, id)).toEqual({ code: `${code}\n`, map: { mappings: '' } });
	});

	it('leaves every other module alone', () => {
		for (const id of [
			'/repo/packages/engine/src/render/refresh.ts',
			'/repo/packages/engine/src/generated/sub/nested.ts',
			'/repo/tests/pages/generated/shaders.ts',
			'/repo/packages/engine/src/generated/notes.json',
		])
			expect(transform('x', id)).toBeNull();
	});

	it('runs on the dev server only, after the other plugins', () => {
		expect(plugin.apply).toBe('serve');
		expect(plugin.enforce).toBe('post');
	});
});
