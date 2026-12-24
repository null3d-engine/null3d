// A page that catches E1404 destroys the engine and starts a new one on the same canvas, at most
// once. A stale dependency cache can pair a draw list with a binding table from another engine
// build, which fails the thread that draws with E1404, and the cause can pass. E1438 and E1424 are
// deterministic, so a page must not retry them: it reports the error and the cache fix instead.
import { expect, type Page, test } from '@playwright/test';
import { VERSION } from '../../packages/engine/src/shared/version.ts';
import { rewriteWorkerReady } from '../lib/engine-scripts.ts';
import { failMaterialBuilds } from '../lib/material-builds.ts';
import { otherVersion } from '../lib/other-version.ts';
import { pageResult } from '../lib/page-result.ts';

/** The other build's version, which no release of this engine shares. */
const OTHER = otherVersion(VERSION);

// A software GPU draws the frames that start the engine and the frames that the retry measures
// slowly, so the spec takes longer than the config's default timeout.
test.describe.configure({ timeout: 150_000 });

interface RetryResult {
	/** How many engines the page started: the first, and at most one retry. */
	attempts: number;
	/** True when the page started a second engine after a failure. */
	retried: boolean;
	/** The codes of the failures the page heard, in order. */
	codes: string[];
	/** Each failure's message, before its docs link. */
	messages: string[];
	/** The code of a failed retry's start, which a working canvas must not give. */
	retryError?: string;
	/** The frames that the retried engine drew. */
	frames: number;
	/** True when the page stopped on the rule, not on the test's guard against an unbounded rule. */
	stopped?: boolean;
	/** The thread that drew the engine, which must be the render worker for the injected fault. */
	renderThread?: string;
}

/**
 * Rewrites the render worker's script so that it faults after it answers a capture. The page starts
 * the engine before it captures, so the failure comes after the start, as the draw-list replay
 * failure does. With `every`, each capture faults, so the retry fails too; without it, the worker
 * faults once and the retry draws normally.
 */
async function faultAfterCapture(page: Page, every: boolean): Promise<void> {
	await page.context().route(/\/render-worker\.ts/, async (route) => {
		const response = await route.fetch();
		const body = await response.text();
		const fault = `{
			const original = self.postMessage.bind(self);
			let faulted = false;
			self.postMessage = (message, transfer) => {
				const sent = original(message, transfer);
				if (${every ? 'true' : '!faulted'} && message && (message.type === 'captured' || message.type === 'captured-image')) {
					faulted = true;
					original({
						type: 'fault',
						role: 'render',
						message: 'draw list names bound texture 17, which does not exist, in command 3 at word 5',
					});
				}
				return sent;
			};
		}\n`;
		await route.fulfill({ response, body: fault + body });
	});
}

test('a caught E1404 leaves the canvas ready for one retry', async ({ page }) => {
	await faultAfterCapture(page, false);
	await page.goto('failures.html?case=retry-after-e1404');
	const result = await pageResult<RetryResult & { error?: string }>(page, 90_000);
	expect(result.error).toBeUndefined();
	// The first engine reported the draw-list failure as E1404.
	expect(result.codes).toEqual(['E1404']);
	expect(result.messages[0]).toContain('draw list names bound texture 17');
	// The page started the first engine and exactly one retry on the same canvas, and the retry drew.
	expect(result.attempts).toBe(2);
	expect(result.retried).toBe(true);
	expect(result.retryError).toBeUndefined();
	expect(result.frames).toBeGreaterThan(0);
	expect(result.stopped).toBe(true);
	// The injected fault lives in the render worker, so a fallback that draws on the page fails here.
	expect(result.renderThread).toBe('render-worker');
});

test('a retry that fails too does not start a third engine', async ({ page }) => {
	// Every capture faults, so the retry's own draw fails with E1404. The page has spent its one
	// retry and must show that second failure rather than start again.
	await faultAfterCapture(page, true);
	await page.goto('failures.html?case=retry-after-e1404&faults=every');
	const result = await pageResult<RetryResult & { error?: string }>(page, 90_000);
	expect(result.error).toBeUndefined();
	expect(result.codes).toEqual(['E1404', 'E1404']);
	expect(result.messages[1]).toContain('draw list names bound texture 17');
	expect(result.attempts).toBe(2);
	expect(result.retried).toBe(true);
	expect(result.retryError).toBeUndefined();
	// The rule stopped the page, not the test's guard against an unbounded rule.
	expect(result.stopped).toBe(true);
	// The second engine failed before it drew, and the page kept no third engine.
	expect(result.frames).toBe(0);
	expect(result.renderThread).toBe('render-worker');
});

test('E1438 is not retried, and names the caches to purge', async ({ page }) => {
	// The sketch worker's script reports another engine build, so the start rejects with E1438.
	await rewriteWorkerReady(page, /\/sketch-worker\.ts/, 'scriptVersion', OTHER);
	await page.goto('failures.html?case=retry-e1438');
	const result = await pageResult<RetryResult & { error?: string }>(page, 60_000);
	expect(result.error).toBeUndefined();
	// The page heard the code, and its one-retry rule leaves E1438 alone.
	expect(result.codes).toEqual(['E1438']);
	expect(result.attempts).toBe(1);
	expect(result.retried).toBe(false);
	// Both versions and the fix that removes the cause reach the page.
	expect(result.messages[0]).toContain(`null3D ${OTHER}`);
	expect(result.messages[0]).toContain(`null3D ${VERSION}`);
	expect(result.messages[0]).toContain('node_modules/.vite');
	expect(result.messages[0]).toContain('node_modules/.cache/null3d-shaders');
});

test('E1424 is not retried, and says to fix the deploy and reload', async ({ page }) => {
	// A custom material's build files answer with an error, as the failures spec makes them.
	await failMaterialBuilds(page);
	await page.goto('failures.html?case=retry-e1424');
	const result = await pageResult<RetryResult & { error?: string }>(page, 90_000);
	expect(result.error).toBeUndefined();
	expect(result.codes).toEqual(['E1424']);
	// The page heard the code, and its one-retry rule leaves E1424 alone.
	expect(result.attempts).toBe(1);
	expect(result.retried).toBe(false);
	expect(result.messages[0]).toContain('the builds of a custom shader did not load');
	expect(result.messages[0]).toContain('rather than starting another engine');
});
