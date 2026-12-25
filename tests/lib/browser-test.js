// @ts-check
// The test function of every browser test. `tests/tsconfig.playwright.json` gives this module to
// each test file that imports `@playwright/test`, so a test needs nothing of its own. A test fails
// when a page of it drew without a shader that the engine asked for (`tests/lib/lost-draws.ts`).
//
// The file is JavaScript because the test runner applies those settings to TypeScript files alone:
// the import below then reaches the real package, not this module again.
import { test as base } from '@playwright/test';
import { LostDrawLog, lostDrawError } from './lost-draws.ts';

export * from '@playwright/test';

/** The messages of the pages of this worker's tests, which run one at a time. */
export const lostDraws = new LostDrawLog();

/**
 * @typedef {object} LostDrawOptions
 * @property {string[]} expectedLostDraws Parts of the messages that a test causes on purpose, for a
 *   test that takes a shader away.
 * @property {void} failOnLostDraws
 */

/** @type {import('@playwright/test').Fixtures<LostDrawOptions, {}, import('@playwright/test').PlaywrightTestArgs, import('@playwright/test').PlaywrightWorkerArgs>} */
const fixtures = {
	expectedLostDraws: [[], { option: true }],
	browser: [
		async ({ browser }, use) => {
			lostDraws.watch(browser);
			await use(browser);
		},
		{ scope: 'worker' },
	],
	failOnLostDraws: [
		async ({ expectedLostDraws }, use, testInfo) => {
			await use();
			const lost = lostDraws.take();
			// A skipped test opened no page, so the messages that it names could not come.
			const error =
				testInfo.status === 'skipped' ? undefined : lostDrawError(lost, expectedLostDraws);
			if (error) throw error;
		},
		{ auto: true },
	],
};

export const test = base.extend(fixtures);
export default test;
