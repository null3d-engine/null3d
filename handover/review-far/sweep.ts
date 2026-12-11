// Draws island plants alone on the card comparison page, for each variant at each distance, and
// writes for each drawing its mass (each pixel's darkness against the sky, summed), mass times the
// distance squared, the mean luminance of the pixels that differ from the sky, and their count.
//
//   bun far-sweep.ts --server <url> --kinds a,b --dists 240:300:20 (or 70,260)
//       --variants 'mesh=mode=mesh;card=mode=card&x=4' --base '&tilt=8&shadows=on&preset=high'
//       --out <file.jsonl> [--png <folder>]
// A plant's own switch distance replaces the word `switch` in --dists.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card';
const { launchBrowser } = await import(`${REPO}/packages/cli/src/browser.js`);
const { writePng } = await import(`${REPO}/packages/cli/src/png.js`);

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const at = args.indexOf(name);
	return at >= 0 ? (args[at + 1] as string) : fallback;
};
const server = flag('--server', 'http://localhost:7310');
const kinds = flag('--kinds', 'stone-pine,olive,holm-oak,cypress,oleander').split(',');
const distText = flag('--dists', 'switch');
const variants = flag('--variants', 'mesh=mode=mesh;card=mode=card')
	.split(';')
	.map((v) => {
		const at = v.indexOf('=');
		return { name: v.slice(0, at), query: v.slice(at + 1) };
	});
const base = flag('--base', '&tilt=8&shadows=on&preset=high');
const out = flag('--out', '');
const png = flag('--png', '');
const SWITCH: Record<string, number> = { oleander: 70 };
function distsFor(kind: string): number[] {
	const sw = SWITCH[kind] ?? 260;
	if (distText.includes(':')) {
		const [d0, d1, step] = distText.split(':').map((t) => (t === 'switch' ? sw : Number(t))) as [number, number, number];
		const list: number[] = [];
		for (let d = d0; d <= d1 + 1e-6; d += step || 1) list.push(d);
		return list;
	}
	return distText.split(',').map((t) => (t === 'switch' ? sw : t.endsWith('x') ? Math.round(sw * Number(t.slice(0, -1))) : Number(t)));
}
if (png) mkdirSync(png, { recursive: true });
if (out) writeFileSync(out, '');

const browser = await launchBrowser('chrome-real-gpu');
const page = await browser.newPage();
page.on('pageerror', (e: Error) => console.error('page error', e.message));
page.on('console', (m: { text(): string }) => {
	const text = m.text();
	if (/error|warn/i.test(text)) console.log('  console:', text.slice(0, 400));
});

for (const kind of kinds)
	for (const dist of distsFor(kind))
		for (const variant of variants) {
			const url = `${server}/tests/pages/card-pair.html?kind=${kind}&dist=${dist}&pixels=on${base}&${variant.query}`;
			let result: { ok: boolean; error?: string; cut?: { width: number; height: number; at: [number, number]; rgba: string } } = { ok: false };
			for (let attempt = 0; attempt < 2 && !result.ok; attempt++) {
				try {
					await page.goto(url);
					await page.waitForFunction(() => (globalThis as { __null3dResult?: unknown }).__null3dResult !== undefined, undefined, { timeout: 120_000 });
					result = (await page.evaluate(() => (globalThis as { __null3dResult?: unknown }).__null3dResult)) as typeof result;
				} catch (e) {
					result = { ok: false, error: String(e) };
				}
			}
			if (!result.ok || !result.cut) {
				console.error(kind, dist, variant.name, result.error);
				if (out) appendFileSync(out, `${JSON.stringify({ variant: variant.name, kind, dist, error: result.error })}\n`);
				continue;
			}
			const rgba = Buffer.from(result.cut.rgba, 'base64');
			const [R, G, B] = [rgba[0] as number, rgba[1] as number, rgba[2] as number];
			const skyLum = 0.2126 * R + 0.7152 * G + 0.0722 * B;
			let covered = 0;
			let lum = 0;
			let mass = 0;
			let mx = 0;
			let my = 0;
			for (let i = 0; i < rgba.length; i += 4) {
				const r = rgba[i] as number;
				const g = rgba[i + 1] as number;
				const b = rgba[i + 2] as number;
				const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
				const dark = Math.max(0, skyLum - l) / 255;
				mass += dark;
				mx += dark * ((i / 4) % result.cut.width);
				my += dark * Math.floor(i / 4 / result.cut.width);
				if (Math.abs(r - R) + Math.abs(g - G) + Math.abs(b - B) <= 24) continue;
				covered++;
				lum += l;
			}
			const row = {
				variant: variant.name,
				kind,
				dist,
				mass: Math.round(mass * 10) / 10,
				massD2: Math.round(mass * dist * dist),
				lum: Math.round((lum / Math.max(1, covered)) * 10) / 10,
				covered,
				sky: Math.round(skyLum * 10) / 10,
				box: [result.cut.width, result.cut.height],
				at: result.cut.at,
				centre: [Math.round((result.cut.at[0] + mx / mass) * 10) / 10, Math.round((result.cut.at[1] + my / mass) * 10) / 10],
			};
			console.log(JSON.stringify(row));
			if (out) appendFileSync(out, `${JSON.stringify(row)}\n`);
			if (png) writePng(join(png, `${kind}-${String(dist).padStart(3, '0')}-${variant.name}.png`), { width: result.cut.width, height: result.cut.height, data: rgba });
		}
await browser.close();
