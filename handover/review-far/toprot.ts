// The share of the top view's cover that a turn of the picture about its centre keeps (cover
// overlap over cover union), for each plant: how far a turned top view would differ.
import { readFileSync } from 'node:fs';
const { decodePngFile } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js');
const dir = process.argv[2] as string;
for (const kind of ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']) {
	const img = decodePngFile(new Uint8Array(readFileSync(`${dir}/${kind}-card-color.png`)));
	const cell = img.width / 5;
	const c = img.channels;
	const a = (x: number, y: number) => {
		const xi = Math.round(x), yi = Math.round(y);
		if (xi < 0 || yi < 0 || xi >= cell || yi >= cell) return 0;
		return (img.data[((2 * cell + yi) * img.width + 2 * cell + xi) * c + 3] as number) / 255;
	};
	const ctr = (cell - 1) / 2;
	const out: string[] = [];
	let cover = 0;
	for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) cover += a(x, y);
	for (const deg of [45, 90, 180]) {
		const r = (deg * Math.PI) / 180;
		let inter = 0, uni = 0;
		for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
			const dx = x - ctr, dy = y - ctr;
			const p = a(x, y);
			const q = a(ctr + Math.cos(r) * dx - Math.sin(r) * dy, ctr + Math.sin(r) * dx + Math.cos(r) * dy);
			inter += Math.min(p, q);
			uni += Math.max(p, q);
		}
		out.push(`${deg} deg ${((100 * inter) / uni).toFixed(0)}%`);
	}
	console.log(`${kind.padEnd(10)} top-view cover ${(cover / (cell * cell) * 100).toFixed(0)}% of the cell; overlap with itself turned: ${out.join(', ')}`);
}
