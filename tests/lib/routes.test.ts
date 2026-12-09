import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');

/** The extensions that a repository script can carry, in the order that git lists them. */
const SCRIPT_EXTENSIONS = ['*.ts', '*.tsx', '*.cts', '*.mts', '*.cjs', '*.js', '*.jsx', '*.mjs'];

/**
 * A call or a reference to a route's unrouting, whichever way a script spells it: a call
 * (`.unroute(` or `.unrouteAll(`), a bound method (`.unrouteAll.bind(`), or a bracketed name
 * (`['unrouteAll']`).
 */
const UNROUTING = /\.\s*unroute(?:All)?\b|\[\s*['"]unroute(?:All)?['"]\s*\]/;

/** Every script that the repository tracks, which holds each browser test and its helpers. */
function scriptFiles(): string[] {
	return execFileSync('git', ['ls-files', ...SCRIPT_EXTENSIONS], { cwd: ROOT })
		.toString()
		.split('\n')
		.filter((path) => path !== '' && path !== 'tests/lib/routes.test.ts');
}

describe('request routes in browser tests', () => {
	it('end through endRoutes, never by unrouting, which can wait for good on a worker that is ending', () => {
		const unrouting = scriptFiles().filter((path) =>
			UNROUTING.test(readFileSync(join(ROOT, path), 'utf8')),
		);
		expect(unrouting).toEqual([]);
	});

	it('finds the forms that spell unrouting another way', () => {
		for (const source of [
			'page.unrouteAll({ behavior: "ignoreErrors" });',
			'page.unroute(url);',
			"page['unrouteAll']();",
			'page.unrouteAll.bind(page);',
			'context["unroute"](url);',
		])
			expect(UNROUTING.test(source)).toBe(true);
		expect(UNROUTING.test('endRoutes(page);')).toBe(false);
	});
});
