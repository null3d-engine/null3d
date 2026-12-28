// Local fog volumes: a box of mist adds density and its own color to the volumetric fog inside
// it, and nothing outside. The page draws a dark scene through the volumetric fog with a box of
// mist in the middle of the view; ?volumes=off draws the same scene without the volume. A volume
// must light only inside its box, take its own color, sit at its depth in front of or behind
// geometry, answer the sun's light and shadow, and keep a soft edge and uneven noise at a low
// slice count. Needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	tier: string;
	hdr: boolean;
	width: number;
	height: number;
	pixels: string;
}

const PAGE_MS = 180_000;
/** Blocks across the view: inside the volume at the center, far outside it, and left and right halves. */
const CENTER = { rows: [160, 200], columns: [300, 340] } as const;
const OUTSIDE = { rows: [40, 90], columns: [40, 100] } as const;
const LEFT = { rows: [165, 195], columns: [245, 275] } as const;
const RIGHT = { rows: [165, 195], columns: [365, 395] } as const;

/** The mean encoded color of a block of the frame. */
function block(
	{ width, height, pixels }: Frame,
	rows: readonly [number, number],
	columns: readonly [number, number],
): number[] {
	const bytes = Buffer.from(pixels, 'base64');
	const sum = [0, 0, 0];
	let count = 0;
	for (let y = rows[0]; y < rows[1] && y < height; y++)
		for (let x = columns[0]; x < columns[1] && x < width; x++) {
			const at = (y * width + x) * 4;
			for (let c = 0; c < 3; c++) sum[c] = (sum[c] as number) + (bytes[at + c] as number);
			count++;
		}
	return sum.map((v) => v / Math.max(count, 1));
}

/** The block's brightness in encoded levels. */
const brightness = (color: readonly number[]): number =>
	0.2126 * (color[0] as number) + 0.7152 * (color[1] as number) + 0.0722 * (color[2] as number);

/** The mean absolute channel difference of two colors, in levels of 255. */
function apart(a: readonly number[], b: readonly number[]): number {
	return (
		(Math.abs((a[0] as number) - (b[0] as number)) +
			Math.abs((a[1] as number) - (b[1] as number)) +
			Math.abs((a[2] as number) - (b[2] as number))) /
		3
	);
}

async function draw(page: Page, gpu: string, query: string): Promise<Frame> {
	await page.goto(`local-fog.html?gpu=${gpu}&${query}`);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return frame;
}

const at = (
	frame: Frame,
	area: { rows: readonly [number, number]; columns: readonly [number, number] },
) => block(frame, area.rows, area.columns);

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const variant of [
		{ name: 'inside and outside', run: insideOutside },
		{ name: 'color', run: colorOf },
		{ name: 'depth', run: depth },
		{ name: 'shadow and light', run: shadowAndLight },
		{ name: 'soft edge and noise', run: softAndNoise },
		{ name: 'low and off', run: lowAndOff },
	])
		test(`a local fog volume's ${variant.name} on ${gpu}`, async ({ page }) => {
			test.setTimeout(8 * PAGE_MS);
			await variant.run(page, gpu);
		});

async function insideOutside(page: Page, gpu: string): Promise<void> {
	const off = await draw(page, gpu, 'volumes=off');
	test.skip(
		gpu === 'webgl2' && !off.hdr,
		'this WebGL2 device has no HDR target and draws no volumetric fog',
	);
	const on = await draw(page, gpu, 'volumes=on');
	const insideOn = at(on, CENTER);
	const insideOff = at(off, CENTER);
	const outsideOn = at(on, OUTSIDE);
	const outsideOff = at(off, OUTSIDE);
	console.log(
		`LOCALFOG ${gpu} inside on ${insideOn.map((v) => v.toFixed(1))} off ${insideOff.map((v) => v.toFixed(1))}; outside on ${outsideOn.map((v) => v.toFixed(1))} off ${outsideOff.map((v) => v.toFixed(1))}`,
	);
	expect(brightness(insideOn), 'the volume lights inside its box').toBeGreaterThan(5);
	expect(apart(insideOn, insideOff), 'the volume changes the fog inside').toBeGreaterThan(5);
	expect(apart(outsideOn, outsideOff), 'the volume leaves the air outside unchanged').toBeLessThan(
		1.5,
	);
	expect(brightness(outsideOn), 'the air outside stays clear').toBeLessThan(1.5);
	const empty = await draw(page, gpu, 'volumes=on&density=0');
	console.log(`LOCALFOG ${gpu} density 0 inside ${at(empty, CENTER).map((v) => v.toFixed(1))}`);
	expect(brightness(at(empty, CENTER)), 'zero density draws no mist').toBeLessThan(1.5);
}

async function colorOf(page: Page, gpu: string): Promise<void> {
	const white = await draw(page, gpu, 'volumes=on');
	test.skip(
		gpu === 'webgl2' && !white.hdr,
		'this WebGL2 device has no HDR target and draws no volumetric fog',
	);
	const tinted = await draw(page, gpu, `volumes=on&color=${encodeURIComponent('#ff6040')}`);
	const plain = at(white, CENTER);
	const colored = at(tinted, CENTER);
	console.log(
		`LOCALFOG ${gpu} color white ${plain.map((v) => v.toFixed(1))} tinted ${colored.map((v) => v.toFixed(1))}`,
	);
	expect(
		Math.abs((plain[0] as number) - (plain[2] as number)),
		'white mist is neutral',
	).toBeLessThan(4);
	expect(
		(colored[0] as number) - (colored[2] as number),
		'the mist takes the volume color',
	).toBeGreaterThan(6);
}

async function depth(page: Page, gpu: string): Promise<void> {
	const frontOff = await draw(page, gpu, 'volumes=off&wall=front');
	test.skip(
		gpu === 'webgl2' && !frontOff.hdr,
		'this WebGL2 device has no HDR target and draws no volumetric fog',
	);
	const frontOn = await draw(page, gpu, 'volumes=on&wall=front');
	const hidden = at(frontOn, CENTER);
	const hiddenOff = at(frontOff, CENTER);
	const behindOff = await draw(page, gpu, 'volumes=off&wall=behind');
	const behindOn = await draw(page, gpu, 'volumes=on&wall=behind');
	const shown = at(behindOn, CENTER);
	const shownOff = at(behindOff, CENTER);
	console.log(
		`LOCALFOG ${gpu} wall front on ${hidden.map((v) => v.toFixed(1))} off ${hiddenOff.map((v) => v.toFixed(1))}; behind on ${shown.map((v) => v.toFixed(1))} off ${shownOff.map((v) => v.toFixed(1))}`,
	);
	expect(apart(hidden, hiddenOff), 'a wall in front hides the volume').toBeLessThan(1.5);
	expect(brightness(shown), 'a volume in front of a wall lights the view').toBeGreaterThan(5);
	expect(apart(shown, shownOff), 'the volume shows over the wall behind it').toBeGreaterThan(5);
}

async function shadowAndLight(page: Page, gpu: string): Promise<void> {
	const unlit = await draw(page, gpu, 'volumes=off&shadow=1');
	test.skip(
		gpu === 'webgl2' && !unlit.hdr,
		'this WebGL2 device has no HDR target and draws no volumetric fog',
	);
	const shaded = await draw(page, gpu, 'volumes=on&shadow=1');
	const left = at(shaded, LEFT);
	const right = at(shaded, RIGHT);
	console.log(
		`LOCALFOG ${gpu} shadow left ${left.map((v) => v.toFixed(1))} right ${right.map((v) => v.toFixed(1))}`,
	);
	expect(brightness(left), 'the sunlit half of the volume glows').toBeGreaterThan(6);
	expect(
		brightness(left) - brightness(right),
		'the shadow darkens the other half of the volume',
	).toBeGreaterThan(3);
	// A volume with no light scatters nothing.
	const darkOff = await draw(page, gpu, 'volumes=off&light=off');
	const darkOn = await draw(page, gpu, 'volumes=on&light=off');
	const dark = at(darkOn, CENTER);
	const darkControl = at(darkOff, CENTER);
	console.log(
		`LOCALFOG ${gpu} light off on ${dark.map((v) => v.toFixed(1))} off ${darkControl.map((v) => v.toFixed(1))}`,
	);
	expect(brightness(dark), 'an unlit volume scatters nothing').toBeLessThan(1.5);
	expect(apart(dark, darkControl), 'the unlit volume leaves the frame black').toBeLessThan(1.5);
}

function edgeProfile(frame: Frame): number[] {
	const values: number[] = [];
	for (let left = 170; left <= 450; left += 10)
		values.push(brightness(block(frame, [170, 190], [left, left + 10])));
	return values;
}

/** The largest step between adjacent columns as a share of the profile's peak. */
function edgeSharpness(profile: readonly number[]): number {
	const peak = Math.max(...profile);
	let step = 0;
	for (let k = 1; k < profile.length; k++)
		step = Math.max(step, Math.abs((profile[k] as number) - (profile[k - 1] as number)));
	return step / Math.max(peak, 1);
}

async function softAndNoise(page: Page, gpu: string): Promise<void> {
	const softOff = await draw(page, gpu, 'volumes=off&softness=6&slices=32');
	test.skip(
		gpu === 'webgl2' && !softOff.hdr,
		'this WebGL2 device has no HDR target and draws no volumetric fog',
	);
	const soft = await draw(page, gpu, 'volumes=on&softness=6&slices=32');
	const hard = await draw(page, gpu, 'volumes=on&softness=0&slices=32');
	const profile = edgeProfile(soft);
	const hardProfile = edgeProfile(hard);
	const sharp = edgeSharpness(profile);
	const hardSharp = edgeSharpness(hardProfile);
	console.log(
		`LOCALFOG ${gpu} soft profile ${profile.map((v) => v.toFixed(1)).join(' ')} (sharp ${sharp.toFixed(3)}); hard profile ${hardProfile.map((v) => v.toFixed(1)).join(' ')} (sharp ${hardSharp.toFixed(3)})`,
	);
	expect(Math.max(...profile), 'the soft volume still lights its middle').toBeGreaterThan(5);
	expect(sharp, 'a soft edge rises less sharply between columns than a hard edge').toBeLessThan(
		hardSharp * 0.75,
	);
	// The noise field changes the brightness and varies across the box; an even
	// volume or a uniform multiplier would give a ratio spread of 0.
	const even = await draw(page, gpu, 'volumes=on&noise=0');
	const noisy = await draw(page, gpu, 'volumes=on&noise=1');
	const places: [number, number][] = [];
	// Inside the box's flat interior, away from its soft edges.
	for (let left = 290; left < 350; left += 20)
		for (let top = 162; top < 198; top += 12) places.push([left, top]);
	const samples: [number[], number[]][] = places.map(([left, top]) => [
		block(even, [top, top + 12], [left, left + 20]),
		block(noisy, [top, top + 12], [left, left + 20]),
	]);
	const spread = (index: 0 | 1) => {
		const values = samples.map((pair) => brightness(pair[index]));
		const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
		return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
	};
	const evenSpread = spread(0);
	const noisySpread = spread(1);
	const change =
		samples.reduce((sum, [a, b]) => sum + Math.abs(brightness(a) - brightness(b)), 0) /
		samples.length;
	const ratios = samples.map(([a, b]) => brightness(b) / Math.max(brightness(a), 1));
	const ratioMean = ratios.reduce((sum, v) => sum + v, 0) / ratios.length;
	const ratioSpread = Math.sqrt(
		ratios.reduce((sum, v) => sum + (v - ratioMean) ** 2, 0) / ratios.length,
	);
	console.log(
		`LOCALFOG ${gpu} noise even spread ${evenSpread.toFixed(2)} noisy spread ${noisySpread.toFixed(2)} change ${change.toFixed(2)} ratio spread ${ratioSpread.toFixed(4)}`,
	);
	expect(change, 'the noise field changes the mist brightness').toBeGreaterThan(0.5);
	expect(ratioSpread, 'the noise field varies across the mist').toBeGreaterThan(0.02);
	// Move the box while the camera stays: the noise field moves with the box, so the noisy-to-even
	// ratio at the same screen points changes. Noise that sampled the camera-relative position
	// instead of the box would leave the pattern where it was.
	const shiftedEven = await draw(page, gpu, 'volumes=on&noise=0&shift=1');
	const shiftedNoisy = await draw(page, gpu, 'volumes=on&noise=1&shift=1');
	const shiftedRatios = places.map(([left, top]) => {
		const evenColor = block(shiftedEven, [top, top + 12], [left, left + 20]);
		const noisyColor = block(shiftedNoisy, [top, top + 12], [left, left + 20]);
		return brightness(noisyColor) / Math.max(brightness(evenColor), 1);
	});
	const anchorChange =
		shiftedRatios.reduce((sum, value, index) => sum + Math.abs(value - (ratios[index] ?? 0)), 0) /
		shiftedRatios.length;
	console.log(`LOCALFOG ${gpu} noise box shift ratio change ${anchorChange.toFixed(4)}`);
	expect(anchorChange, 'the noise field moves with the box, not with the camera').toBeGreaterThan(
		0.005,
	);
}

async function lowAndOff(page: Page, gpu: string): Promise<void> {
	const low = await draw(page, gpu, 'volumes=on&slices=0');
	test.skip(
		gpu === 'webgl2' && !low.hdr,
		'this WebGL2 device has no HDR target and draws no volumetric fog',
	);
	const lowOff = await draw(page, gpu, 'volumes=off&slices=0');
	console.log(
		`LOCALFOG ${gpu} slices 0 on ${at(low, CENTER).map((v) => v.toFixed(1))} off ${at(lowOff, CENTER).map((v) => v.toFixed(1))}`,
	);
	expect(brightness(at(low, CENTER)), 'Low draws no local fog volume').toBeLessThan(1.5);
	expect(apart(at(low, CENTER), at(lowOff, CENTER)), 'Low leaves the frame clear').toBeLessThan(
		1.5,
	);
	const off = await draw(page, gpu, 'volumes=on&volumetric=off');
	console.log(`LOCALFOG ${gpu} volumetric off inside ${at(off, CENTER).map((v) => v.toFixed(1))}`);
	expect(brightness(at(off, CENTER)), 'volumetric off draws no local fog volume').toBeLessThan(1.5);
}
