// Prints the rows and columns that a plant's dark pixels reach in each picture, against the sky.
//   bun extent.ts <png...>
import { readFileSync } from 'node:fs';
const R = '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card';
const { decodePngFile } = await import(`${R}/packages/cli/src/png.js`);
for (const path of process.argv.slice(2)) {
	const img = decodePngFile(new Uint8Array(readFileSync(path)));
	const { width, height, channels, data } = img;
	const lum = (x: number, y: number) => {
		const i = (y * width + x) * channels;
		return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
	};
	let sky = 0;
	for (let x = 0; x < width; x++) sky += lum(x, 2);
	sky /= width;
	const rowCount = new Array(height).fill(0);
	const colCount = new Array(width).fill(0);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			if (sky - lum(x, y) > 8) {
				rowCount[y]++;
				colCount[x]++;
			}
	const span = (counts: number[], share: number) => {
		const top = Math.max(...counts);
		const at = counts.map((c, i) => (c >= Math.max(1, share * top) ? i : -1)).filter((i) => i >= 0);
		return `${at[0]}-${at[at.length - 1]}`;
	};
	console.log(`${path.split('/').slice(-2).join('/')}: rows ${span(rowCount, 0)} (2%: ${span(rowCount, 0.02)}), cols ${span(colCount, 0)} (2%: ${span(colCount, 0.02)})`);
}
