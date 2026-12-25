// Writes the picture of the Milky Way for the demos' night sky, `milky-way.jpg`, from the star map
// "Deep Star Maps" of NASA's Scientific Visualization Studio: https://svs.gsfc.nasa.gov/3895. That map
// plots 100 million stars of the Bright Star, Tycho-2 and UCAC3 catalogs, with the right ascension
// from right to left and 0 in the middle. Credit: NASA/Goddard Space Flight Center Scientific
// Visualization Studio. Run this file with `bun examples/lib/write-milky-way.ts`.
//
// The demos draw the bright stars themselves, so the picture must hold none. Each of its pixels takes
// the fainter half of the map's pixels around it, which is the glow between the stars.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// The command-line tool's package holds the repository's JPEG code.
const { decode, encode } = createRequire(
	new URL('../../packages/cli/package.json', import.meta.url),
)('jpeg-js') as typeof import('../../packages/cli/node_modules/jpeg-js');

const SOURCE =
	'https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/a003800/a003895/starmap_4k.jpg';
/** The size of the picture, whose pixels are 0.7 degrees wide. */
const [WIDTH, HEIGHT] = [512, 256] as const;
/** How far around a pixel of the picture the map counts, in the picture's pixels to each side. */
const REACH = 1;
/** The share of the map's pixels, from the faintest, that holds the glow. */
const FAINT = 0.5;
/** The most that a line reaches along its circle near the poles, in the picture's pixels. */
const WIDEST = 40;
/** The value of the darkest part of the sky, which the picture leaves out, and that of its brightest. */
const [DARKEST, LIGHTEST] = [0.2, 0.999] as const;
/** The share of the map's color that the picture keeps: an eye sees the glow nearly gray. */
const COLOR = 0.35;
/** The quality of the JPEG file, from 0 to 100. */
const QUALITY = 88;

const response = await fetch(process.argv[2] ?? SOURCE);
if (!response.ok) throw new Error(`the star map did not download: ${response.status}`);
const map = decode(new Uint8Array(await response.arrayBuffer()), { useTArray: true });
const scale = map.width / WIDTH;

/** The count of pixels and the sums of their colors for each brightness. */
const bins = new Float64Array(1021 * 4);
const glow = new Float32Array(WIDTH * HEIGHT * 3);
for (let y = 0; y < HEIGHT; y++) {
	// A line near a pole is a small circle of the sky, so a pixel there takes more of it.
	const across = Math.cos(((y + 0.5) / HEIGHT - 0.5) * Math.PI);
	// The map draws a star there as a wide oval, which leaves fewer pixels between the stars.
	const faint = FAINT * across ** 0.7;
	const reach = Math.round(Math.min(WIDEST, REACH / across) * scale);
	const [top, end] = [
		Math.max(0, (y - REACH) * scale),
		Math.min(map.height, (y + 1 + REACH) * scale),
	];
	const stride = Math.max(1, Math.floor(reach / (4 * scale)));
	for (let x = 0; x < WIDTH; x++) {
		bins.fill(0);
		const middle = Math.floor((x + 0.5) * scale);
		for (let row = top; row < end; row++)
			for (let k = middle - reach; k < middle + reach; k += stride) {
				const at = (row * map.width + ((k + map.width) % map.width)) * 4;
				const [r, g, b] = [map.data[at], map.data[at + 1], map.data[at + 2]] as [
					number,
					number,
					number,
				];
				const bin = (r + 2 * g + b) * 4;
				bins[bin] = (bins[bin] as number) + 1;
				bins[bin + 1] = (bins[bin + 1] as number) + r;
				bins[bin + 2] = (bins[bin + 2] as number) + g;
				bins[bin + 3] = (bins[bin + 3] as number) + b;
			}
		// The faintest pixels, from the darkest value up.
		const wanted = (end - top) * Math.ceil((2 * reach) / stride) * faint;
		const sum = [0, 0, 0, 0] as [number, number, number, number];
		for (let bin = 0; sum[0] < wanted; bin += 4)
			for (let k = 0; k < 4; k++) sum[k] = (sum[k] as number) + (bins[bin + k] as number);
		for (let channel = 0; channel < 3; channel++)
			glow[(y * WIDTH + x) * 3 + channel] = (sum[channel + 1] as number) / sum[0];
	}
}

// One stretch for every color, so the glow keeps its own.
const sorted = Float32Array.from({ length: WIDTH * HEIGHT }, (_, k) =>
	Math.max(...glow.subarray(k * 3, k * 3 + 3)),
).sort();
const at = (share: number) => sorted[Math.floor(share * (sorted.length - 1))] as number;
const [low, high] = [at(DARKEST), at(LIGHTEST)];
const data = new Uint8Array(WIDTH * HEIGHT * 4);
for (let k = 0; k < WIDTH * HEIGHT; k++) {
	const gray =
		((glow[k * 3] as number) + (glow[k * 3 + 1] as number) + (glow[k * 3 + 2] as number)) / 3;
	for (let channel = 0; channel < 3; channel++) {
		const value = gray + ((glow[k * 3 + channel] as number) - gray) * COLOR;
		const share = (value - low) / (high - low);
		data[k * 4 + channel] = Math.round(255 * Math.min(1, Math.max(0, share)));
	}
	data[k * 4 + 3] = 255;
}
const file = encode({ width: WIDTH, height: HEIGHT, data }, QUALITY).data;
writeFileSync(new URL('./milky-way.jpg', import.meta.url), file);
console.log(`${file.length} bytes, stretched from ${low.toFixed(1)} to ${high.toFixed(1)} of 255`);
