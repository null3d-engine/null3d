// Two engine builds in one page fail at the start with E1438, before a draw list from one build
// replays beside a binding table from another. The worker's ready reply carries the version of the
// build that runs it, so a routed worker that reports another version shows the guard.
import { expect, type Page, test } from '@playwright/test';
import { VERSION } from '../../packages/engine/src/shared/version.ts';
import { otherVersion } from '../lib/other-version.ts';
import { pageResult } from '../lib/page-result.ts';

/** The other build's version, which no release of this engine shares. */
const OTHER = otherVersion(VERSION);

/**
 * Rewrites the sketch worker's script so that its ready reply reports another engine version. The
 * page learns which build runs a worker only from that reply, as a page whose dependency cache kept
 * an older build does. The override wraps the thread's `postMessage`, which every reply passes
 * through, so the worker's own code stays as it is.
 */
async function reportAnotherVersion(page: Page): Promise<void> {
	await page.context().route(/\/sketch-worker\.ts/, async (route) => {
		const response = await route.fetch();
		const body = await response.text();
		const override = `{
			const original = self.postMessage.bind(self);
			self.postMessage = (message, transfer) => {
				if (message && message.type === 'ready')
					message = { ...message, version: ${JSON.stringify(OTHER)} };
				return original(message, transfer);
			};
		}\n`;
		await route.fulfill({ response, body: override + body });
	});
}

test('a worker of another engine version fails the start with E1438', async ({ page }) => {
	await reportAnotherVersion(page);
	await page.goto('failures.html?case=wrong-version');
	const result = await pageResult<{ code: string; message?: string }>(page, 60_000);
	expect(result.code).toBe('E1438');
	expect(result.message).toContain(`null3D ${OTHER}`);
	expect(result.message).toContain(`null3D ${VERSION}`);
	expect(result.message).toContain('node_modules/.vite');
	expect(result.message).toContain('node_modules/.cache/null3d-shaders');
});
