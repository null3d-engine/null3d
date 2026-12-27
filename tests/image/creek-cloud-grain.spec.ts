// How close Creek's own sea of cloud comes to a reference, on WebGPU and WebGL2, at High
// (tests/pages/creek-clouds.html). Each view is drawn three ways at 1280 x 720, with the clouds
// held at one time so that frames differ only in their march. The march that the preset draws is
// one frame. The reference (`cloud-reference`) marches steps a share of the preset's long, with a
// new start within its first step and a new place in the pixel each frame, and the page averages
// REFERENCE_FRAMES of its frames. The same view without the cloud marks where the cloud stands,
// and a second frame of it, a little later, marks the pixels that move on their own, such as the
// leaves and the falls, which the checks leave out. The checks, over the cloud's pixels:
//
// - the root mean square difference from the reference, in 8-bit levels, is under 2;
// - the fine detail at the cloud's soft edges is at most 1.8 times the reference's in
//   the far view, and 1.5 times in the others.
//
// One more view, close to a fall's foot, checks that no square of it draws much darker than the
// reference.
//
// The far view's limit is higher because its towers stand hundreds of meters away, where a preset's
// steps are longer than a tower's top is wide. .dev/implementation-notes.md gives the reason in full.
// The engine's own clouds follow the stricter rule of D-466.
//
// Fine detail is each pixel's luminance less the mean of its 3 x 3 neighbourhood. Grain is the
// picture's fine detail less the reference's: what the march adds to the cloud. A cloud pixel is one
// where the reference differs from the view without the cloud by half a level or more, and a soft
// edge one where it differs by 5% to 50% of the view's largest difference. Every figure prints, and
// the pictures go to test-results/creek-cloud-grain. The reference takes a while on a busy computer,
// so the spec runs only with the clouds' cost switch set, on a computer with a GPU of its own:
// NULL3D_CLOUD_COST=1 bun run test:browser -- creek-cloud-grain.spec.ts --workers=1.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { encodePng } from '../../packages/cli/src/png.js';
import { pageResult } from '../lib/page-result.ts';

test.skip(!process.env.NULL3D_CLOUD_COST, "set NULL3D_CLOUD_COST to measure Creek's clouds");

const WIDTH = 1280;
const HEIGHT = 720;
/** The longest that one page may take, for the scene's start and the reference's frames. */
const PAGE_MS = 300_000;
/** The frames that the reference averages. */
const REFERENCE_FRAMES = 128;
/** The frames between the two pictures without the cloud. */
const LATER_FRAMES = 120;
/**
 * The switches of a picture with the cloud and of one without it. The automatic exposure stays off in
 * both: it goes on settling between one picture and the next, and that would count as a difference.
 */
const SEEN = '&without=exposure';
const CLEAR = `${SEEN},clouds`;
/** The sketch time that holds the clouds still. */
const CLOCK = 8;
/**
 * The views, as the camera's place and the point it looks at: the far sea and its towers past the
 * horizon, where the grain stood, and the cliff from the route's opening pose, with the walls
 * sinking into the cloud, the mist at their foot and the falls. `detail` is how many times the
 * reference's fine detail the view's soft edges may hold.
 */
const VIEWS = {
	far: { camera: '-20,6,-45,-279,-5,-577', detail: 1.8 },
	opening: { camera: '22.2,15.2,45.9,7.7,0.2,16', detail: 1.5 },
} as const;

interface Frame {
	error?: string;
	drawn: boolean;
	width: number;
	height: number;
	pixels: string;
	again?: string;
}

/** Each pixel's red, green and blue in levels of 255, and its luminance. */
interface Image {
	rgb: Float32Array;
	luminance: Float32Array;
}

const OUT = join(import.meta.dirname, '../../test-results/creek-cloud-grain');

/** The image of a capture's levels, which it also writes to the results folder. */
function image(levels: Float32Array | Uint8Array, name: string): Image {
	mkdirSync(OUT, { recursive: true });
	const bytes = Uint8Array.from(levels, (value) => Math.round(value));
	writeFileSync(join(OUT, `${name}.png`), encodePng({ width: WIDTH, height: HEIGHT, data: bytes }));
	const rgb = new Float32Array(WIDTH * HEIGHT * 3);
	const luminance = new Float32Array(WIDTH * HEIGHT);
	for (let p = 0; p < WIDTH * HEIGHT; p++) {
		const [r, g, b] = [levels[p * 4] ?? 0, levels[p * 4 + 1] ?? 0, levels[p * 4 + 2] ?? 0];
		rgb.set([r, g, b], p * 3);
		luminance[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	}
	return { rgb, luminance };
}

/**
 * The page's averaged frame and its later frame, when `switches` asks for one. `clock` holds the
 * clouds at that time. A held frame runs the sketch at one fixed time with no frame loop, so the
 * scene around the clouds stands still.
 */
async function draw(
	page: Page,
	gpu: string,
	switches: string,
	name: string,
	clock: number = CLOCK,
	hold = false,
): Promise<{ frame: Image; later?: Image }> {
	const held = `&cloud-clock=${clock}${hold ? '&hold=1&wait=0' : ''}`;
	await page.goto(
		`/tests/pages/creek-clouds.html?gpu=${gpu}&preset=high&render-scale=1&still-route&width=${WIDTH}&height=${HEIGHT}${held}${switches}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	expect(frame.drawn).toBe(true);
	expect([frame.width, frame.height]).toEqual([WIDTH, HEIGHT]);
	const levels = new Float32Array(new Uint8Array(Buffer.from(frame.pixels, 'base64')).buffer);
	return {
		frame: image(levels, name),
		later:
			frame.again === undefined
				? undefined
				: image(new Uint8Array(Buffer.from(frame.again, 'base64')), `${name}-later`),
	};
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

/** The number of pixels in a mask. */
const count = (mask: Uint8Array) => mask.reduce((sum, on) => sum + on, 0);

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

/** The pixels more than `reach` pixels, across or down, from every pixel where `holds` is true. */
function clearOf(holds: (p: number) => boolean, reach: number): Uint8Array {
	const far = new Uint8Array(WIDTH * HEIGHT).fill(1);
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			if (!holds(y * WIDTH + x)) continue;
			for (let v = Math.max(y - reach, 0); v <= Math.min(y + reach, HEIGHT - 1); v++)
				far.fill(
					0,
					v * WIDTH + Math.max(x - reach, 0),
					v * WIDTH + Math.min(x + reach, WIDTH - 1) + 1,
				);
		}
	return far;
}

/** The pixels away from everything that moves on its own between two frames. */
function still(first: Image, second: Image): Uint8Array {
	return clearOf((p) => Math.abs((first.luminance[p] ?? 0) - (second.luminance[p] ?? 0)) > 1, 3);
}

/** The masks of the cloud's pixels and of its soft edges, from the reference and the clear view. */
function regions(
	reference: Image,
	clear: Image,
	kept: Uint8Array,
): { cloud: Uint8Array; edges: Uint8Array } {
	const change = new Float32Array(WIDTH * HEIGHT);
	const inside: number[] = [];
	for (let y = 1; y < HEIGHT - 1; y++)
		for (let x = 1; x < WIDTH - 1; x++) {
			const p = y * WIDTH + x;
			if (!kept[p]) continue;
			change[p] = Math.abs((reference.luminance[p] ?? 0) - (clear.luminance[p] ?? 0));
			inside.push(p);
		}
	const sorted = inside.map((p) => change[p] ?? 0).sort((a, b) => a - b);
	const largest = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
	const cloud = new Uint8Array(WIDTH * HEIGHT);
	const edges = new Uint8Array(WIDTH * HEIGHT);
	for (const p of inside) {
		const c = change[p] ?? 0;
		if (c >= 0.5) cloud[p] = 1;
		if (c > 0.05 * largest && c < 0.5 * largest) edges[p] = 1;
	}
	return { cloud, edges };
}

/** The root mean square difference between two images over the pixels of `mask`, in levels. */
function difference(a: Image, b: Image, mask: Uint8Array): number {
	let sum = 0;
	let count = 0;
	for (let p = 0; p < mask.length; p++) {
		if (!mask[p]) continue;
		for (let c = 0; c < 3; c++) sum += ((a.rgb[p * 3 + c] ?? 0) - (b.rgb[p * 3 + c] ?? 0)) ** 2;
		count += 3;
	}
	return Math.sqrt(sum / Math.max(count, 1));
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const [view, { camera, detail: most }] of Object.entries(VIEWS))
		test(`creek-cloud-grain: the ${view} view's settled clouds match the reference on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS * 3);
			const name = `${gpu}-${view}`;
			const at = `&view=${camera}`;
			const tier = (await draw(page, gpu, at + SEEN, `${name}-tier`)).frame;
			const reference = (
				await draw(
					page,
					gpu,
					`${at}${SEEN}&cloud-reference&frames=${REFERENCE_FRAMES}`,
					`${name}-reference`,
				)
			).frame;
			const clear = await draw(page, gpu, `${at}${CLEAR}&again=${LATER_FRAMES}`, `${name}-clear`);
			if (!clear.later) throw new Error('the page returned no later frame');
			const { cloud, edges } = regions(reference, clear.frame, still(clear.frame, clear.later));
			const detail = fineDetail(tier.luminance);
			const referenceDetail = fineDetail(reference.luminance);
			const grain = detail.map((value, p) => value - (referenceDetail[p] ?? 0));
			const cloudDifference = difference(tier, reference, cloud);
			const ratio = rms(detail, edges) / rms(referenceDetail, edges);
			console.log(
				`CREEKGRAIN ${name}: difference ${cloudDifference.toFixed(3)} levels over ${count(cloud)} cloud pixels; at ${count(edges)} soft edge pixels, fine detail ${rms(detail, edges).toFixed(3)} against the reference's ${rms(referenceDetail, edges).toFixed(3)} (${ratio.toFixed(3)}x), grain ${rms(grain, edges).toFixed(3)}`,
			);
			expect(count(cloud)).toBeGreaterThan(20_000);
			expect(count(edges)).toBeGreaterThan(5_000);
			expect(cloudDifference).toBeLessThan(2);
			expect(ratio).toBeLessThanOrEqual(most);
		});

/** The side of the squares, in pixels, over which the falls' foot is compared with its reference. */
const BLOCK = 16;
/** The most levels by which one square of the falls' foot may draw darker than the reference. */
const DARKEST = 12;

/**
 * The mist at the foot of the east fall, close up. A ray that steps over the thin mist and stops at
 * the rock behind it leaves the rock bare, in a dark patch with a grainy rim, while the picture's
 * mean difference stays small. So this test compares small squares.
 */
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`creek-cloud-grain: the mist leaves no bare rock at the falls' foot on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 2);
		const at = `&view=30,4,27,21.5,-6,16${SEEN}`;
		const tier = (await draw(page, gpu, at, `${gpu}-foot-tier`, 1)).frame;
		const reference = (
			await draw(page, gpu, `${at}&cloud-reference&frames=32`, `${gpu}-foot-reference`, 1)
		).frame;
		let darkest = 0;
		let place = '';
		// The stream crosses the top of the view and the fall runs down its middle: both move on
		// their own.
		for (let y = BLOCK * 6; y < HEIGHT; y += BLOCK)
			for (let x = 0; x < WIDTH; x += BLOCK) {
				if (x > WIDTH * 0.28 && x < WIDTH * 0.62) continue;
				let sum = 0;
				for (let k = 0; k < BLOCK * BLOCK; k++) {
					const p = (y + Math.floor(k / BLOCK)) * WIDTH + x + (k % BLOCK);
					sum += (reference.luminance[p] ?? 0) - (tier.luminance[p] ?? 0);
				}
				const darker = sum / (BLOCK * BLOCK);
				if (darker > darkest) {
					darkest = darker;
					place = `${x}, ${y}`;
				}
			}
		console.log(`CREEKGRAIN ${gpu}-foot: the darkest square, ${darkest.toFixed(1)} at ${place}`);
		expect(darkest).toBeLessThan(DARKEST);
	});

/** The most fine detail in the view without the cloud, in levels, of a background that counts as bare. */
const BARE = 3;
/** The most times the held cloud's fine detail that the moving cloud may show at its soft edges. */
const MOVING_DETAIL = 1.3;
/**
 * The times, in seconds of the clouds' own clock, that the moving cloud is sampled at. The first two
 * lie two seconds apart, so the test checks that the clouds move between them. The others sample
 * later phases of the time-lapse: the billows swell, the two copies shear apart and the towers climb.
 */
const MOVING_CLOCKS = [10, 12, 16, 20] as const;

/**
 * The moving view: the camera and the rest of the scene stand still in a held frame, and the clouds
 * are sampled at fixed times of their own clock. Holding the frame and the cloud clock makes the
 * picture and its masks the same on every run and every machine, so the measurement has no spread
 * from wall-clock frame timing or single-frame jitter. Two of the times, two seconds apart, must
 * differ over the sea, and at every time the moving cloud's soft edges must hold little more fine
 * detail than those of the same march with the clouds held at the reference time, so the motion
 * adds no grain. Each frame's edges come from a frame without the cloud at the same clock. Only the
 * edges over bare background count: the rock has fine detail of its own, which thin mist lets
 * through.
 */
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`creek-cloud-grain: the moving clouds add no grain on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS * 4);
		const name = `${gpu}-motion`;
		const at = `&view=${VIEWS.opening.camera}`;
		const clear = await draw(page, gpu, `${at}${CLEAR}`, `${name}-clear`, CLOCK, true);
		const own = fineDetail(clear.frame.luminance);
		const bare = clearOf((p) => Math.abs(own[p] ?? 0) > BARE, 3);
		const kept = new Uint8Array(WIDTH * HEIGHT).fill(1);
		const measure = async (clock: number, tag: string) => {
			const seen = await draw(page, gpu, at + SEEN, `${name}-${tag}`, clock, true);
			const { cloud, edges } = regions(seen.frame, clear.frame, kept);
			const open = edges.map((on, p) => on & (bare[p] ?? 0));
			const detail = rms(fineDetail(seen.frame.luminance), open);
			return { frame: seen.frame, cloud, open, detail };
		};
		const held = await measure(CLOCK, 'held');
		const moving: Awaited<ReturnType<typeof measure>>[] = [];
		for (const clock of MOVING_CLOCKS) {
			const m = await measure(clock, `move-${clock}`);
			moving.push(m);
			const ratio = m.detail / held.detail;
			const n = count(m.cloud);
			console.log(
				`CREEKGRAIN ${name} at ${clock} s: the clouds stand over ${n} pixels; at ${count(m.open)} open edge pixels, fine detail ${m.detail.toFixed(3)}, ${ratio.toFixed(3)}x the held cloud's ${held.detail.toFixed(3)}`,
			);
			expect(n).toBeGreaterThan(20_000);
			expect(count(m.open)).toBeGreaterThan(20_000);
			expect(ratio).toBeLessThanOrEqual(MOVING_DETAIL);
		}
		const first = moving[0] as Awaited<ReturnType<typeof measure>>;
		const next = moving[1] as Awaited<ReturnType<typeof measure>>;
		let moved = 0;
		for (let p = 0; p < first.cloud.length; p++)
			if (first.cloud[p])
				moved += Math.abs((next.frame.luminance[p] ?? 0) - (first.frame.luminance[p] ?? 0));
		const meanMove = moved / Math.max(count(first.cloud), 1);
		console.log(
			`CREEKGRAIN ${name}: from ${MOVING_CLOCKS[0]} s to ${MOVING_CLOCKS[1]} s the clouds moved by ${meanMove.toFixed(2)} levels over ${count(first.cloud)} cloud pixels`,
		);
		expect(meanMove).toBeGreaterThan(0.1);
	});
