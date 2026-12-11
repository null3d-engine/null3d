// Loads the builder's far-square coverage page with alpha to coverage on and off, and prints the
// two mass measures, so a server's fade can be told from the page alone.
//   bun probe-cover.ts <server> <gpu>
const REPO = '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card';
const { launchBrowser } = await import(`${REPO}/packages/cli/src/browser.js`);
const [server, gpu] = process.argv.slice(2);
const browser = await launchBrowser('chrome-real-gpu');
const page = await browser.newPage();
const out: Record<string, unknown> = {};
for (const a2c of ['on', 'off']) {
	await page.goto(`${server}/tests/pages/cutout-cover.html?gpu=${gpu}&a2c=${a2c}`);
	await page.waitForFunction(() => (globalThis as { __null3dResult?: unknown }).__null3dResult !== undefined, undefined, { timeout: 60_000 });
	out[a2c] = await page.evaluate(() => (globalThis as { __null3dResult?: unknown }).__null3dResult);
}
console.log(JSON.stringify(out));
await browser.close();
