import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WHOLE_GROUPS } from './whole-groups.ts';

const FOLDER = join(import.meta.dirname, '../image');
/** Keeps tests in order on one worker: a mode of a file or a group, or a group's own form. */
const IN_ORDER = /\bmode:\s*(['"])(?:default|serial)\1|\bdescribe\.serial\b/;
/** Work that a file does once for the tests of one worker, which each shard of a split file repeats. */
const SHARED_WORK = /\btest\.(?:beforeAll|afterAll)\(/;

const specs = readdirSync(FOLDER).filter((file) => file.endsWith('.spec.ts'));
const textOf = (file: string) => readFileSync(join(FOLDER, file), 'utf8');

describe('the test files that stay whole', () => {
	it('gives a reason for each file that keeps tests in order', () => {
		expect(
			specs.filter((file) => IN_ORDER.test(textOf(file)) && !WHOLE_GROUPS[file]),
			'a file here holds its shard for as long as its tests take: drop its mode, so that each test is a group of its own, or give the reason in tests/lib/whole-groups.ts',
		).toEqual([]);
	});

	it('splits every other file by test in CI alone, and keeps the production and bench files whole', () => {
		const config = (path: string) => readFileSync(join(import.meta.dirname, '../..', path), 'utf8');
		// A cost test off CI times the real GPU, so no test of its file may run beside it.
		expect(config('tests/playwright.config.ts')).toMatch(/^\tfullyParallel: ci,$/m);
		expect(config('tests/playwright.config.ts')).toMatch(
			/^const PRODUCTION_BUILD = \{(?:\n\t.*)*\n\tfullyParallel: false,/m,
		);
		expect(config('bench/playwright.config.ts')).toMatch(/^\tfullyParallel: false,$/m);
	});

	it('lists no file that is gone or that splits', () => {
		for (const [file, reason] of Object.entries(WHOLE_GROUPS)) {
			expect(specs, file).toContain(file);
			expect(textOf(file), file).toMatch(IN_ORDER);
			expect(reason.length, file).toBeGreaterThan(20);
		}
	});

	it('stops a test by its own limit before the 20 minutes of its job', () => {
		// The job's limit names no test, and the tests after it in the shard never run.
		const minutes = (text: string) =>
			[...text.matchAll(/\b(?:setTimeout\(|timeout: )(\d[\d_]*)\b(?! \*)/g)].map(
				([, limit]) => Number(limit!.replaceAll('_', '')) / 60_000,
			);
		expect(minutes('test.setTimeout(1_200_000); configure({ timeout: 900_000 })')).toEqual([
			20, 15,
		]);
		// CI skips the cost tests, which a variable turns on.
		const inCi = specs.filter((file) => !/\bNULL3D_\w+_COST\b/.test(textOf(file)));
		expect(inCi.filter((file) => minutes(textOf(file)).some((limit) => limit > 16))).toEqual([]);
	});

	it('keeps each file whole whose tests share work of a hook', () => {
		// Each shard that takes a part of such a file repeats the hook, and its tests may read what a
		// test before them left.
		expect(specs.filter((file) => SHARED_WORK.test(textOf(file)) && !WHOLE_GROUPS[file])).toEqual(
			[],
		);
	});
});
