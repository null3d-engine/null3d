// Prints each picture's mass two ways: darkness in stored sRGB values (as the sweep), and the share
// of the sky's light that the plant takes in display-linear light, each times distance squared.
//   bun lin.ts <run.jsonl> <png dir>
import { readFileSync, existsSync } from 'node:fs';
const R = '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card';
const { decodePngFile } = await import(`${R}/packages/cli/src/png.js`);
const [run, dir] = process.argv.slice(2) as [string, string];
const lin = (v: number) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
for (const line of readFileSync(run, 'utf8').split('\n')) {
	if (!line.trim()) continue;
	const r = JSON.parse(line);
	const path = `${dir}/${r.kind}-${String(r.dist).padStart(3, '0')}-${r.variant}.png`;
	if (!existsSync(path)) continue;
	const img = decodePngFile(new Uint8Array(readFileSync(path)));
	const c = img.channels;
	const d = img.data;
	const skyS = 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
	const skyL = 0.2126 * lin(d[0]) + 0.7152 * lin(d[1]) + 0.0722 * lin(d[2]);
	let s = 0;
	let l = 0;
	for (let i = 0; i < d.length; i += c) {
		s += Math.max(0, skyS - (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])) / 255;
		l += Math.max(0, skyL - (0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]))) / skyL;
	}
	const k = r.dist * r.dist;
	console.log(JSON.stringify({ kind: r.kind, dist: r.dist, variant: r.variant, srgb: +((s * k) / 1e6).toFixed(2), linear: +((l * k) / 1e6).toFixed(2) }));
}
