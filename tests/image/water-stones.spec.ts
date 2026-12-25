// How still water bends the view of things that stand in it, when the water's shape describes the bed.
// Each stripe of a pillar must show once and in order, on every GPU path. It must stand between its
// straight place and the place where light that bends at the surface puts it, so the bend is near zero
// at the waterline and never larger than the stripe's own depth asks. A ball under water that finds its
// bed in the picture's depth must also show each band once, from above and from low over the water.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import {
	BALLS,
	BED,
	EYE,
	FOV,
	PILLARS,
	STRIPE,
	TARGET,
} from '../pages/sketches/water-stone-scene.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 960;
const HEIGHT = 540;
/** How strongly water bends light. */
const BEND = 1.33;

type Point = readonly [x: number, y: number, z: number];

/** The pixels of a picture of the scene. */
async function draw(page: Page, tier: Tier, query = ''): Promise<Uint8Array> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/water-stone-sketch.ts${query}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

/** The pixel at which the camera sees a point with nothing between the two. */
function pixelOf([x, y, z]: Point): [number, number] {
	const flat = Math.hypot(TARGET[0] - EYE[0], TARGET[2] - EYE[2]);
	const fall = Math.atan2(EYE[1] - TARGET[1], flat);
	const away = EYE[2] - z;
	const down = EYE[1] - y;
	const depth = away * Math.cos(fall) + down * Math.sin(fall);
	const rise = away * Math.sin(fall) - down * Math.cos(fall);
	const scale = HEIGHT / 2 / Math.tan((FOV * Math.PI) / 360) / depth;
	return [WIDTH / 2 + (x - EYE[0]) * scale, HEIGHT / 2 - rise * scale];
}

/** The place on the water at which light from a point under it turns toward the camera. */
function throughWater(point: Point): Point {
	const [x, y, z] = point;
	if (y >= 0) return point;
	const across = Math.hypot(x - EYE[0], z - EYE[2]);
	let near = 0;
	let far = across;
	for (let step = 0; step < 50; step++) {
		const at = (near + far) / 2;
		const air = at / Math.hypot(at, EYE[1]);
		const water = (across - at) / Math.hypot(across - at, y);
		if (air < BEND * water) near = at;
		else far = at;
	}
	const share = near / across;
	return [EYE[0] + (x - EYE[0]) * share, 0, EYE[2] + (z - EYE[2]) * share];
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	test(`water bends the view of a stone by no more than its own depth asks, on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const picture = await draw(page, tier);
		const channel = (x: number, y: number, c: number) =>
			picture[(Math.round(y) * WIDTH + Math.round(x)) * 4 + c] as number;
		const wrong: string[] = [];
		for (const { x, z, width, top } of PILLARS) {
			const face = z + width / 2;
			const [fromX, fromY] = pixelOf(throughWater([x, top, face]));
			const [toX, toY] = pixelOf([x, -BED, face]);
			// Down the pillar's front face, each stripe is one run of its color.
			const runs: { red: boolean; from: number; to: number }[] = [];
			for (let y = Math.ceil(fromY) + 1; y < toY; y++) {
				const along = fromX + ((toX - fromX) * (y - fromY)) / (toY - fromY);
				const [red, green] = [channel(along, y, 0), channel(along, y, 1)];
				if (Math.max(red, green) < 100 || Math.abs(red - green) < 60) continue;
				const last = runs.at(-1);
				if (last && last.red === red > green) last.to = y;
				else runs.push({ red: red > green, from: y, to: y });
			}
			const stripes = Math.round((top + BED) / STRIPE);
			if (runs.length !== stripes)
				wrong.push(`pillar at ${x}: ${runs.length} runs of color for ${stripes} stripes`);
			// The first stripe has the color of the pillar's top, so its run may start too early.
			for (const [k, run] of runs.entries()) {
				if (k === 0 || k >= stripes) continue;
				const point: Point = [x, top - (k + 0.5) * STRIPE, face];
				const middle = (run.from + run.to) / 2;
				const straight = pixelOf(point)[1];
				const bent = pixelOf(throughWater(point))[1];
				if (middle < bent - 2.5 || middle > straight + 2.5)
					wrong.push(
						`pillar at ${x}, stripe ${k}: at row ${middle}, not from ${bent.toFixed(1)} to ${straight.toFixed(1)}`,
					);
			}
		}
		if (wrong.length > 0) console.log(`${tier}: ${wrong.join('; ')}`);
		expect(wrong).toEqual([]);
	});

for (const view of ['high', 'low'] as const)
	for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
		test(`a ball under the water shows once from ${view} over it, on ${tier}`, async ({ page }) => {
			test.setTimeout(240_000);
			const picture = await draw(page, tier, `?balls=${view}`);
			const wrong: string[] = [];
			let broken = 0;
			for (const { x } of BALLS) {
				// The columns of the picture through the middle of the ball and to each side of it.
				const middle = WIDTH / 2 + (x * HEIGHT) / 2 / Math.tan((FOV * Math.PI) / 360) / 4;
				for (let beside = -50; beside <= 50; beside++) {
					const column = Math.round(middle + beside);
					let least = 255;
					let most = 0;
					let again = 0;
					let shown = 0;
					let above = 0;
					let parts = 0;
					let inside = false;
					for (let y = 0; y < HEIGHT; y++) {
						const at = (y * WIDTH + column) * 4;
						const [red, blue] = [picture[at] as number, picture[at + 2] as number];
						if (red >= 30 && !inside) parts++;
						inside = red >= (inside ? 15 : 30);
						const flat = Math.abs(red - above) <= 3;
						above = red;
						// Pixels on the edge between two colors hold a mix of both, and say nothing.
						if (red < 35 || blue > 40 || !flat) continue;
						// The ball's upper rim blends with the bed over a few pixels.
						if (++shown <= 6) continue;
						// Down the picture, the bands lead from the ball's far side up to its top, and then
						// down its near side. A second fall of the color starts a second image.
						if (most > least + 8 && red < most - 8) {
							again++;
							least = red;
							most = red;
						} else if (red < least) {
							least = red;
							most = red;
						} else most = Math.max(most, red);
					}
					if (shown < 60) wrong.push(`ball at ${x}, ${beside}: only ${shown} pixels of it`);
					if (parts > 1) broken++;
					if (again > 0) wrong.push(`ball at ${x}, ${beside}: shown ${again + 1} times`);
				}
			}
			console.log(
				`${tier} ${view}: ${broken} broken columns; ${wrong.join('; ') || 'each band once'}`,
			);
			expect(wrong).toEqual([]);
			// A dotted fringe along a ball's rim breaks its columns, with bed between two parts of the ball.
			expect(broken).toBeLessThan(20);
		});
