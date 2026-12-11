// Joins PNGs side by side, each scaled up by a whole factor, on the first one's sky colour.
//   bun upscale.ts <out.png> <factor> <png...>
import { readFileSync } from 'node:fs';
const R = '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card';
const { decodePngFile, writePng } = await import(`${R}/packages/cli/src/png.js`);
const [out, f, ...files] = process.argv.slice(2);
const k = Number(f);
const imgs = files.map((p) => decodePngFile(new Uint8Array(readFileSync(p))));
const h = Math.max(...imgs.map((i) => i.height)) * k;
const w = imgs.reduce((s, i) => s + i.width * k + 8, 0);
const data = new Uint8Array(w * h * 4);
const c = imgs[0].channels;
for (let i = 0; i < w * h; i++) data.set([imgs[0].data[0], imgs[0].data[1], imgs[0].data[2], 255], i * 4);
let x0 = 0;
for (const im of imgs) {
	for (let y = 0; y < im.height * k; y++)
		for (let x = 0; x < im.width * k; x++) {
			const s = (Math.floor(y / k) * im.width + Math.floor(x / k)) * im.channels;
			data.set([im.data[s], im.data[s + 1], im.data[s + 2], 255], (y * w + x0 + x) * 4);
		}
	x0 += im.width * k + 8;
}
writePng(out, { width: w, height: h, data });
