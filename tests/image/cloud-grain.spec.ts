// How close the settled volumetric clouds come to a reference, on WebGPU and WebGL2: the sky of a
// report of grain at the soft edges of distant clouds (tests/pages/cloud-grain.ts), drawn three
// ways at 640 x 360. The tier's own clouds settle at 32 steps. A development build's
// ?cloud-reference draws the reference march: 256 steps averaged over 256 frames, each frame's ray
// through another place in the pixel, at the noise's full detail. The same sky without clouds marks
// where the clouds stand. The checks, over the band from 3 to 20 degrees above the horizon:
//
// - the root mean square difference from the reference, in 8-bit levels, is under the kind's limit;
// - the fine detail at the clouds' soft edges is at most 1.5 times that of the open sky, or at
//   most 5% above the reference's own ratio where the reference's is higher;
// - the fine detail at the soft edges is at most 5% above the reference's;
// - the grain's correlation two pixels down is within its kind's bound of its correlation two
//   pixels across, so no pattern runs in columns;
// - just after the camera turns and stops, the clouds differ from the settled view by less than
//   their kind's turn limit, and their fine detail at the soft edges is at most 1.5 times the
//   reference's, so a turn leaves no trail and no crawling grain. The sweep stops where it started;
// - just after the clouds drift at the default cloud speed under the still camera, forward, back
//   and forward to where they started, they differ from the settled view by less than their kind's
//   drift limit, and their fine detail at the soft edges is at most DRIFT_DETAIL times the
//   reference's, so the drift leaves no smear, no lag and no grain;
// - at half the render scale, the settled clouds differ from the reference by less than their
//   kind's half-scale limit, and just after the turn or the drift by less than its turn limit at
//   half the scale. The final pass scales that picture up, which softens it, so the first limit is
//   wider. WebGL2 draws a smaller frame into the last rows of its targets, and a march that took
//   the first rows would show other clouds there.
//
// Fine detail is each pixel's luminance less the mean of its 3 x 3 neighbourhood. Grain is the
// picture's fine detail less the reference's: what the march adds to the clouds. The clouds' own
// edges run along the horizon, so the reference's own fine detail correlates far more across than
// down, and the correlation check reads the grain alone. A soft edge is a pixel where the
// reference's clouds change the clear sky by 5% to 50% of their largest change, and open sky a pixel
// where they change it by less than half a level. Every figure prints for the grain, the picture
// and the reference. Each check runs for the flat keys' clouds and again for the sketch's layered
// clouds, which march their own layers through the same history and seed. Each picture goes to
// test-results/cloud-grain. The reference takes minutes, so the spec runs only with the clouds'
// cost switch set, as the cost spec does, on a computer with a GPU of its own:
// NULL3D_CLOUD_COST=1 bun run test:browser -- cloud-grain.spec.ts --workers=1.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { encodePng } from '../../packages/cli/src/png.js';
import { pageResult } from '../lib/page-result.ts';

test.skip(!process.env.NULL3D_CLOUD_COST, 'set NULL3D_CLOUD_COST to measure the settled clouds');

const WIDTH = 640;
const HEIGHT = 360;
/** The longest that one page may take, for the reference's 256 frames of its long march. */
const PAGE_MS = 300_000;
/** The view's middle and its height in degrees, as the sketch sets them. */
const PITCH = 11.5;
const FOV = 22;
/** The band of the sky that the checks cover, in degrees above the horizon. */
const BAND = [3, 20] as const;
/**
 * The frames that the camera turns for before it holds. The sketch's sweep jumps to one side, then
 * passes the start of the turn every 60 frames, so it holds at the view that it started from.
 */
const TURN_FRAMES = 150;
/**
 * The frames that the clouds drift for after the turn, at the default cloud speed. The sketch's
 * drift runs forward for a quarter of them, back for half and forward again, so it stops where it
 * started, and the settled view and the reference hold the same clouds.
 */
const DRIFT_FRAMES = 240;
/** The sky time that each frame of the drift adds, in frames of 60 per second. */
const DRIFT_RATE = 1;
/** The most fine detail at the soft edges just after the drift, as a share of the reference's. */
const DRIFT_DETAIL = 1.1;

interface Frame {
	error?: string;
	settled: boolean;
	width: number;
	height: number;
	pixels: string;
	turned?: string;
	drifted?: string;
}

/** Each pixel's red, green and blue in 8-bit levels, and its luminance. */
interface Image {
	rgb: Float32Array;
	luminance: Float32Array;
}

const OUT = join(import.meta.dirname, '../../test-results/cloud-grain');

/**
 * The page's settled frame, and the frames just after its turn and its drift when `switches` asks
 * for them.
 */
async function draw(
	page: Page,
	gpu: string,
	switches: string,
	name: string,
): Promise<{ settled: Image; turned?: Image; drifted?: Image }> {
	await page.goto(
		`/tests/pages/cloud-grain.html?gpu=${gpu}&target-fps=1&width=${WIDTH}&height=${HEIGHT}${switches}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	expect(frame.settled).toBe(true);
	expect([frame.width, frame.height]).toEqual([WIDTH, HEIGHT]);
	return {
		settled: decode(frame.pixels, gpu, name),
		turned: frame.turned === undefined ? undefined : decode(frame.turned, gpu, `${name}-turned`),
		drifted:
			frame.drifted === undefined ? undefined : decode(frame.drifted, gpu, `${name}-drifted`),
	};
}

/** The image of a capture's pixels in base64, which it also writes to the results folder. */
function decode(base64: string, gpu: string, name: string): Image {
	const pixels = new Uint8Array(Buffer.from(base64, 'base64'));
	mkdirSync(OUT, { recursive: true });
	writeFileSync(
		join(OUT, `${gpu}-${name}.png`),
		encodePng({ width: WIDTH, height: HEIGHT, data: pixels }),
	);
	const rgb = new Float32Array(WIDTH * HEIGHT * 3);
	const luminance = new Float32Array(WIDTH * HEIGHT);
	for (let p = 0; p < WIDTH * HEIGHT; p++) {
		const [r, g, b] = [pixels[p * 4] ?? 0, pixels[p * 4 + 1] ?? 0, pixels[p * 4 + 2] ?? 0];
		rgb.set([r, g, b], p * 3);
		luminance[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	}
	return { rgb, luminance };
}

/** True for a row whose middle stands within the band, for the sketch's camera. */
function inBand(row: number): boolean {
	const half = Math.tan((FOV * Math.PI) / 360);
	const up = (1 - (2 * (row + 0.5)) / HEIGHT) * half;
	const degrees = PITCH + (Math.atan(up) * 180) / Math.PI;
	return degrees >= BAND[0] && degrees <= BAND[1];
}

/** Each pixel's luminance less the mean of its 3 x 3 neighbourhood; 0 on the image's border. */
function fineDetail(luminance: Float32Array): Float32Array {
	const detail = new Float32Array(luminance.length);
	for (let y = 1; y < HEIGHT - 1; y++)
		for (let x = 1; x < WIDTH - 1; x++) {
			let sum = 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) sum += luminance[(y + dy) * WIDTH + x + dx] ?? 0;
			detail[y * WIDTH + x] = (luminance[y * WIDTH + x] ?? 0) - sum / 9;
		}
	return detail;
}

/** The root mean square of `values` over the pixels of `mask`. */
function rms(values: Float32Array, mask: Uint8Array): number {
	let sum = 0;
	let count = 0;
	for (let p = 0; p < mask.length; p++)
		if (mask[p]) {
			sum += (values[p] ?? 0) ** 2;
			count++;
		}
	return Math.sqrt(sum / Math.max(count, 1));
}

/** The correlation of `values` with itself `dx` and `dy` pixels on, over pairs inside `mask`. */
function lagCorrelation(values: Float32Array, mask: Uint8Array, dx: number, dy: number): number {
	let product = 0;
	let first = 0;
	let second = 0;
	for (let y = 0; y + dy < HEIGHT; y++)
		for (let x = 0; x + dx < WIDTH; x++) {
			const a = y * WIDTH + x;
			const b = (y + dy) * WIDTH + x + dx;
			if (!mask[a] || !mask[b]) continue;
			product += (values[a] ?? 0) * (values[b] ?? 0);
			first += (values[a] ?? 0) ** 2;
			second += (values[b] ?? 0) ** 2;
		}
	return product / Math.sqrt(Math.max(first * second, 1e-12));
}

/** The masks of the band's soft cloud edges and of its open sky, from the reference and the clear sky. */
function regions(reference: Image, clear: Image): { edges: Uint8Array; open: Uint8Array } {
	const change = new Float32Array(WIDTH * HEIGHT);
	const band: number[] = [];
	for (let y = 1; y < HEIGHT - 1; y++) {
		if (!inBand(y)) continue;
		for (let x = 1; x < WIDTH - 1; x++) {
			const p = y * WIDTH + x;
			change[p] = Math.abs((reference.luminance[p] ?? 0) - (clear.luminance[p] ?? 0));
			band.push(p);
		}
	}
	const sorted = band.map((p) => change[p] ?? 0).sort((a, b) => a - b);
	const largest = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
	const edges = new Uint8Array(WIDTH * HEIGHT);
	const open = new Uint8Array(WIDTH * HEIGHT);
	for (const p of band) {
		const c = change[p] ?? 0;
		if (c > 0.05 * largest && c < 0.5 * largest) edges[p] = 1;
		else if (c < 0.5) open[p] = 1;
	}
	return { edges, open };
}

/** The band's root mean square difference between two images, over every channel, in levels. */
function bandDifference(a: Image, b: Image): number {
	let sum = 0;
	let count = 0;
	for (let y = 0; y < HEIGHT; y++) {
		if (!inBand(y)) continue;
		for (let k = y * WIDTH * 3; k < (y + 1) * WIDTH * 3; k++) {
			sum += ((a.rgb[k] ?? 0) - (b.rgb[k] ?? 0)) ** 2;
			count++;
		}
	}
	return Math.sqrt(sum / count);
}

/** The mean difference of two images over every pixel and channel, in levels. */
function frameDifference(a: Image, b: Image): number {
	let sum = 0;
	for (let k = 0; k < a.rgb.length; k++) sum += ((a.rgb[k] ?? 0) - (b.rgb[k] ?? 0)) ** 2;
	return Math.sqrt(sum / a.rgb.length);
}

/**
 * The sketch's two kinds of clouds, the flat keys' slab and its layers with `?layered`, with the
 * most that each may differ, in levels: just after a turn from its settled view, and at half the
 * render scale from the reference and, just after a turn, from its own settled view. The layered
 * sky's horizon holds streaks of cirrus a pixel or two tall. A pixel just after a turn holds one march
 * through its middle, which meets a grazing plane at one place far along the view, so it holds more
 * of that streak's noise, and a picture at half the scale cannot hold the streaks at all. Their difference there
 * has no bias.
 */
const KINDS = [
	{
		name: '',
		switch: '',
		label: 'clouds',
		settled: 2,
		correlation: 0.05,
		ratio: 1.05,
		turn: 2,
		halfScale: 4,
		halfTurn: 2,
		drift: 1,
		halfDrift: 2,
	},
	{
		name: 'layered-',
		switch: '&layered',
		label: 'layered clouds',
		// The layered march holds every start still, so its settled picture is one deterministic
		// march where the flat keys average many starts into their history. Against the reference's
		// several times finer march it therefore differs by more than the flat keys may, while its
		// soft edges carry the reference's own fine detail.
		// The sketch's layered clouds boil. While they do, each pixel keeps its newest march alone,
		// and the blocks of a round hold marches of up to sixteen frames. Which frame a capture lands
		// on may therefore move these figures. The edge detail below stays strict, where the
		// picture's quality actually shows.
		settled: 4,
		// The deterministic march's small residual runs along the horizon, along its steps, where
		// the flat keys' dither leaves it directionless. It stays under two levels and no longer
		// reads as grain; the bound only keeps it from growing into columns.
		// The march is past this bound today (.dev/gaps.md).
		correlation: 0.15,
		// The ratio divides by the open sky's own fine detail, which moves a few percent between
		// runs; the layered kind keeps a little more room than the flat keys for that.
		ratio: 1.1,
		turn: 4,
		// At half the render scale the final pass scales the tier up, and the reference, several
		// times finer, stays sharp, so the two differ by more than the flat keys' softened slab.
		halfScale: 9,
		// The outlines of the clouds are hard. In motion a pixel holds one march, so an outline has
		// steps where the settled average is smooth, and a pixel at half the scale is twice as wide.
		// The clouds stand in the same places and leave no trail (D-585).
		halfTurn: 6,
		drift: 3.5,
		halfDrift: 6.5,
	},
] as const;

for (const kind of KINDS)
	for (const gpu of ['webgpu', 'webgl2'] as const) {
		test(`cloud-grain: the settled ${kind.label} match the reference on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS * 4);
			const moves = `&turn=${TURN_FRAMES}&drift=${DRIFT_FRAMES}&drift-rate=${DRIFT_RATE}`;
			const at = (switches: string, name: string) =>
				draw(page, gpu, `${kind.switch}${switches}`, `${kind.name}${name}`);
			const { settled: tier, turned, drifted } = await at(moves, 'tier');
			const half = await at(`${moves}&scale=0.5`, 'half');
			const reference = (await at('&cloud-reference', 'reference')).settled;
			const clear = (await at('&clouds=off', 'clear')).settled;
			if (!turned || !drifted)
				throw new Error('the page returned no frame after its turn or drift');
			const { edges, open } = regions(reference, clear);
			const detail = fineDetail(tier.luminance);
			const referenceDetail = fineDetail(reference.luminance);
			const grain = detail.map((value, p) => value - (referenceDetail[p] ?? 0));
			const difference = bandDifference(tier, reference);
			const ratio = (values: Float32Array) => rms(values, edges) / rms(values, open);
			const lags = (values: Float32Array) =>
				[lagCorrelation(values, edges, 0, 2), lagCorrelation(values, edges, 2, 0)] as const;
			const [down, across] = lags(grain);
			const figures = (name: string, values: Float32Array) => {
				const [d, a] = lags(values);
				return `${name}: edges ${rms(values, edges).toFixed(3)} and open sky ${rms(values, open).toFixed(3)} levels, ${ratio(values).toFixed(3)}x, correlation two pixels down ${d.toFixed(3)} and across ${a.toFixed(3)}`;
			};
			const count = (mask: Uint8Array) => mask.reduce((sum, on) => sum + on, 0);
			console.log(
				`CLOUDGRAIN ${kind.name}${gpu}: difference ${difference.toFixed(3)} levels, ${count(edges)} edge and ${count(open)} open pixels`,
			);
			console.log(`CLOUDGRAIN ${kind.name}${gpu} ${figures('grain', grain)}`);
			console.log(`CLOUDGRAIN ${kind.name}${gpu} ${figures('fine detail', detail)}`);
			console.log(
				`CLOUDGRAIN ${kind.name}${gpu} ${figures("reference's fine detail", referenceDetail)}`,
			);
			const trail = bandDifference(turned, tier);
			const turnedDetail = fineDetail(turned.luminance);
			console.log(
				`CLOUDGRAIN ${kind.name}${gpu} just after a turn: difference from the settled view ${trail.toFixed(3)} levels; ${figures('fine detail', turnedDetail)}`,
			);
			const driftTrail = bandDifference(drifted, tier);
			const driftDifference = bandDifference(drifted, reference);
			const driftedDetail = fineDetail(drifted.luminance);
			const driftGrain = driftedDetail.map((value, p) => value - (referenceDetail[p] ?? 0));
			console.log(
				`CLOUDGRAIN ${kind.name}${gpu} just after a drift: difference from the settled view ${driftTrail.toFixed(3)} and from the reference ${driftDifference.toFixed(3)} levels; ${figures('fine detail', driftedDetail)}; ${figures('grain', driftGrain)}`,
			);
			expect(count(edges)).toBeGreaterThan(1000);
			expect(count(open)).toBeGreaterThan(1000);
			expect(difference).toBeLessThan(kind.settled);
			expect(ratio(detail)).toBeLessThanOrEqual(Math.max(1.5, ratio(referenceDetail) * kind.ratio));
			expect(rms(detail, edges)).toBeLessThanOrEqual(rms(referenceDetail, edges) * 1.05);
			expect(Math.abs(down - across)).toBeLessThanOrEqual(kind.correlation);
			if (!half.turned)
				throw new Error('the page at half the scale returned no frame after its turn');
			if (!half.drifted)
				throw new Error('the page at half the scale returned no frame after its drift');
			const halfDifference = bandDifference(half.settled, reference);
			const halfTrail = bandDifference(half.turned, half.settled);
			const halfDriftTrail = bandDifference(half.drifted, half.settled);
			console.log(
				`CLOUDGRAIN ${kind.name}${gpu} at half the render scale: difference ${halfDifference.toFixed(3)} levels; just after a turn, ${halfTrail.toFixed(3)} levels from the settled view; just after a drift, ${halfDriftTrail.toFixed(3)}`,
			);
			expect(trail).toBeLessThan(kind.turn);
			expect(rms(turnedDetail, edges)).toBeLessThanOrEqual(rms(referenceDetail, edges) * 1.5);
			expect(halfDifference).toBeLessThan(kind.halfScale);
			expect(halfTrail).toBeLessThan(kind.halfTurn);
			expect(driftTrail).toBeLessThan(kind.drift);
			expect(rms(driftedDetail, edges)).toBeLessThanOrEqual(
				rms(referenceDetail, edges) * DRIFT_DETAIL,
			);
			expect(halfDriftTrail).toBeLessThan(kind.halfDrift);
		});
	}

// The sea view has no band of open sky to weigh the grain against: the deck fills most of the
// frame. Its look is checked over the whole frame instead, so the view from above a drifting deck
// is looked at as well as timed.
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`cloud-grain: a drifting sea of layered clouds returns to its settled view on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 4);
		const moves = `&turn=${TURN_FRAMES}&drift=${DRIFT_FRAMES}&drift-rate=${DRIFT_RATE}`;
		const at = (switches: string, name: string) =>
			draw(page, gpu, `&sea${switches}`, `sea-${name}`);
		const { settled: tier, drifted } = await at(moves, 'tier');
		if (!drifted) throw new Error('the page returned no frame after its drift');
		const difference = frameDifference(drifted, tier);
		console.log(
			`CLOUDGRAIN sea-${gpu} just after a drift: ${difference.toFixed(3)} levels from the settled view`,
		);
		// The cirrus near the horizon holds this just past the limit on WebGPU (.dev/gaps.md).
		expect(difference).toBeLessThan(2);
	});
