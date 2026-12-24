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
// - the fine detail at the cloud's soft edges is at most 1.5 times the reference's.
//
// One more view, close to a fall's foot, checks that no square of it draws much darker than the
// reference.
//
// The 1.5 bar is this work's brief. The engine's own tier follows D-466's stricter rule, at most 5%
// above the reference (1.05), and these clouds measure 1.43 on WebGPU and 1.49 on WebGL2, so they
// pass the brief's bar and not the engine's; the owner accepted that bar for this scene.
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
/** The sketch time that holds the clouds still. */
const CLOCK = 8;
/**
 * The views, as the camera's place and the point it looks at: the far sea and its towers past the
 * horizon, where the grain stood, and the cliff from the route's opening pose, with the walls
 * sinking into the cloud, the mist at their foot and the falls.
 */
const VIEWS = {
	far: '-20,6,-45,-279,-5,-577',
	opening: '22.2,15.2,45.9,7.7,0.2,16',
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
 * clouds at that time, and null lets their own clock run, as a live page shows them.
 */
async function draw(
	page: Page,
	gpu: string,
	switches: string,
	name: string,
	clock: number | null = CLOCK,
): Promise<{ frame: Image; later?: Image }> {
	const held = clock === null ? '' : `&cloud-clock=${clock}`;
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

/** The pixels that move on their own between two frames, and every pixel within `reach` of one. */
function moving(first: Image, second: Image, reach: number): Uint8Array {
	const changed = new Uint8Array(WIDTH * HEIGHT);
	for (let p = 0; p < changed.length; p++)
		if (Math.abs((first.luminance[p] ?? 0) - (second.luminance[p] ?? 0)) > 1) changed[p] = 1;
	const near = new Uint8Array(WIDTH * HEIGHT);
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			if (!changed[y * WIDTH + x]) continue;
			for (let dy = -reach; dy <= reach; dy++)
				for (let dx = -reach; dx <= reach; dx++) {
					const [u, v] = [x + dx, y + dy];
					if (u >= 0 && v >= 0 && u < WIDTH && v < HEIGHT) near[v * WIDTH + u] = 1;
				}
		}
	return near;
}

/** The masks of the cloud's pixels and of its soft edges, from the reference and the clear view. */
function regions(
	reference: Image,
	clear: Image,
	still: Uint8Array,
): { cloud: Uint8Array; edges: Uint8Array } {
	const change = new Float32Array(WIDTH * HEIGHT);
	const inside: number[] = [];
	for (let y = 1; y < HEIGHT - 1; y++)
		for (let x = 1; x < WIDTH - 1; x++) {
			const p = y * WIDTH + x;
			if (!still[p]) continue;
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
	for (const [view, camera] of Object.entries(VIEWS))
		test(`creek-cloud-grain: the ${view} view's settled clouds match the reference on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS * 3);
			const name = `${gpu}-${view}`;
			const at = `&view=${camera}`;
			const tier = (await draw(page, gpu, at, `${name}-tier`)).frame;
			const reference = (
				await draw(
					page,
					gpu,
					`${at}&cloud-reference&frames=${REFERENCE_FRAMES}`,
					`${name}-reference`,
				)
			).frame;
			const clear = await draw(
				page,
				gpu,
				`${at}&without=clouds&again=${LATER_FRAMES}`,
				`${name}-clear`,
			);
			if (!clear.later) throw new Error('the page returned no later frame');
			const still = moving(clear.frame, clear.later, 3).map((on) => 1 - on);
			const { cloud, edges } = regions(reference, clear.frame, still);
			const detail = fineDetail(tier.luminance);
			const referenceDetail = fineDetail(reference.luminance);
			const grain = detail.map((value, p) => value - (referenceDetail[p] ?? 0));
			const cloudDifference = difference(tier, reference, cloud);
			const ratio = rms(detail, edges) / rms(referenceDetail, edges);
			const count = (mask: Uint8Array) => mask.reduce((sum, on) => sum + on, 0);
			console.log(
				`CREEKGRAIN ${name}: difference ${cloudDifference.toFixed(3)} levels over ${count(cloud)} cloud pixels; at ${count(edges)} soft edge pixels, fine detail ${rms(detail, edges).toFixed(3)} against the reference's ${rms(referenceDetail, edges).toFixed(3)} (${ratio.toFixed(3)}x), grain ${rms(grain, edges).toFixed(3)}`,
			);
			expect(count(cloud)).toBeGreaterThan(20_000);
			expect(count(edges)).toBeGreaterThan(5_000);
			expect(cloudDifference).toBeLessThan(2);
			expect(ratio).toBeLessThanOrEqual(1.5);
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
		const at = '&view=30,4,27,21.5,-6,16';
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

/**
 * The moving view: the clouds run on their own clock while the camera holds, as a live page shows
 * them. The live frame's own cloud and edges come from a live page without the cloud, so the mask
 * follows where the clouds are now. Two captures a few frames apart must differ over the sea, and
 * the live edges' fine detail must stay under the frozen reference's edge detail as a scalar bound,
 * so the motion adds no grain.
 */
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`creek-cloud-grain: the moving clouds add no grain on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS * 3);
		const name = `${gpu}-motion`;
		const at = `&view=${VIEWS.opening}&wait=600&again=120`;
		const live = await draw(page, gpu, at, `${name}-tier`, null);
		const clear = await draw(page, gpu, `${at}&without=clouds`, `${name}-clear`, null);
		if (!live.later || !clear.later) throw new Error('the page returned no later frame');
		const still = moving(clear.frame, clear.later, 3).map((on) => 1 - on);
		const { cloud, edges } = regions(live.frame, clear.frame, still);
		// The frozen reference's edge detail is the bound: a scalar, since its edges lie where the
		// clouds stood at its own held time.
		const frozenClear = await draw(
			page,
			gpu,
			`&view=${VIEWS.opening}&without=clouds&again=${LATER_FRAMES}`,
			`${name}-frozen-clear`,
		);
		const reference = (
			await draw(
				page,
				gpu,
				`&view=${VIEWS.opening}&cloud-reference&frames=${REFERENCE_FRAMES}`,
				`${name}-reference`,
			)
		).frame;
		if (!frozenClear.later) throw new Error('the page returned no later frame');
		const frozenStill = moving(frozenClear.frame, frozenClear.later, 3).map((on) => 1 - on);
		const frozenRegions = regions(reference, frozenClear.frame, frozenStill);
		const bound = rms(fineDetail(reference.luminance), frozenRegions.edges);
		const ratio = rms(fineDetail(live.frame.luminance), edges) / bound;
		let moved = 0;
		let n = 0;
		for (let p = 0; p < cloud.length; p++)
			if (cloud[p]) {
				moved += Math.abs((live.later.luminance[p] ?? 0) - (live.frame.luminance[p] ?? 0));
				n += 1;
			}
		const meanMove = moved / Math.max(n, 1);
		console.log(
			`CREEKGRAIN ${name}: the clouds moved by ${meanMove.toFixed(2)} levels over ${n} live cloud pixels; the live edges' detail is ${ratio.toFixed(3)}x the frozen reference's`,
		);
		expect(n).toBeGreaterThan(20_000);
		expect(meanMove).toBeGreaterThan(0.1);
		expect(ratio).toBeLessThanOrEqual(1.5);
	});
