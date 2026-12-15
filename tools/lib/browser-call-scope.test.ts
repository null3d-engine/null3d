import { describe, expect, test } from 'bun:test';
import {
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

	test('never allowlists a shared sketch file', () => {
		expect([...WEB_ONLY_FILES.keys()].filter((file) => file.endsWith('/sketch.ts'))).toEqual([]);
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
