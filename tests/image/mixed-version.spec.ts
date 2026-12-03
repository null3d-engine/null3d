// Two engine builds in one page fail at the start with E1438, before a draw list from one build
// replays beside a binding table from another. Each worker reports the version of its own script,
// and a worker that runs a core reports that too, so a stale script fails even beside a new core.
import { expect, type Page, test } from '@playwright/test';
import { VERSION } from '../../packages/engine/src/shared/version.ts';
import { otherVersion } from '../lib/other-version.ts';
import { pageResult } from '../lib/page-result.ts';

/** The other build's version, which no release of this engine shares. */
const OTHER = otherVersion(VERSION);

/**
 * Rewrites a worker's script so that its ready reply reports another version for `field`. The
 * override wraps the thread's `postMessage`, which every reply passes through, so the worker's own
 * code stays as it is.
 */
async function rewriteReady(
	page: Page,
	worker: RegExp,
	field: 'scriptVersion' | 'version',
): Promise<void> {
	await page.context().route(worker, async (route) => {
		const response = await route.fetch();
		const body = await response.text();
		const override = `{
			const original = self.postMessage.bind(self);
			self.postMessage = (message, transfer) => {
				if (message && message.type === 'ready')
					message = { ...message, ${field}: ${JSON.stringify(OTHER)} };
				return original(message, transfer);
			};
		}\n`;
		await route.fulfill({ response, body: override + body });
	});
}

test('a worker script of another engine version fails the start with E1438', async ({ page }) => {
	await rewriteReady(page, /\/sketch-worker\.ts/, 'scriptVersion');
	await page.goto('failures.html?case=wrong-version');
	const result = await pageResult<{ code: string; message?: string }>(page, 60_000);
	expect(result.code).toBe('E1438');
	expect(result.message).toContain(`null3D ${OTHER}`);
	expect(result.message).toContain(`null3D ${VERSION}`);
	expect(result.message).toContain('node_modules/.vite');
	expect(result.message).toContain('node_modules/.cache/null3d-shaders');
});

test('a worker core of another engine version fails the start with E1438', async ({ page }) => {
	await rewriteReady(page, /\/sketch-worker\.ts/, 'version');
	await page.goto('failures.html?case=wrong-version');
	const result = await pageResult<{ code: string; message?: string }>(page, 60_000);
	expect(result.code).toBe('E1438');
	expect(result.message).toContain(`the sketch worker's core runs null3D ${OTHER}`);
	expect(result.message).toContain(`null3D ${VERSION}`);
});

interface FailureResult {
	codes: string[];
	messages: string[];
	stops?: number;
}

test('a job worker of another build ends drawing after the start', async ({ page }) => {
	await rewriteReady(page, /\/job-worker[^/]*\.(js|ts)(\?|$)/, 'scriptVersion');
	await page.goto('failures.html?case=wrong-job-version');
	const result = await pageResult<FailureResult>(page, 90_000);
	// Each job worker that started reports its own build, and the first E1438 ends the drawing once.
	expect(result.codes.length).toBeGreaterThan(0);
	expect(result.codes.every((code) => code === 'E1438')).toBe(true);
	expect(result.stops).toBe(1);
	expect(result.messages[0]).toContain(`null3D ${OTHER}`);
	expect(result.messages[0]).toContain(`null3D ${VERSION}`);
});
