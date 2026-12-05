// The residency groups page in the production build: the bundler inlines the page's small map as a
// data URL, and each of the 438 loads must keep its own address. A query on a data URL fails to
// fetch, so the sketch worker does not start and no frame draws; a fragment loads. The first test
// loads the page as a rehearsal of the plan's end-to-end; the second loads it with the query form as
// the control, which proves the first test would catch a return to the query.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes, as far as these tests read it. */
interface GroupsResult {
	ok: boolean;
	error?: string;
	atEnd?: { firstView: number; detail: number; magenta: number; empty: number };
}

test('the residency groups page draws every texture from a production build', async ({ page }) => {
	test.setTimeout(180_000);
	await page.goto('texture-groups.html?gpu=webgpu&mode=first-view');
	const result = await pageResult<GroupsResult>(page, 120_000);
	expect(result.ok).toBe(true);
	expect(result.atEnd).toMatchObject({ firstView: 60, detail: 378, magenta: 0, empty: 0 });
});

test('a query on the inlined map fails the start, which the fragment prevents', async ({
	page,
}) => {
	test.setTimeout(120_000);
	await page.goto('texture-groups.html?gpu=webgpu&mode=first-view&texture-address=query');
	const result = await pageResult<GroupsResult>(page, 60_000);
	expect(result.ok).toBe(false);
	// The browser cannot resolve a query against a data URL: the URL constructor rejects it, so the
	// sketch worker never starts.
	expect(result.error).toMatch(/the sketch worker did not start: Failed to construct 'URL'/);
});
