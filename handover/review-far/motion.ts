// Measures how much a plant's picture changes from frame to frame while the camera moves sideways
// in steps smaller than a pixel. For each variant it draws the plant at each step, puts each cut
// back at its place in the frame, and reports, over the pixels that the plant covers in any frame:
// the mean of each pixel's standard deviation of luminance across the steps, and the mean change
// from one step to the next. A picture that sparkles changes more than one that only slides.
//
//   bun motion.ts --server <url> --kind olive --dist 260 --steps 8 --step 0.125 (pixels)
//       --variants 'blend=mode=card;island=mode=mesh' --base '&tilt=8&lights=off&preset=high'
//       [--png <folder>]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO = '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card';
const { launchBrowser } = await import(`${REPO}/packages/cli/src/browser.js`);
const { writePng } = await import(`${REPO}/packages/cli/src/png.js`);

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const at = args.indexOf(name);
	return at >= 0 ? (args[at + 1] as string) : fallback;
};
const server = flag('--server', 'http://localhost:7381');
const kind = flag('--kind', 'olive');
const dist = Number(flag('--dist', '260'));
const steps = Number(flag('--steps', '8'));
const stepPx = Number(flag('--step', '0.125'));
const base = flag('--base', '&tilt=8&lights=off&preset=high');
const png = flag('--png', '');
const variants = flag('--variants', 'blend=mode=card')
	.split(';')
	.map((v) => ({ name: v.slice(0, v.indexOf('=')), query: v.slice(v.indexOf('=') + 1) }));
// The page draws 1080 px tall with a 45 degree view, so one pixel spans this many meters at the plant.
const pixelMeters = (2 * dist * Math.tan((22.5 * Math.PI) / 180)) / 1080;
if (png) mkdirSync(png, { recursive: true });

const browser = await launchBrowser('chrome-real-gpu');
const page = await browser.newPage();
page.on('pageerror', (e: Error) => console.error('page error', e.message));

for (const variant of variants) {
	const frames: { at: [number, number]; width: number; height: number; rgba: Buffer }[] = [];
	for (let k = 0; k < steps; k++) {
		const pan = k * stepPx * pixelMeters;
		const url = `${server}/tests/pages/card-pair.html?kind=${kind}&dist=${dist}&pixels=on${base}&${variant.query}&pan=${pan.toFixed(5)}`;
		await page.goto(url);
		await page.waitForFunction(() => (globalThis as { __null3dResult?: unknown }).__null3dResult !== undefined, undefined, { timeout: 120_000 });
		const result = (await page.evaluate(() => (globalThis as { __null3dResult?: unknown }).__null3dResult)) as {
			ok: boolean;
			error?: string;
			cut?: { width: number; height: number; at: [number, number]; rgba: string };
		};
		if (!result.ok || !result.cut) throw new Error(`${variant.name} step ${k}: ${result.error}`);
		frames.push({ at: result.cut.at, width: result.cut.width, height: result.cut.height, rgba: Buffer.from(result.cut.rgba, 'base64') });
	}
	// The window that holds every cut.
	const x0 = Math.min(...frames.map((f) => f.at[0]));
	const y0 = Math.min(...frames.map((f) => f.at[1]));
	const x1 = Math.max(...frames.map((f) => f.at[0] + f.width));
	const y1 = Math.max(...frames.map((f) => f.at[1] + f.height));
	const w = x1 - x0;
	const h = y1 - y0;
	const sky = frames[0]!.rgba;
	const skyLum = 0.2126 * sky[0]! + 0.7152 * sky[1]! + 0.0722 * sky[2]!;
	const lums = frames.map((f) => {
		const out = new Float32Array(w * h).fill(skyLum);
		for (let y = 0; y < f.height; y++)
			for (let x = 0; x < f.width; x++) {
				const i = (y * f.width + x) * 4;
				out[(y + f.at[1] - y0) * w + (x + f.at[0] - x0)] = 0.2126 * f.rgba[i]! + 0.7152 * f.rgba[i + 1]! + 0.0722 * f.rgba[i + 2]!;
			}
		return out;
	});
	let pixels = 0;
	let stdSum = 0;
	let stepSum = 0;
	for (let p = 0; p < w * h; p++) {
		let covered = false;
		let mean = 0;
		for (const l of lums) {
			if (skyLum - l[p]! > 8) covered = true;
			mean += l[p]!;
		}
		if (!covered) continue;
		mean /= lums.length;
		let v = 0;
		for (const l of lums) v += (l[p]! - mean) ** 2;
		let d = 0;
		for (let k = 1; k < lums.length; k++) d += Math.abs(lums[k]![p]! - lums[k - 1]![p]!);
		pixels++;
		stdSum += Math.sqrt(v / lums.length);
		stepSum += d / (lums.length - 1);
	}
	let mass = 0;
	for (const l of lums) for (let p = 0; p < w * h; p++) mass += Math.max(0, skyLum - l[p]!) / 255;
	console.log(JSON.stringify({ kind, dist, variant: variant.name, steps, stepPx, pixels, meanStd: +(stdSum / pixels).toFixed(2), meanStep: +(stepSum / pixels).toFixed(2), meanMassD2: Math.round((mass / lums.length) * dist * dist) }));
	if (png)
		frames.forEach((f, k) => writePng(join(png, `${kind}-${dist}-${variant.name}-${k}.png`), { width: f.width, height: f.height, data: f.rgba }));
}
await browser.close();
