// Draws island plants alone on the card comparison page at a list of distances and writes, for
// each, its "mass" (each pixel's darkness against the sky, summed), the mean luminance of the
// pixels that differ from the sky, and the count of those pixels, one JSON line per drawing.
//
//   bun thin-sweep.ts --server <url> --kinds a,b --dists 20:300:5 --extra '&thin=on'
//       --out <file.jsonl> [--png <folder>] [--preset high] [--tilt 8] [--label name] [--mode card]
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = '/Users/ram/orca/workspaces/null3d/encantado';
const { launchBrowser } = await import(`${REPO}/packages/cli/src/browser.js`);
const { writePng } = await import(`${REPO}/packages/cli/src/png.js`);

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const at = args.indexOf(name);
	return at >= 0 ? (args[at + 1] as string) : fallback;
};
const server = flag('--server', 'http://localhost:7303');
const kinds = flag('--kinds', 'stone-pine,olive,holm-oak,cypress,oleander').split(',');
const [d0, d1, step] = flag('--dists', '20:300:5').split(':').map(Number) as [
	number,
	number,
	number,
];
const dists: number[] = [];
for (let d = d0; d <= d1 + 1e-6; d += step || 1) dists.push(d);
const extra = flag('--extra', '');
const out = flag('--out', '');
const png = flag('--png', '');
const preset = flag('--preset', 'high');
const tilt = flag('--tilt', '8');
const label = flag('--label', '');
const mode = flag('--mode', 'mesh');
if (png) mkdirSync(png, { recursive: true });
if (out) writeFileSync(out, '');

const browser = await launchBrowser('chrome-real-gpu', ['--ignore-certificate-errors']);
const page = await browser.newPage();
page.on('pageerror', (e: Error) => console.error('page error', e.message));
page.on('console', (m: { text(): string }) => {
	const text = m.text();
	if (text.startsWith('thin ') || /error|warn/i.test(text))
		console.log('  console:', text.slice(0, 400));
});

for (const kind of kinds)
	for (const dist of dists) {
		const url = `${server}/tests/pages/card-pair.html?mode=${mode}&kind=${kind}&dist=${dist}&tilt=${tilt}&shadows=on&pixels=on&preset=${preset}${extra}`;
		let result: {
			ok: boolean;
			error?: string;
			cut?: { width: number; height: number; rgba: string };
		} = { ok: false };
		for (let attempt = 0; attempt < 2 && !result.ok; attempt++) {
			try {
				await page.goto(url);
				await page.waitForFunction(
					() => (globalThis as { __null3dResult?: unknown }).__null3dResult !== undefined,
					undefined,
					{ timeout: 120_000 },
				);
				result = (await page.evaluate(
					() => (globalThis as { __null3dResult?: unknown }).__null3dResult,
				)) as typeof result;
			} catch (e) {
				result = { ok: false, error: String(e) };
			}
		}
		if (!result.ok || !result.cut) {
			console.error(kind, dist, result.error);
			if (out)
				appendFileSync(out, `${JSON.stringify({ label, kind, dist, error: result.error })}\n`);
			continue;
		}
		const rgba = Buffer.from(result.cut.rgba, 'base64');
		const [R, G, B] = [rgba[0] as number, rgba[1] as number, rgba[2] as number];
		const skyLum = 0.2126 * R + 0.7152 * G + 0.0722 * B;
		// A pixel's share of crown, black over the sky, read in linear light, where the screen
		// blends partly covered pixels.
		const linear = (v: number) => {
			const c = v / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		};
		const skyLinear = 0.2126 * linear(R) + 0.7152 * linear(G) + 0.0722 * linear(B);
		let share = 0;
		let covered = 0;
		let lum = 0;
		let mass = 0;
		for (let i = 0; i < rgba.length; i += 4) {
			const r = rgba[i] as number;
			const g = rgba[i + 1] as number;
			const b = rgba[i + 2] as number;
			const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
			mass += Math.max(0, skyLum - l) / 255;
			share += Math.max(
				0,
				1 -
					(0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)) /
						Math.max(1e-6, skyLinear),
			);
			if (Math.abs(r - R) + Math.abs(g - G) + Math.abs(b - B) <= 24) continue;
			covered++;
			lum += l;
		}
		const row = {
			label,
			kind,
			dist,
			mass: Math.round(mass * 10) / 10,
			massD2: Math.round(mass * dist * dist),
			// Each pixel's covered share against the sky, summed: on a white sky with a black crown,
			// the sum of one less the luminance.
			cover: Math.round(((mass * 255) / Math.max(1, skyLum)) * 10) / 10,
			coverLinear: Math.round(share * 10) / 10,
			sky: Math.round(skyLum),
			lum: Math.round((lum / Math.max(1, covered)) * 10) / 10,
			covered,
			box: [result.cut.width, result.cut.height],
		};
		console.log(JSON.stringify(row));
		if (out) appendFileSync(out, `${JSON.stringify(row)}\n`);
		if (png)
			writePng(join(png, `${label || 'x'}-${kind}-${String(dist).padStart(3, '0')}.png`), {
				width: result.cut.width,
				height: result.cut.height,
				data: rgba,
			});
	}
await browser.close();
