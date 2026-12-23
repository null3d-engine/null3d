// Loads the first-visit page once in the pinned Chrome for Testing, with the engine on one thread so
// the probe sees its GPU calls, and prints the visit's figures, its program count and its shader
// text. A desktop compiles far faster than a phone, so it counts the work and does not time it.
//   bun bench/research/first-visit/scripts/desktop.ts <address> [result file]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChromium } from '../../../../packages/cli/src/browser.js';
import { repoBrowserOptions } from '../../../../tests/lib/chrome-for-testing.ts';
import { summary, type Visit } from './summary.ts';

const [address = '', out] = process.argv.slice(2);
const browser = await launchChromium(repoBrowserOptions('chrome-real-gpu'));
try {
	const page = await browser.newPage({
		ignoreHTTPSErrors: true,
		viewport: { width: 390, height: 844 },
	});
	page.on('console', (m) => m.type() === 'error' && console.error(m.text().slice(0, 500)));
	page.on('pageerror', (e) => console.error(String(e).slice(0, 500)));
	await page.addInitScript(
		readFileSync(join(import.meta.dirname, '../pages/public/probe.js'), 'utf8'),
	);
	await page.goto(address);
	await page.waitForFunction('window.__firstVisit?.result', undefined, { timeout: 60_000 });
	const text = (await page.evaluate(
		"JSON.stringify({ ...window.__firstVisit, files: performance.getEntriesByType('resource').map((r) => ({ name: r.name.split('/').pop().split('?')[0], from: r.startTime, to: r.responseEnd, bytes: r.encodedBodySize })) })",
	)) as string;
	const visit = JSON.parse(text) as Visit;
	console.log(summary(visit));
	console.log(JSON.stringify(visit.result).slice(0, 1500));
	if (out) {
		writeFileSync(out, text);
		await page.screenshot({ path: `${out}.png` });
	}
} finally {
	await browser.close();
}
