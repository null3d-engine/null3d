import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Glob } from 'bun';
import {
	allowedFileCalls,
	type BrowserCalls,
	HOST_DIR,
	isDirectOutsideHost,
	WEB_ONLY_FILES,
	webOnlyProblems,
} from './browser-call-scope.ts';

function callsOf(entries: Record<string, Record<string, number>>): BrowserCalls {
	return new Map(
		Object.entries(entries).map(([call, files]) => [call, new Map(Object.entries(files))]),
	);
}

describe('browser-call scope', () => {
	test('allows host modules and the named web-only files', () => {
		expect(isDirectOutsideHost(`${HOST_DIR}services/ui.ts`)).toBe(false);
		expect(isDirectOutsideHost('packages/sound/src/page.ts')).toBe(false);
		expect(isDirectOutsideHost('packages/cli/templates/game/src/page.ts')).toBe(false);
		expect(WEB_ONLY_FILES.get('packages/cli/templates/game/src/page.ts')).toContain('score');
	});

	test('enforces shared template and example sources', () => {
		expect(isDirectOutsideHost('packages/cli/templates/game/src/sketch.ts')).toBe(true);
		expect(isDirectOutsideHost('packages/cli/templates/empty/src/messages.ts')).toBe(true);
		expect(isDirectOutsideHost('examples/some-demo/sketch.ts')).toBe(true);
		expect(isDirectOutsideHost('packages/engine/src/page/input.ts')).toBe(true);
	});

	test('fails a stale web-only entry and accepts all used entries', () => {
		const used = callsOf({
			document: Object.fromEntries([...WEB_ONLY_FILES.keys()].map((file) => [file, 1])),
		});
		expect(webOnlyProblems(used)).toEqual([]);
		const missing = callsOf({ document: { 'packages/sound/src/page.ts': 1 } });
		const problems = webOnlyProblems(missing);
		expect(problems.length).toBe(WEB_ONLY_FILES.size - 1);
		expect(problems[0]).toContain('remove the entry');
	});

	test('never allowlists a shared sketch file or a module one imports', () => {
		expect([...WEB_ONLY_FILES.keys()].filter((file) => file.endsWith('/sketch.ts'))).toEqual([]);
		const root = join(import.meta.dirname, '../..');
		const visited = new Set<string>();
		const visit = (path: string): void => {
			if (visited.has(path)) return;
			visited.add(path);
			const text = readFileSync(join(root, path), 'utf8');
			const imports =
				/(?:import|export)[\s\S]*?from\s*['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)|import\s+['"](\.[^'"]+)['"]/g;
			for (const match of text.matchAll(imports)) {
				const spec = match[1] ?? match[2] ?? match[3];
				if (spec === undefined) continue;
				const base = join(dirname(path), spec);
				for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
					if (!existsSync(join(root, candidate)) || !statSync(join(root, candidate)).isFile())
						continue;
					visit(relative(root, candidate).split(sep).join('/'));
					break;
				}
			}
		};
		for (const sketch of new Glob('examples/**/sketch.ts').scanSync({ cwd: root }))
			visit(sketch.split(sep).join('/'));
		const allowlisted = [...WEB_ONLY_FILES.keys()].filter(
			(file) => file.startsWith('examples/') && visited.has(file),
		);
		expect(allowlisted).toEqual([]);
	});

	test('reports allowed files apart from the baseline', () => {
		const used = callsOf({
			document: {
				'examples/index.ts': 3,
				'examples/lib/run.ts': 1,
				'packages/engine/src/page/engine.ts': 2,
			},
			URL: { 'examples/index.ts': 1 },
		});
		const allowed = allowedFileCalls(used);
		expect(allowed.map((entry) => entry.file)).toEqual([...WEB_ONLY_FILES.keys()]);
		const index = allowed.find((entry) => entry.file === 'examples/index.ts');
		expect(index).toMatchObject({
			uses: 4,
			calls: { URL: 1, document: 3 },
			reason: WEB_ONLY_FILES.get('examples/index.ts'),
		});
		expect(allowed.find((entry) => entry.file === 'examples/lib/run.ts')?.uses).toBe(1);
		expect(allowed.some((entry) => entry.file.endsWith('/page/engine.ts'))).toBe(false);
		const stale = allowed.filter((entry) => entry.uses === 0);
		expect(stale.length).toBeGreaterThan(0);
		expect(stale.every((entry) => Object.keys(entry.calls).length === 0)).toBe(true);
	});

	test('keeps allowlist entries exact paths with reasons', () => {
		for (const [file, reason] of WEB_ONLY_FILES) {
			expect(file).not.toContain('*');
			expect(file.endsWith('/')).toBe(false);
			expect(file.includes('..')).toBe(false);
			expect(reason.trim().length).toBeGreaterThan(0);
		}
	});
});
