import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');

/** The browser test code that the repository tracks: specs, their helpers and the benchmarks. */
function browserTestFiles(): string[] {
	return execFileSync('git', ['ls-files', 'tests', 'bench', '*.spec.ts'], { cwd: ROOT })
		.toString()
		.split('\n')
		.filter((path) => path.endsWith('.ts') && path !== 'tests/lib/routes.test.ts');
}

describe('request routes in browser tests', () => {
	it('end through endRoutes, never by unrouting, which can wait for good on a worker that is ending', () => {
		const unrouting = browserTestFiles().filter((path) =>
			/\.unroute(All)?\(/.test(readFileSync(join(ROOT, path), 'utf8')),
		);
		expect(unrouting).toEqual([]);
	});
});
