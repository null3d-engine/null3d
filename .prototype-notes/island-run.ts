// Opens the Island demo headless on the real GPU, starts the camera route at a time, opens the
// stats card, and samples its text every two seconds while the route runs, with screenshots at
// set moments.
//   bun island-run.ts <server> <label> <at seconds> <run seconds> <out dir> [extra query] [shots]
// `shots` is a comma-separated list of seconds after the start at which to save a picture.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = '/Users/ram/orca/workspaces/null3d/encantado';
const { launchBrowser } = await import(`${REPO}/packages/cli/src/browser.js`);
const [server, label, atText, runText, out, extra = '', shotsText = ''] = process.argv.slice(2);
const at = Number(atText);
const run = Number(runText);
const shots = shotsText ? shotsText.split(',').map(Number) : [];
mkdirSync(out as string, { recursive: true });
const browser = await launchBrowser('chrome-real-gpu', ['--window-size=1600,900']);
const page = await browser.newPage();
await page.setViewportSize({ width: 1600, height: 900 });
const errors: string[] = [];
page.on('pageerror', (e: Error) => errors.push(`page error: ${e.message}`));
page.on('console', (m: { type(): string; text(): string }) => {
	if (m.type() === 'error' || /thin |E1\d\d\d/.test(m.text()))
		errors.push(`console: ${m.text().slice(0, 300)}`);
});
const url = `${server}/examples/index.html?demo=island&preset=high&grown&at=${at}${extra}`;
const t0 = Date.now();
await page.goto(url);
// The scene is ready once the stats header shows a rate.
const statsText = () =>
	page.evaluate(() => {
		const host = document.querySelector(
			'[data-null3d-overlay], div[data-null3d-stats]',
		) as HTMLElement | null;
		const hosts = [...document.querySelectorAll('div')].filter((d) => d.shadowRoot);
		const root = (host?.shadowRoot ?? hosts[0]?.shadowRoot) as ShadowRoot | undefined;
		return root ? (root.textContent ?? '') : '';
	});
const openCard = () =>
	page.evaluate(() => {
		const hosts = [...document.querySelectorAll('div')].filter((d) => d.shadowRoot);
		for (const host of hosts) {
			const button = host.shadowRoot?.querySelector('button') as HTMLButtonElement | null;
			if (button && button.getAttribute('aria-expanded') !== 'true') button.click();
		}
	});
// Wait for the loading screen to end: the first frame of a page with ?grown has every model.
await page.waitForFunction(
	() =>
		[...document.querySelectorAll('div')].some((d) => d.shadowRoot?.textContent?.includes('fps')),
	undefined,
	{ timeout: 600_000 },
);
const ready = (Date.now() - t0) / 1000;
await openCard();
const samples: { t: number; text: string }[] = [];
const start = Date.now();
let shot = 0;
while ((Date.now() - start) / 1000 < run) {
	const t = (Date.now() - start) / 1000;
	if (shot < shots.length && t >= (shots[shot] as number)) {
		await page.screenshot({
			path: join(
				out as string,
				`${label}-${String(Math.round(at + (shots[shot] as number))).padStart(3, '0')}.png`,
			),
		});
		shot++;
	}
	samples.push({ t, text: await statsText() });
	await new Promise((r) => setTimeout(r, 2000));
}
writeFileSync(
	join(out as string, `${label}-stats.json`),
	JSON.stringify({ url, ready, samples, errors }, null, 1),
);
console.log(JSON.stringify({ label, ready, samples: samples.length, errors: errors.slice(0, 8) }));
console.log(samples.at(-1)?.text);
await browser.close();
