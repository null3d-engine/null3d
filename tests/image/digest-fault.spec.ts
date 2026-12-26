// Shows that the image tests' byte check fails when a thread mode hands the GPU other bytes. The held
// frame test draws in its first thread mode, then in its second, which must match the first's
// digests, and then in its second again with ?digest=fault, which changes one byte of the first
// buffer upload of the first drawn frame before the GPU receives it. The check must pass the clean
// pair and fail the planted one.
import { expect, test } from '@playwright/test';
import { DIGEST_SWITCH, digestProblems, environmentNamed, runIn } from '../lib/images.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { IMAGE_RUNS } from './manifest.ts';

/** The image test whose two thread modes the check compares. */
const TEST_NAME = 'held';

test('the byte check fails when one thread mode changes one upload', async ({ page }, testInfo) => {
	const environment = environmentNamed(testInfo.project.name);
	const later = IMAGE_RUNS.find(
		(run) => run.test === TEST_NAME && run.tier === 'webgpu' && run.sameAs !== undefined,
	);
	const first = IMAGE_RUNS.find((run) => run.id === later?.sameAs);
	if (!first || !later)
		throw new Error(`the image test ${TEST_NAME} has no second thread mode on WebGPU`);
	test.setTimeout((first.timeoutSeconds + 2 * later.timeoutSeconds) * 1000 + 30_000);
	const load = async (path: string, timeoutSeconds: number) => {
		const result = await loadResult(page, path, timeoutSeconds * 1000);
		expect(result.ok, result.ok ? '' : failureText(result)).toBe(true);
		return result;
	};
	const firstPath = runIn(first, environment).path;
	const laterPath = runIn(later, environment).path;
	expect(laterPath).toContain(DIGEST_SWITCH);
	const drawn = await load(firstPath, first.timeoutSeconds);
	const clean = await load(laterPath, later.timeoutSeconds);
	const planted = await load(
		laterPath.replace(DIGEST_SWITCH, 'digest=fault'),
		later.timeoutSeconds,
	);
	expect(Array.isArray(drawn.digests) && drawn.digests.length).toBeGreaterThan(1);
	expect(digestProblems(drawn, clean)).toEqual([]);
	expect(digestProblems(drawn, planted)).toEqual([
		expect.stringContaining(
			'the engine handed the GPU other commands or bytes than in the first thread mode',
		),
	]);
});
