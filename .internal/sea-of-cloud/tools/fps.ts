// Reads the sea-of-cloud demo's stats overlay in the pinned Chrome for Testing, in a visible window
// parked past the main display's left edge, as the demos guide's frame-rate tables were measured:
// the preset that the engine picks, the governor on, five readings a second apart from 15 seconds
// after the start. Run from the demo checkout's root, with its dev server on the given origin:
//   bun --conditions=null3d-source <this file> http://localhost:6273
const root = process.cwd();
const { launchInWindow, newParkedPage, displayRateCheck, mainDisplayHz } = await import(
	`${root}/tests/lib/app-window.ts`
);
const { repoBrowserOptions } = await import(`${root}/tests/lib/chrome-for-testing.ts`);
const origin = process.argv[2] ?? 'http://localhost:6273';

const browser = await launchInWindow(repoBrowserOptions('chrome-real-gpu'));
console.log(`browser ${browser.version()}, main display ${mainDisplayHz() ?? '?'} Hz`);
try {
	for (const gpu of ['webgpu', 'webgl2']) {
		const page = await newParkedPage(browser, { viewport: { width: 1280, height: 720 } });
		await page.goto('about:blank');
		const rate = await displayRateCheck(page);
		console.log(`${gpu}: display rate ${rate ?? 'held'}`);
		await page.goto(`${origin}/examples/?demo=sea-of-cloud&gpu=${gpu}`);
		await page.waitForTimeout(3000);
		// Opens the overlay's card, so it shows the GPU time and the preset beside the frame rate.
		await page.evaluate(() => {
			const host = document.querySelector('[data-null3d-stats]');
			const button = host?.shadowRoot?.querySelector('button[aria-expanded="false"]');
			(button as HTMLButtonElement | null | undefined)?.click();
		});
		await page.waitForTimeout(12000);
		for (let i = 0; i < 5; i++) {
			const text = await page.evaluate(() => {
				const host = document.querySelector('[data-null3d-stats]');
				return (host?.shadowRoot?.textContent ?? '').replace(/\s+/g, ' ').trim();
			});
			console.log(`${gpu} reading ${i + 1}: ${text.slice(0, 600)}`);
			await page.waitForTimeout(1000);
		}
		await page.close();
	}
} finally {
	await browser.close();
}
