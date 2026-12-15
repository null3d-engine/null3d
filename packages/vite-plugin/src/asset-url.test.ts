import { describe, expect, test } from 'bun:test';
import { mayCallAssetUrl, rewriteAssetUrlCalls } from './asset-url.ts';

describe('the asset URL rewrite', () => {
	test('rewrites calls from the URL service, following aliases', () => {
		const code = [
			"import { assetUrl as fileUrl } from '@null3d/engine/host/services/url';",
			"const task = fileUrl('./select-task.ts');",
			"const wasm = fileUrl('../dist/splats.wasm');",
		].join('\n');
		expect(mayCallAssetUrl(code)).toBe(true);
		expect(rewriteAssetUrlCalls(code)).toBe(
			[
				"import { assetUrl as fileUrl } from '@null3d/engine/host/services/url';",
				"const task = new URL('./select-task.ts', import.meta.url);",
				"const wasm = new URL('../dist/splats.wasm', import.meta.url);",
			].join('\n'),
		);
	});

	test('leaves modules without a literal URL service call as they are', () => {
		expect(mayCallAssetUrl("import { url } from './url';")).toBe(false);
		expect(rewriteAssetUrlCalls("import { url } from './url';")).toBeUndefined();
		const other = "import { assetUrl } from './other';\nassetUrl('./a.ts');";
		expect(rewriteAssetUrlCalls(other)).toBeUndefined();
	});
});
