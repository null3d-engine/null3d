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
				'const task = new URL("./select-task.ts", import.meta.url);',
				'const wasm = new URL("../dist/splats.wasm", import.meta.url);',
			].join('\n'),
		);
	});

	test('keeps strings, comments, member calls and shadowed names untouched', () => {
		const code = [
			"import { assetUrl } from '@null3d/engine/host/services/url';",
			'const text = "assetUrl(\'./a.ts\')";',
			"// assetUrl('./b.ts')",
			"const member = x.assetUrl('./c.ts');",
			"function shadowed(assetUrl) { return assetUrl('./d.ts'); }",
			"function blocked() { const assetUrl = () => 1; return assetUrl('./e.ts'); }",
			"const real = assetUrl('./f.ts');",
		].join('\n');
		const rewritten = rewriteAssetUrlCalls(code);
		expect(rewritten).toContain('const text = "assetUrl(\'./a.ts\')";');
		expect(rewritten).toContain("// assetUrl('./b.ts')");
		expect(rewritten).toContain("const member = x.assetUrl('./c.ts');");
		expect(rewritten).toContain("function shadowed(assetUrl) { return assetUrl('./d.ts'); }");
		expect(rewritten).toContain(
			"function blocked() { const assetUrl = () => 1; return assetUrl('./e.ts'); }",
		);
		expect(rewritten).toContain('const real = new URL("./f.ts", import.meta.url);');
	});

	test('recognizes aliases with dollar signs and default plus named imports', () => {
		const aliased = [
			"import { assetUrl as $u } from '@null3d/engine/host/services/url';",
			"const task = $u('./task.ts');",
		].join('\n');
		expect(rewriteAssetUrlCalls(aliased)).toBe(
			[
				"import { assetUrl as $u } from '@null3d/engine/host/services/url';",
				'const task = new URL("./task.ts", import.meta.url);',
			].join('\n'),
		);
		const mixed = [
			"import helper, { assetUrl } from '@null3d/engine/host/services/url';",
			"const task = assetUrl('./task.ts');",
			'helper(task);',
		].join('\n');
		expect(rewriteAssetUrlCalls(mixed)).toBe(
			[
				"import helper, { assetUrl } from '@null3d/engine/host/services/url';",
				'const task = new URL("./task.ts", import.meta.url);',
				'helper(task);',
			].join('\n'),
		);
	});

	test('parses TypeScript calls and leaves other helpers alone', () => {
		const code = [
			"import { assetUrl } from '@null3d/engine/host/services/url';",
			"const task: URL = assetUrl('./task.ts');",
		].join('\n');
		expect(rewriteAssetUrlCalls(code, 'task.ts')).toContain(
			'const task: URL = new URL("./task.ts", import.meta.url);',
		);
		const other = "import { assetUrl } from './other';\nassetUrl('./a.ts');";
		expect(rewriteAssetUrlCalls(other)).toBeUndefined();
	});
});
