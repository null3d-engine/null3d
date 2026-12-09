import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');

/** Every script that the repository tracks, which holds each browser test and its helpers. */
function scriptFiles(): string[] {
	return execFileSync('git', ['ls-files', '*.ts', '*.js', '*.mjs'], { cwd: ROOT })
		.toString()
		.split('\n')
		.filter((path) => path !== '' && path !== 'tests/lib/routes.test.ts');
}

describe('request routes in browser tests', () => {
	it('end through endRoutes, never by unrouting, which can wait for good on a worker that is ending', () => {
		const unrouting = scriptFiles().filter((path) =>
			/\.unroute(All)?\(/.test(readFileSync(join(ROOT, path), 'utf8')),
		);
		expect(unrouting).toEqual([]);
	});
});
