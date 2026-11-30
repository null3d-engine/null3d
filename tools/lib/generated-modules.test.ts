import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'vite';
import { scaledBudget } from '../../tests/lib/run-budget.ts';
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

	// The plugin rests on two rules inside Vite: it drops the map of a transform that left the code
	// as it was, and it writes no map of its own into an answer whose map has empty mappings. A
	// real server shows whether a Vite release still keeps both.
	it(
		'makes a real Vite server send each generated module without a map, and others with one',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'generated-modules-'));
			const files = {
				// A table of shared paragraphs imports nothing, so no other plugin changes its code.
				'packages/engine/src/generated/shader-paragraphs-glsl-test.js':
					'export const SHARED_0 = `vec4 colour() {\n    return vec4(1.0);\n}`;\n',
				// A generated TypeScript module, whose type stripping makes a map of its own.
				'packages/engine/src/generated/core.ts':
					'export const TABLE: readonly number[] = [1, 2, 3];\nexport const NAME: string = "core";\n',
				'packages/engine/src/render/refresh.ts':
					'export class RefreshMeter {\n\treadonly samples: number = 32;\n}\n',
			};
			for (const [path, text] of Object.entries(files)) {
				mkdirSync(dirname(join(root, path)), { recursive: true });
				writeFileSync(join(root, path), text);
			}
			const server = await createServer({
				root,
				configFile: false,
				logLevel: 'silent',
				plugins: [generatedModulesWithoutMaps()],
				server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
				optimizeDeps: { noDiscovery: true, entries: [] },
			});
			try {
				await server.listen();
				const address = server.httpServer?.address();
				const port = typeof address === 'object' && address ? address.port : 0;
				const answer = async (path: string) =>
					(await fetch(`http://127.0.0.1:${port}/${path}`)).text();
				const paragraphs = await answer(
					'packages/engine/src/generated/shader-paragraphs-glsl-test.js',
				);
				expect(paragraphs).toBe(
					`${files['packages/engine/src/generated/shader-paragraphs-glsl-test.js']}\n`,
				);
				const core = await answer('packages/engine/src/generated/core.ts');
				expect(core).toContain('export const TABLE = [');
				expect(core).not.toContain('sourceMappingURL');
				expect(await answer('packages/engine/src/render/refresh.ts')).toContain('sourceMappingURL');
			} finally {
				await server.close();
				rmSync(root, { recursive: true, force: true });
			}
		},
		scaledBudget(30_000),
	);
});
