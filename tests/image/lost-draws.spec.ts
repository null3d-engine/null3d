// The check that every browser test carries: a page that says that the engine drew without a shader
// fails its test, in whatever context the page opened. These tests log the message themselves, so
// each run proves that the check hears it, also when every shader is there.
import { type Page, test } from '@playwright/test';
import { missingVariantWarning } from '../../packages/engine/src/gpu/variants.ts';
import { test as declared } from '../lib/browser-test.js';

/** Says on a page's console what the engine says for a shader that a build's list lacks. */
const say = (page: Page) =>
	page.evaluate((text) => console.warn(text), missingVariantWarning('a material', 0x124, false));

test('a page that lacks a shader fails its test', async ({ page }) => {
	test.fail();
	await say(page);
});

test('a page in a context of its own fails its test too', async ({ browser }) => {
	test.fail();
	const context = await browser.newContext();
	await say(await context.newPage());
	await context.close();
});

test('a page that says nothing passes after one that failed', async ({ page }) => {
	await page.evaluate(() => console.warn('null3D: a warning of another kind'));
});

declared.describe('a test that takes a shader away', () => {
	declared.use({ expectedLostDraws: ['0x00000124'] });
	declared('passes when it names the message', async ({ page }) => {
		await say(page);
	});
});
