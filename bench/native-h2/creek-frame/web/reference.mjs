// Draws the held Creek page in Chrome with no recorder and captures the canvas on the screen. A
// native picture is judged against this one, because the recorder cannot have changed it.
//
//   node bench/native-h2/creek-frame/web/reference.mjs --out <file.png> [--hold <seconds>] [--software]
//
// The page also offers a held frame that it reads back itself. That is another draw, made after the
// page builds its GPU objects again, and it differs a little from the frame on the screen. The
// record holds the frame on the screen. The page must come from the engine that made the record.

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { launch, option } from './page.mjs';

const base = process.env.NULL3D_BASE_URL ?? 'http://localhost:5193';
const query = `demo=creek&ui=off&preset=low&hold=${option('--hold', '1')}&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off`;
const { browser, page } = await launch(960, 540);
try {
	await page.goto(`${base}/examples/index.html?${query}`, { timeout: 300_000 });
	await page.waitForFunction(() => globalThis.__null3dHold?.pixels, undefined, {
		timeout: 540_000,
	});
	// The loading panel fades after the frame is ready, and its bar moves, so the picture is the
	// canvas alone once it stays the same.
	const SAME = 3;
	let picture = Buffer.alloc(0);
	for (let same = 0, tries = 0; same < SAME; tries++) {
		if (tries > 100) throw new Error('the screen did not settle');
		await page.waitForTimeout(500);
		const next = await page.screenshot({ type: 'png', timeout: 120_000 });
		same = next.equals(picture) ? same + 1 : 0;
		picture = next;
	}
	writeFileSync(resolve(option('--out')), picture);
} finally {
	await browser.close();
}
