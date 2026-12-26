// The check that every browser test carries: a page that says that the engine drew without a shader
// fails its test, in whatever context the page opened. These tests log the message themselves, so
// each run proves that the check hears it, also when every shader is there.
import { expect, type Page, test } from '@playwright/test';
import {
	missingVariantWarning,
	refusedCallsError,
} from '../../packages/engine/src/gpu/variants.ts';
import { test as declared } from '../lib/browser-test.js';
import { prefixEngineScripts, restoreEngineScripts } from '../lib/engine-scripts.ts';
import { pageResult } from '../lib/page-result.ts';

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

	declared('fails when the message does not come', async ({ page }) => {
		declared.fail();
		await page.evaluate(() => console.warn('null3D: a warning of another kind'));
	});

	declared('may be skipped', () => {
		declared.skip();
	});
});

declared.describe('a test that names no shader', () => {
	declared.use({ expectedLostDraws: [''] });
	declared('fails', async ({ page }) => {
		declared.fail();
		await say(page);
	});
});

declared.describe('a page whose console a runner cannot hear', () => {
	declared.use({ expectedLostDraws: ['0x00000124'] });
	declared('gives the message with its result', async ({ page }) => {
		const text = missingVariantWarning('a material', 0x124, false);
		await page.addInitScript((said) => setInterval(() => console.warn(said), 50), text);
		await page.goto('scene.html?hold=0');
		const { lostDraws } = await pageResult<{ lostDraws: string[] }>(page, 60_000);
		expect(lostDraws).toContain(text);
	});
});

/**
 * Makes a call that WebGL2 refuses each time a thread puts a program in use, as every draw needs.
 * A thread that runs this more than once changes its contexts once.
 */
const REFUSE = `if (typeof WebGL2RenderingContext !== 'undefined' && !globalThis.refusesCalls) {
	globalThis.refusesCalls = true;
	const context = WebGL2RenderingContext.prototype;
	const use = context.useProgram;
	context.useProgram = function (program) {
		this.enable(0);
		use.call(this, program);
	};
}`;

declared.describe('a page whose WebGL2 context refuses a call', () => {
	// The browser names the call and the engine the error, once it reads the picture back.
	declared.use({ expectedLostDraws: ['INVALID_ENUM'] });
	declared('says so with its picture', async ({ page }) => {
		const heard: string[] = [];
		page.on('console', (message) => heard.push(message.text()));
		await page.addInitScript(REFUSE);
		await page.goto('scene.html?gpu=webgl2&threads=off&hold=0');
		await pageResult(page, 60_000);
		expect(heard).toContain(refusedCallsError('INVALID_ENUM'));
	});

	for (const [where, switches] of [
		['the page', '&threads=off'],
		['a worker', ''],
	] as const)
		declared(`says so with an image file that ${where} draws`, async ({ page }) => {
			const heard: string[] = [];
			page.on('console', (message) => heard.push(message.text()));
			await prefixEngineScripts(page, REFUSE);
			await page.goto(`capture.html?gpu=webgl2&image${switches}`);
			await pageResult(page, 60_000);
			restoreEngineScripts(page);
			expect(heard).toContain(refusedCallsError('INVALID_ENUM'));
		});
});
