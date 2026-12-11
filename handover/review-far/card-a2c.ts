// A CPU model of how much a far card covers on screen: each view cell of a baked colour atlas,
// read bilinearly with no mips at the pixel centres of a card drawn at a distance, then cut three
// ways: the hard cut at one half (no MSAA, Low), alpha to coverage as the engine fades it
// (smoothstep from the cutoff over the alpha's change across the 2x2 quad), and the blend of three
// neighbouring views at equal weights, hard cut. Reports each as a share of the card's area,
// averaged over the cells of the middle row and over four pixel phases.
//   bun card-a2c.ts <color png> <width m> <height m> <room> <dist...>
import { readFileSync } from 'node:fs';
import { decodePngFile } from '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js';

const [file, wArg, hArg, roomArg, ...dists] = process.argv.slice(2);
const png = decodePngFile(new Uint8Array(readFileSync(file as string)));
const channels = png.channels as number;
const W = png.width as number;
const H = png.height as number;
const data = png.data as Uint8Array;
const COLUMNS = 5;
const ROWS = 5;
const T = W / COLUMNS;
const width = Number(wArg);
const height = Number(hArg) * Number(roomArg);
const alphaAt = (x: number, y: number) => (data[(y * W + x) * channels + 3] as number) / 255;
/** Bilinear alpha inside one cell, clamped to the cell, at texel coordinates (x, y) in the cell. */
function sample(cx: number, cy: number, x: number, y: number): number {
	const fx = x - 0.5;
	const fy = y - 0.5;
	const x0 = Math.floor(fx);
	const y0 = Math.floor(fy);
	const tx = fx - x0;
	const ty = fy - y0;
	const at = (ix: number, iy: number) =>
		alphaAt(cx * T + Math.max(0, Math.min(T - 1, ix)), cy * T + Math.max(0, Math.min(T - 1, iy)));
	return (
		(at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
		(at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty
	);
}
const smooth = (e0: number, e1: number, x: number) => {
	const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
	return t * t * (3 - 2 * t);
};
for (const dist of dists.map(Number)) {
	const mpp = (2 * dist * Math.tan((45 * Math.PI) / 360)) / 1080;
	const pw = Math.max(2, Math.round(width / mpp));
	const ph = Math.max(2, Math.round(height / mpp));
	let hard = 0;
	let a2c = 0;
	let blend = 0;
	let mean3 = 0;
	let n = 0;
	const cy = 2;
	for (let cx = 0; cx < COLUMNS; cx++)
		for (const [ox, oy] of [
			[0.5, 0.5],
			[0.1, 0.3],
			[0.7, 0.9],
			[0.3, 0.2],
		] as const) {
			const grid = new Float32Array(pw * ph);
			const grid3 = new Float32Array(pw * ph);
			for (let j = 0; j < ph; j++)
				for (let i = 0; i < pw; i++) {
					const x = ((i + ox) / pw) * T;
					const y = ((j + oy) / ph) * T;
					const a = sample(cx, cy, x, y);
					grid[j * pw + i] = a;
					const b = sample((cx + 1) % COLUMNS, cy, x, y);
					const c = sample(cx, cy - 1, x, y);
					grid3[j * pw + i] = (a + b + c) / 3;
					mean3 += ((a >= 0.5 ? 1 : 0) + (b >= 0.5 ? 1 : 0) + (c >= 0.5 ? 1 : 0)) / 3;
				}
			for (let j = 0; j < ph; j++)
				for (let i = 0; i < pw; i++) {
					const a = grid[j * pw + i] as number;
					// Coarse derivatives: the difference across the pixel's 2x2 quad.
					const qi = i & ~1;
					const qj = j & ~1;
					const g = (ii: number, jj: number) =>
						grid[Math.min(ph - 1, jj) * pw + Math.min(pw - 1, ii)] as number;
					const dx = g(qi + 1, qj) - g(qi, qj);
					const dy = g(qi, qj + 1) - g(qi, qj);
					const fw = Math.abs(dx) + Math.abs(dy);
					hard += a >= 0.5 ? 1 : 0;
					a2c += a >= 0.5 ? smooth(0.5, 0.5 + Math.max(fw, 1e-4), a) : 0;
					blend += (grid3[j * pw + i] as number) >= 0.5 ? 1 : 0;
					n++;
				}
		}
	console.log(
		`${dist} m: card ${pw}x${ph} px, ${(T / pw).toFixed(2)} x ${(T / ph).toFixed(2)} texels/px; cover of card area: ` +
			`hard ${((hard / n) * 100).toFixed(1)}%, alpha to coverage ${((a2c / n) * 100).toFixed(1)}% (x${(a2c / hard).toFixed(2)}), ` +
			`three views blended ${((blend / n) * 100).toFixed(1)}% against their own mean ${((mean3 / n) * 100).toFixed(1)}% (x${(blend / mean3).toFixed(2)})`,
	);
}
