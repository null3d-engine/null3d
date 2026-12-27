// WebGL2 hidden draws, the stored pipeline list and the shipped list file: a start draws the same
// picture with and without the hidden draws, leaves no GL error and no changed state for the next
// frame, and starts with a stale, broken or missing pipeline list. Runs on every GPU path, since
// the keyed list also applies to WebGPU and its compatibility mode.
import { expect, test } from '@playwright/test';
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
	list: { commands: unknown[]; softSun?: true };
}

const KEY_PREFIX = 'null3d.pipelines:';
const WARM_DRAWS = /warm-draws\.(ts|js)/;

async function visit(page: import('@playwright/test').Page, query: string): Promise<Result> {
	await page.goto('about:blank');
	await page.goto(`early-builds.html?${query}`);
	const result = await pageResult<Result>(page, 120_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	return result;
}

async function stored(
	page: import('@playwright/test').Page,
): Promise<{ key: string; value: Stored } | null> {
	const key = await page.evaluate(
		(prefix) => Object.keys(localStorage).find((name) => name.startsWith(prefix)) ?? null,
		KEY_PREFIX,
	);
	if (key === null) return null;
	const text = await page.evaluate((name) => localStorage.getItem(name), key);
	return { key, value: JSON.parse(text as string) as Stored };
}

for (const { gpu, tier } of [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
]) {
	test(`hidden draws leave the picture and the next frame unchanged on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const query = `gpu=${gpu}&preset=low&builds=fresh`;
		let warmRequests = 0;
		page.on('request', (request) => {
			if (WARM_DRAWS.test(request.url())) warmRequests++;
		});
		const withHidden = await visit(page, query);
		test.skip(withHidden.tier !== tier, `this browser has no ${tier}`);
		expect(warmRequests > 0, `the hidden draws module loads: ${warmRequests} requests`).toBe(
			tier === 'webgl2',
		);
		expect(withHidden.laterDigest).toBe(withHidden.digest);
		await page.context().route(WARM_DRAWS, (route) => route.abort());
		const withoutHidden = await visit(page, query);
		expect(withoutHidden.digest).toBe(withHidden.digest);
		expect(withoutHidden.laterDigest).toBe(withHidden.laterDigest);
		await page.context().unrouteAll();
	});

	test(`a stale, broken or missing list still starts the scene on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const query = `gpu=${gpu}&preset=low`;
		const first = await visit(page, query);
		test.skip(first.tier !== tier, `this browser has no ${tier}`);
		const saved = await stored(page);
		expect(saved?.value.list.commands.length ?? 0).toBeGreaterThan(0);
		// A list with an unknown custom material: the entry is skipped and the scene starts.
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
		// A broken list, and a list of the old flat numbers, count as none and the scene starts.
		for (const text of [
			'{',
			JSON.stringify({ conditions: saved?.value.conditions, list: { commands: [{ op: 7 }] } }),
			JSON.stringify({ conditions: saved?.value.conditions, list: [7, 1, 2] }),
		]) {
			await page.evaluate(
				([key, value]) => localStorage.setItem(key as string, value as string),
				[saved?.key, text],
			);
			const broken = await visit(page, query);
			expect(broken.digest).toBe(first.digest);
		}
		// No list at all.
		await page.evaluate((key) => localStorage.removeItem(key as string), saved?.key);
		const missing = await visit(page, query);
		expect(missing.digest).toBe(first.digest);
	});
}

test('hidden draws leave no WebGL2 error on the page thread', async ({ page }) => {
	test.setTimeout(120_000);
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
	test.skip(result.tier !== 'webgl2', 'this browser has no WebGL2');
	expect(result.glError).toBe(0);
	expect(warmRequests).toBeGreaterThan(0);
	expect(patched).toBe(true);
	const drawn = await page.evaluate(
		() => (globalThis as { __warmDrawn?: number }).__warmDrawn ?? 0,
	);
	expect(drawn).toBeGreaterThan(0);
});
