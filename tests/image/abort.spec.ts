// A start that the page cancels rejects with the signal's reason, before or after the core loads,
// and stops the workers it started, with no false report of a job worker that did not start. A
// later start still runs.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { routeUntilEnded } from '../lib/routes.ts';

test('a cancelled start rejects, and the next start runs', async ({ page }) => {
	// A cancelled start reports no failure of its job workers: it ends them itself.
	const startFailures: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'error' && message.text().includes('E1405'))
			startFailures.push(message.text());
	});
	await page.goto('abort.html');
	const result = await pageResult<{
		early: string;
		late: string;
		framesAfter: number;
		error?: string;
	}>(page, 45_000);
	expect(result.error).toBeUndefined();
	expect(result.early).toBe('cancelled early');
	expect(result.late).toBe('cancelled after the core');
	expect(result.framesAfter).toBeGreaterThan(0);
	expect(startFailures).toEqual([]);
	// The cancelled starts stopped every worker they started, and the last engine stopped its own,
	// but for the workers that kept the canvases, which stop as the canvases leave the page.
	await expect.poll(() => page.workers().length).toBe(0);
});

test("a start cancelled while the render worker's copy still loads ends at once", async ({
	page,
}) => {
	let asked = 0;
	let free = () => {};
	const freed = new Promise<void>((resolve) => {
		free = resolve;
	});
	await routeUntilEnded(page.context(), /\/render-worker[^/]*\.(js|ts)(\?|$)/, async (route) => {
		if (asked++ === 0) return route.abort('timedout');
		await freed;
		await route.fallback();
	});
	const said: string[] = [];
	page.on('console', (message) => said.push(message.text()));
	await page.goto('abort.html?start=held');
	const result = await pageResult<{ held: string; cancelMs: number; error?: string }>(page, 45_000);
	free();
	expect(result.error).toBeUndefined();
	expect(result.held).toBe('cancelled while held');
	// The test page starts a copy of its own when a worker does not load, so the count has no upper limit.
	expect(asked).toBeGreaterThan(1);
	// A stop that waited for the worker's answer would take its whole limit of 30 seconds.
	expect(result.cancelMs).toBeLessThan(8000);
	expect(said.filter((text) => text.includes('GPU that hangs'))).toEqual([]);
});
