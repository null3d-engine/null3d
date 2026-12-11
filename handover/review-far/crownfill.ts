// Share of solid, part-covered and empty pixels inside the crown's outline, row by row between the
// leftmost and rightmost dark pixel of each row, over the top share of the picture's dark rows.
import { readFileSync } from 'node:fs';
const R = '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card';
const { decodePngFile } = await import(`${R}/packages/cli/src/png.js`);
const [top, ...files] = process.argv.slice(2);
for (const f of files) {
	const img = decodePngFile(new Uint8Array(readFileSync(f)));
	const { width, height, data } = img;
	const lum = (i: number) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
	const sky = lum(0);
	const rows: number[] = [];
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (sky - lum((y * width + x) * 4) > 24) { rows.push(y); break; }
	const y0 = rows[0], y1 = rows[rows.length - 1];
	const yEnd = y0 + Math.round((y1 - y0) * Number(top));
	let solid = 0, part = 0, empty = 0;
	for (let y = y0; y <= yEnd; y++) {
		let l = -1, r = -1;
		for (let x = 0; x < width; x++) if (sky - lum((y * width + x) * 4) > 24) { if (l < 0) l = x; r = x; }
		if (l < 0) continue;
		for (let x = l; x <= r; x++) {
			const d = (sky - lum((y * width + x) * 4)) / sky;
			if (d > 0.9) solid++; else if (d > 0.1) part++; else empty++;
		}
	}
	const n = solid + part + empty;
	console.log(f.split('/').pop(), 'solid', (solid / n).toFixed(2), 'part', (part / n).toFixed(2), 'empty', (empty / n).toFixed(2));
}
