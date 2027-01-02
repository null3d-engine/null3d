// The pages of a comparison: CI's shards take the builds that an earlier job made, and never build
// them, because a build takes longer than a shard may run.
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOAD_PAGES_SWITCH } from '../../tests/lib/load-server.ts';
import { ensureComparePages } from './serve';

const before = process.env[LOAD_PAGES_SWITCH];
const made: string[] = [];

afterEach(() => {
	if (before === undefined) delete process.env[LOAD_PAGES_SWITCH];
	else process.env[LOAD_PAGES_SWITCH] = before;
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** The copies that `ensureComparePages` builds when `outDir` holds a build, or none. */
function builtWith(pages: boolean): string[] {
	const outDir = mkdtempSync(join(tmpdir(), 'null3d-compare-pages-'));
	made.push(outDir);
	if (pages) {
		mkdirSync(join(outDir, 'bench/pages'), { recursive: true });
		writeFileSync(join(outDir, 'bench/pages/index.html'), '');
	}
	const built: string[] = [];
	const log = spyOn(console, 'log').mockImplementation(() => {});
	try {
		ensureComparePages('/a/copy', outDir, (root) => {
			built.push(root);
			return true;
		});
	} finally {
		log.mockRestore();
	}
	return built;
}

describe('ensureComparePages', () => {
	it('takes the build of an earlier step as it is, and builds none', () => {
		process.env[LOAD_PAGES_SWITCH] = 'prebuilt';
		expect(builtWith(true)).toEqual([]);
	});

	it('fails at once when the earlier step left no build', () => {
		process.env[LOAD_PAGES_SWITCH] = 'prebuilt';
		expect(() => builtWith(false)).toThrow('holds no build of the benchmark pages');
	});

	it('builds the pages without the switch', () => {
		delete process.env[LOAD_PAGES_SWITCH];
		expect(builtWith(false)).toEqual(['/a/copy']);
	});
});
