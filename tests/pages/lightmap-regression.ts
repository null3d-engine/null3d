// The baked-light regression fixture (sketches/lightmap-regression-sketch.ts). The page reads a
// frame of the map quad with the plain light map and one with its direction, in the 8-bit file and
// in a half-float copy. Then it adds a reflection probe and gives the metals the light around them,
// waits until the probe's capture shows on a metal, and takes that light away again. Last, it reads
// the plain map and the map with its direction under a light probe grid, in both encodings. It
// returns the mean color of a block at the middle of each fault and of each quad under the map, in
// each frame, and the largest step between each frame with the direction and its plain frame over
// every pixel of the map quad, so the test compares them. On each relief quad, which shows the
// first two bands under a tilted normal map, it returns the largest step between each half of the
// second band and the first band's half beside it, pixel by pixel, and the mean of each first half.
// Over each relief quad and the map quad it returns how much the grid changes the light, and how
// evenly. The floored relief quad shows a floor above the band's light with the direction, so its
// halves say whether the weight shades the floored light. It also returns the map's zero and
// near-black blocks under a material's least radiance, on each route that a sketch can give it, and
// the half-float map's small negative block without the option and with it.
import { color, createEngine } from '@null3d/engine';
import type { Frame } from './lib/frame-difference';
import { run } from './lib/result';

/** The world's view: an orthographic camera 3 units tall over a 4:3 canvas. */
const VIEW_HEIGHT = 3;
/** The map quad's corners in the world, and the radiance's texels across and down. */
const MAP = { x0: -0.64, y0: 0.76, x1: 0.64, y1: 1.4, width: 128, height: 64 } as const;
/**
 * The relief quads' left edges, one for each encoding, and their top. Each shows the middle half of
 * the map's first two bands side by side, and a band's width and half the quad's height are both
 * `band` in the world.
 */
const RELIEF = { rgb8: -1.28, half: 0.64, y1: 0.4, band: 0.32 } as const;
/** The left edge of the relief quad whose material carries a floor above the band's light. */
const ORDER_RELIEF = 1.36;

/** The quads whose light from the probe grid the page compares, by their corners in the world. */
const GRID_QUADS = {
	'relief rgb8': [
		RELIEF.rgb8,
		RELIEF.y1,
		RELIEF.rgb8 + 2 * RELIEF.band,
		RELIEF.y1 - 2 * RELIEF.band,
	],
	'relief half': [
		RELIEF.half,
		RELIEF.y1,
		RELIEF.half + 2 * RELIEF.band,
		RELIEF.y1 - 2 * RELIEF.band,
	],
	map: [MAP.x0, MAP.y1, MAP.x1, MAP.y0],
} as const;
/** The side of the squares that the grid's light is compared over, and the edge left out, in pixels. */
const SQUARE = 16;
const EDGE = 8;
/** The linear light of each 8-bit sRGB level. */
const LINEAR = Float64Array.from({ length: 256 }, (_, level) => color.srgbToLinear(level / 255));

/** The places that the test reads: radiance texels of the map quad, and world points under it. */
const TEXELS = {
	/** The first band's bottom half: lit, with a direction 30 degrees from the normal. */
	lit: [16, 32],
	/** The second band's top half: a direction exactly against the normal. */
	opposed: [38, 16],
	/** The zero-length directions inside the second band's top half. */
	zeroOpposed: [53, 13],
	/** The second band's bottom half: a direction 150 degrees from the normal. */
	below: [48, 48],
	/** The zero-length directions in the third band. */
	zeroDirection: [80, 32],
	/** The zero radiance in the fourth band. */
	zeroRadiance: [112, 32],
	/** The near-black radiance in the fourth band, below the zero block. */
	nearBlack: [101, 49],
	/** The small negative radiance that only the half-float map holds. */
	negative: [113, 53],
} as const;
const POINTS = {
	metal: [-1.5, -0.9],
	metalKept: [-0.55, -0.9],
	kept: [0.4, -0.9],
	doubled: [1.35, -0.9],
} as const;

/** The mean of each color channel over a block of five by five pixels, and its largest channel. */
interface Block {
	rgb: [number, number, number];
	max: number;
}

/** The pixel column and row of a world point in `frame`. */
function pixelAt(frame: Frame, x: number, y: number): [number, number] {
	const viewWidth = (VIEW_HEIGHT * frame.width) / frame.height;
	return [
		Math.floor(((x + viewWidth / 2) / viewWidth) * frame.width),
		Math.floor(((VIEW_HEIGHT / 2 - y) / VIEW_HEIGHT) * frame.height),
	];
}

/** The block of `frame` around a world point. */
function block(frame: Frame, x: number, y: number): Block {
	const [cx, cy] = pixelAt(frame, x, y);
	const sums = [0, 0, 0];
	let max = 0;
	for (let row = cy - 2; row <= cy + 2; row++)
		for (let column = cx - 2; column <= cx + 2; column++)
			for (let c = 0; c < 3; c++) {
				const value = frame.pixels[4 * (row * frame.width + column) + c] as number;
				sums[c] = (sums[c] as number) + value;
				max = Math.max(max, value);
			}
	const [r, g, b] = sums as [number, number, number];
	return { rgb: [r / 25, g / 25, b / 25], max };
}

/** Every block that the test reads in a frame. */
function blocks(frame: Frame): Record<string, Block> {
	const out: Record<string, Block> = {};
	for (const [name, [column, row]] of Object.entries(TEXELS)) {
		const x = MAP.x0 + ((column + 0.5) / MAP.width) * (MAP.x1 - MAP.x0);
		const y = MAP.y1 - ((row + 0.5) / MAP.height) * (MAP.y1 - MAP.y0);
		out[name] = block(frame, x, y);
	}
	for (const [name, [x, y]] of Object.entries(POINTS)) out[name] = block(frame, x, y);
	return out;
}

/** The largest step of a color channel between two frames over every pixel of the map quad. */
function largestStep(a: Frame, b: Frame): number {
	const [left, top] = pixelAt(a, MAP.x0, MAP.y1);
	const [right, bottom] = pixelAt(a, MAP.x1, MAP.y0);
	let largest = 0;
	for (let row = top; row < bottom; row++)
		for (let column = left; column < right; column++)
			for (let c = 0; c < 3; c++) {
				const at = 4 * (row * a.width + column) + c;
				largest = Math.max(largest, Math.abs((a.pixels[at] as number) - (b.pixels[at] as number)));
			}
	return largest;
}

/** A half of a relief quad's first band: its mean, and its largest step from the second band's. */
interface ReliefHalf {
	mean: number;
	step: number;
}

/**
 * The top and bottom halves of the relief quad whose left edge lies at `left`. Each half leaves out
 * an eighth of the band on every side, where the filter blends the band with its neighbour.
 */
function relief(frame: Frame, left: number): { top: ReliefHalf; bottom: ReliefHalf } {
	const [x0, y0] = pixelAt(frame, left, RELIEF.y1);
	const band = Math.round((RELIEF.band * frame.height) / VIEW_HEIGHT);
	const margin = band / 8;
	const half = (from: number): ReliefHalf => {
		let sum = 0;
		let count = 0;
		let step = 0;
		for (let row = from + margin; row < from + band - margin; row++)
			for (let column = x0 + margin; column < x0 + band - margin; column++)
				for (let c = 0; c < 3; c++) {
					const first = frame.pixels[4 * (row * frame.width + column) + c] as number;
					const second = frame.pixels[4 * (row * frame.width + column + band) + c] as number;
					step = Math.max(step, Math.abs(first - second));
					sum += first;
					count++;
				}
		return { mean: sum / count, step };
	};
	return { top: half(y0), bottom: half(y0 + band) };
}

/** How the probe grid changes the light over a quad, as shares of the light under the grid. */
interface GridLight {
	/** The largest gap between two squares in one channel's change. */
	spread: number;
	/** The change of the channel that changes least, with its sign. */
	change: number;
}

/**
 * How `grid` changes the light of `before` over the quad from `x0, y0` to `x1, y1`, in linear light,
 * over the squares inside the quad's edge. Each figure is a share of a channel's light in `grid`.
 */
/**
 * How evenly `grid` adds light to `before` over the quad from `x0, y0` to `x1, y1`: the light added
 * in each square inside the quad's edge, in linear light, gives the largest gap between two squares
 * of one channel, as a share of that channel's mean light in `grid`.
 */
function gridSpread(grid: Frame, before: Frame, [x0, y0, x1, y1]: readonly number[]): number {
	const [left, top] = pixelAt(grid, x0 as number, y0 as number);
	const [right, bottom] = pixelAt(grid, x1 as number, y1 as number);
	let spread = 0;
	for (let c = 0; c < 3; c++) {
		let least = Number.POSITIVE_INFINITY;
		let most = Number.NEGATIVE_INFINITY;
		let light = 0;
		let count = 0;
		for (let y = top + EDGE; y + SQUARE <= bottom - EDGE; y += SQUARE)
			for (let x = left + EDGE; x + SQUARE <= right - EDGE; x += SQUARE) {
				let added = 0;
				for (let row = y; row < y + SQUARE; row++)
					for (let column = x; column < x + SQUARE; column++) {
						const at = 4 * (row * grid.width + column) + c;
						const shown = LINEAR[grid.pixels[at] as number] as number;
						added += shown - (LINEAR[before.pixels[at] as number] as number);
						light += shown;
						count++;
					}
				least = Math.min(least, added / (SQUARE * SQUARE));
				most = Math.max(most, added / (SQUARE * SQUARE));
			}
		spread = Math.max(spread, (most - least) / (light / count));
	}
	return spread;
}

function gridLight(grid: Frame, before: Frame, [x0, y0, x1, y1]: readonly number[]): GridLight {
	const [left, top] = pixelAt(grid, x0 as number, y0 as number);
	const [right, bottom] = pixelAt(grid, x1 as number, y1 as number);
	let spread = 0;
	let change = Number.POSITIVE_INFINITY;
	for (let c = 0; c < 3; c++) {
		let least = Number.POSITIVE_INFINITY;
		let most = Number.NEGATIVE_INFINITY;
		let light = 0;
		let total = 0;
		let count = 0;
		for (let y = top + EDGE; y + SQUARE <= bottom - EDGE; y += SQUARE)
			for (let x = left + EDGE; x + SQUARE <= right - EDGE; x += SQUARE) {
				let added = 0;
				for (let row = y; row < y + SQUARE; row++)
					for (let column = x; column < x + SQUARE; column++) {
						const at = 4 * (row * grid.width + column) + c;
						const shown = LINEAR[grid.pixels[at] as number] as number;
						added += shown - (LINEAR[before.pixels[at] as number] as number);
						light += shown;
						count++;
					}
				least = Math.min(least, added / (SQUARE * SQUARE));
				most = Math.max(most, added / (SQUARE * SQUARE));
				total += added;
			}
		spread = Math.max(spread, (most - least) / (light / count));
		if (Math.abs(total / light) < Math.abs(change)) change = total / light;
	}
	return { spread, change };
}

run('lightmap-regression', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	let ready: unknown;
	let settled = 0;
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-regression-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage(name, data) {
			if (name === 'ready') ready = data;
			if (name === 'settled') settled++;
		},
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	await engine.texturesResident;

	const waitFor = async (test: () => boolean, limitMs: number, what: string) => {
		const until = performance.now() + limitMs;
		while (!test()) {
			if (performance.now() > until) throw new Error(`${what} did not happen in ${limitMs} ms`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	await waitFor(() => ready !== undefined, 60_000, 'the sketch’s ready message');

	// A frame that differs from the one before by no pixel past rounding: the light map's texels
	// and the last swap have reached the GPU.
	const steady = async (): Promise<Frame> => {
		let before = await engine.captureFrame();
		const until = performance.now() + 20_000;
		while (performance.now() < until) {
			const next = await engine.captureFrame();
			let moved = 0;
			for (let at = 0; at < next.pixels.length; at++)
				moved = Math.max(
					moved,
					Math.abs((next.pixels[at] as number) - (before.pixels[at] as number)),
				);
			if (next.width === before.width && moved <= 1) return next;
			before = next;
		}
		return before;
	};
	const show = async (message: string): Promise<Frame> => {
		const wanted = settled + 1;
		engine.postToSketch(message);
		await waitFor(() => settled >= wanted, 60_000, `the ${message} frame`);
		return steady();
	};

	const frames: Record<string, Record<string, Block>> = {};
	const steps: Record<string, number> = {};
	const reliefs: Record<string, ReturnType<typeof relief>> = {};
	// The map quad with the plain map and with its direction, in each encoding, under the light
	// that the name before the encoding gives.
	const swaps = async (light: string): Promise<Record<string, Frame>> => {
		const shown: Record<string, Frame> = {};
		for (const name of ['plain:rgb8', 'directional:rgb8', 'plain:half', 'directional:half']) {
			shown[name] = await show(name);
			frames[`${light}${name}`] = blocks(shown[name]);
		}
		for (const encoding of ['rgb8', 'half'] as const) {
			steps[`${light}${encoding}`] = largestStep(
				shown[`directional:${encoding}`] as Frame,
				shown[`plain:${encoding}`] as Frame,
			);
			reliefs[`${light}${encoding}`] = relief(shown['plain:rgb8'] as Frame, RELIEF[encoding]);
			// The floored relief quad carries the same map with the direction, so its light is the
			// floor's, shaded by the weight.
			reliefs[`${light}order`] = relief(shown['plain:rgb8'] as Frame, ORDER_RELIEF);
		}
		return shown;
	};
	// The pixel probe: the page asks the sketch what the frame gives at a world point, and the
	// sketch answers with the values that the lit channels and the light map's payloads give.
	const probes: Record<string, unknown> = {};
	const probeAt = (point: readonly [number, number]): Promise<unknown> =>
		new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				off();
				reject(new Error('the pixel probe answered nothing'));
			}, 60_000);
			const off = engine.onSketchMessage((name, data) => {
				if (name !== 'probed' && name !== 'probe-failed') return;
				clearTimeout(timer);
				off();
				if (name === 'probed') resolve(data);
				else reject(new Error(String(data)));
			});
			const [x, y] = cssAt(point);
			engine.postToSketch('pixel-probe', { x, y });
		});
	const texelPoint = (texel: readonly [number, number]): [number, number] => [
		MAP.x0 + ((texel[0] + 0.5) / MAP.width) * (MAP.x1 - MAP.x0),
		MAP.y1 - ((texel[1] + 0.5) / MAP.height) * (MAP.y1 - MAP.y0),
	];
	/** A world point in CSS pixels from the canvas's top-left corner, as the probe takes them. */
	function cssAt([x, y]: readonly [number, number]): [number, number] {
		if (canvas === null) throw new Error('the page has no canvas');
		const width = canvas.clientWidth;
		const height = canvas.clientHeight;
		const viewWidth = (VIEW_HEIGHT * width) / height;
		return [
			((x + viewWidth / 2) / viewWidth) * width,
			((VIEW_HEIGHT / 2 - y) / VIEW_HEIGHT) * height,
		];
	}
	await swaps('');
	// The least radiance lifts the map's zero and near-black blocks on each route that a sketch
	// can give it. It runs before the probe and the grid add light of their own.
	const floors: Record<string, Record<string, Block>> = {};
	for (const name of ['floor:set', 'floor:uniform', 'floor:scale4', 'floor:half4'])
		floors[name] = blocks(await show(name));
	// A block of small negative radiance in the half-float map: without the option it draws as it does
	// without a least radiance, and with it the floor lifts it.
	const negatives: Record<string, Block> = {};
	for (const name of ['negative:plain', 'negative:floor'])
		negatives[name] = blocks(await show(name)).negative as Block;
	// The map quad goes back to the map with its direction, which the grid's comparison reads.
	await show('directional:half');
	// The pixel probe draws the lit channels for a few frames, so only the page that asks for it
	// runs it. The fixture still draws the half-float map with its direction and lights its metals
	// with no environment, so the probe names each of the three faults before the room's probe
	// arrives.
	if (new URLSearchParams(location.search).has('probe')) {
		probes.zeroRadiance = await probeAt(texelPoint(TEXELS.zeroRadiance));
		probes.opposed = await probeAt(texelPoint(TEXELS.opposed));
		probes.metal = await probeAt(POINTS.metal);
	}
	// A probe captures in a frame soon after the sketch makes it: wait until a metal shows it.
	const wanted = settled + 1;
	engine.postToSketch('probe');
	await waitFor(() => settled >= wanted, 60_000, 'the probe frame');
	let probe = blocks(await engine.captureFrame());
	const until = performance.now() + 30_000;
	while ((probe.metal?.max ?? 0) < 32 && performance.now() < until)
		probe = blocks(await engine.captureFrame());
	frames.probe = blocks(await steady());
	const probeOnly = await show('metal-off');
	frames['metal-off'] = blocks(probeOnly);
	await show('grid');
	const underGrid = await swaps('grid ');
	// The probe-only frame shows the map quad's last material, the half-float map with its
	// direction, so the grid's frame of that material is the one to compare.
	const gridLights: Record<string, GridLight> = {};
	for (const [quad, corners] of Object.entries(GRID_QUADS))
		gridLights[quad] = gridLight(underGrid['directional:half'] as Frame, probeOnly, corners);
	const gridSpreads: Record<string, number> = {};
	for (const [quad, corners] of Object.entries(GRID_QUADS))
		gridSpreads[quad] = gridSpread(underGrid['directional:half'] as Frame, probeOnly, corners);
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		ready,
		frames,
		steps,
		reliefs,
		gridLights,
		gridSpreads,
		floors,
		negatives,
		probes,
		failures,
	};
});
