// Draws a held demo page, Creek by default, in Chrome with no recorder and captures the canvas on
// the screen. A native picture is judged against this one, because the recorder cannot have changed
// it.
//
//   node bench/native-h2/creek-frame/web/reference.mjs --out <file.png> [options]
//
// Options:
//   --demo <name>      the demo that the page draws; default creek
//   --hold <seconds>   the time that the page holds; default 1
//   --software         draw on SwiftShader
//   --whole-adapter    let the page see all of this computer's GPU, not the phones' share of it
//   --read-back        save the picture that the page reads back itself, not the one on the screen
//
// The page reads its held frame back from another draw, made after it builds its GPU objects again.
// That picture differs a little from the frame on the screen, which is the one that the record
// holds. Beside the picture goes a .json file with the engine build that drew it.

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { engineBuild, launch, narrowAdapter, option, readBytes, savePng } from './page.mjs';

const base = process.env.NULL3D_BASE_URL ?? 'http://localhost:5193';
const query = `demo=${option('--demo', 'creek')}&ui=off&preset=low&hold=${option('--hold', '1')}&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off`;
const out = resolve(option('--out'));
const [width, height] = [960, 540];
const { browser, page, logs } = await launch(width, height);
let failure;
page.on('requestfailed', (request) => {
	failure ??= `${request.url()} did not load`;
});
page.on('response', (response) => {
	if (response.status() >= 400) failure ??= `${response.url()} answered ${response.status()}`;
});
page.on('pageerror', (error) => {
	failure ??= String(error);
});
try {
	if (!process.argv.includes('--whole-adapter')) await narrowAdapter(page);
	await page.goto(`${base}/examples/index.html?${query}`, { timeout: 300_000 });
	const deadline = Date.now() + 600_000;
	for (;;) {
		const held = await page.evaluate(() => {
			const { pixels, error } = globalThis.__null3dHold ?? {};
			return { ready: Boolean(pixels), error };
		});
		if (held.error) throw new Error(`the page did not hold: ${held.error}`);
		if (held.ready) break;
		if (failure) throw new Error(`the page is broken: ${failure}`);
		if (Date.now() > deadline) throw new Error(`no held frame: ${logs.join('\n')}`);
		await page.waitForTimeout(250);
	}
	if (process.argv.includes('--read-back')) {
		const [pixels] = await readBytes(page, '[__null3dHold.pixels]', [width * height * 4]);
		savePng(out, width, height, pixels);
	} else writeFileSync(out, await settledScreen());
	writeJson(`${out}.json`, { query, ...engineBuild() });
} finally {
	await browser.close();
}

/**
 * The screen once it shows the canvas alone. The loading panel fades after the frame is ready, and
 * its bar moves, so the screen stays the same only when the panel is gone.
 */
async function settledScreen() {
	const SAME = 3;
	let picture = Buffer.alloc(0);
	for (let same = 0, tries = 0; same < SAME; tries++) {
		if (tries > 100) throw new Error('the screen did not settle');
		await page.waitForTimeout(500);
		const covered = await page.evaluate(
			([x, y]) => document.elementFromPoint(x, y)?.tagName !== 'CANVAS',
			[width / 2, height / 2],
		);
		const next = await page.screenshot({ type: 'png', timeout: 120_000 });
		same = !covered && next.equals(picture) ? same + 1 : 0;
		picture = next;
	}
	return picture;
}
