// Cover of two neighbouring views of one plant and of their blend cut at the cut-off, on the CPU:
// the level view and the view above it along the same direction, at the weight a camera 20 degrees
// up gives, with the atlas averaged 2x2 as the first mip level does.
import { readFileSync } from 'node:fs';
const { decodePngFile } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js');
const dir = process.argv[2] as string;
const cut = 0.5;
for (const kind of ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']) {
	const img = decodePngFile(new Uint8Array(readFileSync(`${dir}/${kind}-card-color.png`)));
	const cell = img.width / 5, c = img.channels;
	const alpha = (col: number, row: number, x: number, y: number) => {
		let s = 0;
		for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++)
			s += img.data[((row * cell + 2 * y + dy) * img.width + col * cell + 2 * x + dx) * c + 3] as number;
		return s / (4 * 255);
	};
	const rows: string[] = [];
	// Along azimuth 45 degrees: level view at column 4, row 2; the view above it at column 3, row 2.
	for (const [label, wl] of [['blend 59/41', 0.59], ['blend 50/50', 0.5], ['blend 41/59', 0.41]] as const) {
		let level = 0, ring = 0, blend = 0, dither = 0;
		const n = cell / 2;
		for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
			const a = alpha(4, 2, x, y), b = alpha(3, 2, x, y);
			level += a >= cut ? 1 : 0;
			ring += b >= cut ? 1 : 0;
			blend += wl * a + (1 - wl) * b >= cut ? 1 : 0;
			dither += wl * (a >= cut ? 1 : 0) + (1 - wl) * (b >= cut ? 1 : 0);
		}
		rows.push(`${label}: cut ${((100 * blend) / level - 100).toFixed(0)}%, dither ${((100 * dither) / level - 100).toFixed(0)}%`);
		if (wl === 0.59) rows.unshift(`view above has ${((100 * ring) / level - 100).toFixed(0)}% more cover than the level view`);
	}
	console.log(`${kind.padEnd(10)} ${rows.join('; ')} (all against the level view)`);
}
