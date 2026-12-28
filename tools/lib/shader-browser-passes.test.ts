import { describe, expect, it } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fixture } from './fixture';
import { CHECKED, shaderJobFiles, shaderJobKeys } from './shader-browser-passes';

const ROOT = join(import.meta.dirname, '../..');
const WORKFLOW = '.github/workflows/ci.yml';

/** The keys of a copy of the repository's own files that they read, after one change to it. */
function keysAfter(modules: string, change: (root: string) => void = () => {}) {
	const root = fixture({});
	try {
		for (const file of [
			...shaderJobFiles(ROOT),
			WORKFLOW,
			'.github/actions',
			'package.json',
			'tests/package.json',
		]) {
			mkdirSync(dirname(join(root, file)), { recursive: true });
			cpSync(join(ROOT, file), join(root, file), { recursive: true });
		}
		change(root);
		return shaderJobKeys(root, modules);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

/** A change that puts `to` in the place of `from` in a file. */
const edit = (file: string, from: string | RegExp, to: string) => (root: string) => {
	const text = readFileSync(join(root, file), 'utf8');
	const edited = text.replace(from, to);
	expect(edited, file).not.toBe(text);
	writeFileSync(join(root, file), edited);
};

describe("the shader-browser job's pass keys", () => {
	const before = keysAfter('M');

	it('gives each shard and the check of their split a key of its own', () => {
		expect(new Set(Object.values(before)).size).toBe(Object.keys(before).length);
		expect(Object.keys(before)).toContain(CHECKED);
		expect(before['1']).toStartWith('passed-v1-shader-browser-1-');
	});

	it('changes every key with the modules, the page, the spec, the tools and the job', () => {
		const changes: Record<string, (root: string) => void> = {
			'the page': edit('tests/pages/shaders.ts', /$/, '\n// changed\n'),
			'a file that the page imports': edit('tests/pages/lib/shader-checks.ts', /$/, '\n// x\n'),
			'the engine lines that the page imports': edit(
				'packages/engine/src/gpu/webgl2/program-checks.ts',
				/$/,
				'\n// x\n',
			),
			'the spec': edit('tests/image/shaders.spec.ts', '= 150;', '= 160;'),
			'the browser flags': edit('packages/cli/src/browser.js', /$/, '\n// x\n'),
			"the dev server's step for the modules": edit(
				'tools/lib/generated-modules.ts',
				/$/,
				'\n// x\n',
			),
			'the times': edit('tests/shard-times.json', /$/, '\n'),
			Playwright: edit(
				'tests/package.json',
				/"@playwright\/test": "[^"]+"/,
				'"@playwright/test": "9.9.9"',
			),
			'the pattern': edit(WORKFLOW, "SHADER_TESTS: '", "SHADER_TESTS: 'x"),
			'the command': edit(
				WORKFLOW,
				'image/shaders.spec.ts --grep',
				'image/shaders.spec.ts -x --grep',
			),
		};
		const others = {
			'the modules': keysAfter('N'),
			...Object.fromEntries(
				Object.entries(changes).map(([name, change]) => [name, keysAfter('M', change)]),
			),
		};
		for (const [name, keys] of Object.entries(others))
			for (const [part, key] of Object.entries(keys))
				expect(key, `${name}, ${part}`).not.toBe(before[part] as string);
	});

	it('keeps every key with the same files, and after a change to another job', () => {
		expect(keysAfter('M')).toEqual(before);
		expect(keysAfter('M', edit(WORKFLOW, '\n  browser-cdn:\n', '\n  browser-cdn-x:\n'))).toEqual(
			before,
		);
	});

	it('follows every import of what the shards read, and holds little of the engine', () => {
		// The keys follow relative imports alone. An import of an engine package would bring code that
		// they do not name, and relative imports of the engine's backends would change them with
		// nearly every pull request.
		const files = shaderJobFiles(ROOT);
		for (const file of files)
			if (/\.[jt]s$/.test(file))
				expect(readFileSync(join(ROOT, file), 'utf8'), file).not.toMatch(
					/(?:from|import)\s*\(?\s*['"]@null3d\//,
				);
		const engine = files.filter((file) => file.startsWith('packages/engine/'));
		expect(engine).toContain('packages/engine/src/gpu/webgl2/program-checks.ts');
		expect(engine.length).toBeLessThan(20);
	});
});
