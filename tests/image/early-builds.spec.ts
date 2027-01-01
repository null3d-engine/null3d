// WebGL2 hidden draws and the stored pipeline list: a start draws the same picture with and without
// the hidden draws, leaves no GL error and no changed state for the next frame, and starts with a
// list that names a material which the scene no longer has. The unit tests of the pipeline store
// cover a broken, an old and a missing list.
import { expect, type Page, test } from '@playwright/test';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	tier: string;
	digest: string;
	laterDigest: string;
	width: number;
	height: number;
	glError: number | null;
	failures: string[];
}

interface Stored {
	conditions: string;
	list: { commands: unknown[]; lateCode?: number };
}

const KEY_PREFIX = 'null3d.pipelines:';
const WARM_DRAWS = /warm-draws\.(ts|js)/;
/** The longest wait for one page's result. */
const PAGE_MS = 60_000;

async function visit(page: Page, query: string): Promise<Result> {
	await page.goto('about:blank');
	await page.goto(`early-builds.html?${query}`);
	const result = await pageResult<Result>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	return result;
}

async function stored(page: Page): Promise<{ key: string; value: Stored } | null> {
	const key = await page.evaluate(
		(prefix) => Object.keys(localStorage).find((name) => name.startsWith(prefix)) ?? null,
		KEY_PREFIX,
	);
	if (key === null) return null;
	const text = await page.evaluate((name) => localStorage.getItem(name), key);
	return { key, value: JSON.parse(text as string) as Stored };
}

// The thread that draws makes the hidden draws, so each thread mode runs them.
for (const { tier, mode } of modeCells().filter(({ gpu }) => gpu === 'webgl2'))
	test(`hidden draws leave the picture and the next frame unchanged on ${tier}, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(2 * PAGE_MS);
		const query = `gpu=webgl2&${mode.query}&preset=low&builds=fresh`;
		let warmRequests = 0;
		page.on('request', (request) => {
			if (WARM_DRAWS.test(request.url())) warmRequests++;
		});
		const withHidden = await visit(page, query);
		expect(withHidden.tier).toBe(tier);
		expect(warmRequests, 'the hidden draws module loads').toBeGreaterThan(0);
		expect(withHidden.laterDigest).toBe(withHidden.digest);
		await page.context().route(WARM_DRAWS, (route) => route.abort());
		const withoutHidden = await visit(page, query);
		expect(withoutHidden.digest).toBe(withHidden.digest);
		expect(withoutHidden.laterDigest).toBe(withHidden.laterDigest);
	});

// Each GPU path reads the list with code of its own, and no thread mode changes how.
for (const { gpu, tier, mode } of modeCells().filter(({ mode }) => mode.name === 'pipelined'))
	test(`a list that names a material the scene lacks still starts it on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(2 * PAGE_MS);
		let warmRequests = 0;
		page.on('request', (request) => {
			if (WARM_DRAWS.test(request.url())) warmRequests++;
		});
		const query = `gpu=${gpu}&${mode.query}&preset=low`;
		const first = await visit(page, query);
		expect(first.tier).toBe(tier);
		if (gpu !== 'webgl2') expect(warmRequests, 'only WebGL2 draws hidden pixels').toBe(0);
		const saved = await stored(page);
		expect(saved?.value.list.commands.length ?? 0).toBeGreaterThan(0);
		const stale = {
			conditions: saved?.value.conditions,
			list: {
				...saved?.value.list,
				commands: [
					...(saved?.value.list.commands ?? []),
					{
						op: 7,
						template: { key: 'stale-material-key', place: 0 },
						operands: [0, 1, 0, 1, 0, 0, 0, 0],
					},
				],
			},
		};
		await page.evaluate(
			([key, text]) => localStorage.setItem(key as string, text as string),
			[saved?.key, JSON.stringify(stale)],
		);
		const afterStale = await visit(page, query);
		expect(afterStale.digest).toBe(first.digest);
		// The start read the stale list and then stored what it drew, without the unknown material.
		expect((await stored(page))?.value).toEqual(saved?.value);
	});

test('hidden draws leave no WebGL2 error on the page thread', async ({ page }) => {
	test.setTimeout(PAGE_MS + 30_000);
	let warmRequests = 0;
	let patched = false;
	// Mark each hidden draw in the served module, so the test sees that one ran on this thread.
	await page.route(WARM_DRAWS, async (route) => {
		const response = await route.fetch();
		const body = await response.text();
		const marker = 'gl.drawArraysInstanced(mode, 0, 3, 1);';
		patched = body.includes(marker);
		await route.fulfill({
			response,
			body: patched
				? body.replace(
						marker,
						`globalThis.__warmDrawn = (globalThis.__warmDrawn ?? 0) + 1; ${marker}`,
					)
				: body,
		});
	});
	page.on('request', (request) => {
		if (WARM_DRAWS.test(request.url())) warmRequests++;
	});
	const result = await visit(page, 'gpu=webgl2&render=main&preset=low&builds=fresh');
	expect(result.tier).toBe('webgl2');
	expect(result.glError).toBe(0);
	expect(warmRequests).toBeGreaterThan(0);
	expect(patched).toBe(true);
	const drawn = await page.evaluate(
		() => (globalThis as { __warmDrawn?: number }).__warmDrawn ?? 0,
	);
	expect(drawn).toBeGreaterThan(0);
});
