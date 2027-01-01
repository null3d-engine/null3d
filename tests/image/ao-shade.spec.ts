// How much ambient occlusion darkens its test scene, measured against the scene without it, on every
// tier. References that hold a fault keep the image comparison from catching it, so these tests
// measure the shade itself:
//
// Each scene draws dark surfaces under a strong light. A pale corner bounces part of the light back,
// and a dark one almost none, so the shade in these pictures is the occlusion itself.
// - At the image's edges, top, bottom, left and right. The horizon step rebuilds each surface's
//   normal from the depths beside it. A neighbor outside the corner reads the edge texel's own
//   depth, and at the right and bottom edges its position too, leaving no direction to build a
//   normal or a slope from: the image then shows dark dots along those edges. Occlusion must
//   darken the edge pixels about as much as the pixels one in from the edge.
// - On open stretches of the floor and the wall, which nothing hides, at the full and the scaled
//   render sizes, and at the large sphere's contact with the floor. A flat surface must not
//   occlude itself, at any texel size, and a round contact must keep the shade that the denoise
//   gives it.
// - Beside the shapes' edges and on the blue bar's front. The denoise's taps must keep to each
//   surface: a tap that takes a different share of each surface beside an edge leaves a comb of
//   dots, and a tolerance from a surface's plane in world units takes a face in front of the wall,
//   so the wall's occlusion spreads onto the bar's front.
// - In a picture one or two pixels wide or high, whose occlusion steps are one texel across, so a
//   texel has no neighbor across one axis. Without a guard the normal's cross product has no
//   direction and the picture darkened by up to 177 levels on every tier.
// - On open ground under thin blades of grass. A blade narrower than a texel has no neighbor on its
//   own surface, so the normal rebuilt there is false: the blade hid itself and left a dark dot on
//   the ground. A thick field, where the blades do hide the sky, must keep its shade. Through a long
//   lens, one dark tap must not spread over the blades around it.
// - In narrow gaps between tiles. The floor of a gap a texel or two wide has no neighbor on its own
//   surface either, but it lies behind its neighbors, and the tiles do hide the sky from it.
// - Beside thin posts before a wall, at several distances from it. Each depth sample stands for a
//   slab, so a post hides the sky only as far behind it as a slab is deep: the wall far behind a
//   post keeps its light, where a search that treats the post as solid far back draws a dark halo.
// - On a wall just above a floor at a low camera angle. The search samples the depth copy along
//   lines on the screen, and the floor seen almost along its length shows as a thin band of
//   texels. Slabs leave gaps of sky between the samples there, which joined samples must fill.
import { expect, type Page, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

const TIERS = ['webgpu', 'compat', 'webgl2'];
/**
 * The paths that draw a scene whose fault lies in the shader's text alone. Compatibility mode runs
 * WebGPU's text, so the software GPU leaves it out.
 */
const TEXT_TIERS = SOFTWARE_GPU ? ['webgpu', 'webgl2'] : TIERS;

/**
 * How much more occlusion may darken an edge pixel than the pixel one in from the edge, as the
 * mean of its channels out of 255. A dot darkened by 40 to 120 more; a soft edge of occlusion
 * moves by a few.
 */
const JUMP = 24;

/** The occlusion images that cover the whole canvas, and the scene without occlusion. */
const OCCLUDED = ['ao-default', 'ao-wide', 'ao-custom'];
/** The runs whose occlusion steps are larger: at a quarter of the render size, and at half. */
const SCALED = ['ao-quarter', 'ao-scale-50'];
const PLAIN = 'ao-off';

/** An area of the 640 x 360 picture, from its top left corner to its bottom right, inclusive. */
interface Area {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** Floor in front of the shapes, and wall above them, beyond the reach of every shape's shade. */
const OPEN_FLOOR: Area = { x0: 250, y0: 250, x1: 500, y1: 290 };
const OPEN_WALL: Area = { x0: 220, y0: 15, x1: 520, y1: 80 };
/** The line where the large sphere meets the floor, and the floor just in front of it. */
const SPHERE_CONTACT: Area = { x0: 318, y0: 198, x1: 354, y1: 205 };

/**
 * The most that occlusion may darken an open stretch of floor or wall, as a share of its light. A
 * surface that occludes itself darkened them by 0.7 to 0.8%.
 */
const OPEN_MOST = 0.002;

/**
 * The bounds of the large sphere's contact shade, as a share of the light there, for each of the
 * scene's settings. three.js's GTAOPass darkens the same area by 8.6% and 14.3%, and the bounds
 * follow the engine's shipped look: the search's slabs and its denoise keep about 5% and 13% there.
 */
const CONTACT: Record<string, [number, number]> = {
	'ao-default': [0.035, 0.065],
	'ao-wide': [0.11, 0.155],
};

/** The low pictures' sizes, one or two pixels wide or high, and the most that occlusion may darken any pixel of them. */
const LOW_SIZES = ['160x1', '160x2', '1x160', '2x160', '1x1', '2x2'];
const LOW_MOST = 24;

/** Thin blades in the ground's own color, by the size of their picture. */
const BLADES = 'tests/pages/sketches/ao-blades-sketch.ts';
const BLADES_SIZE = [800, 450] as const;
/** The wait for one blade page. */
const BLADES_PAGE_MS = 150_000;
/** The wait for one manifest image page. */
const PAGE_MS = 55_000;
/** The wait for one of the tiny edge-size pictures. */
const LOW_PAGE_MS = 50_000;
/** The first row below which the field fills the picture. */
const FIELD_TOP = 180;
/**
 * How much darker than the plain ground a pixel is a dot, and darker than the ground around it by
 * as much, in levels of the mean of its channels.
 */
const BLADE_DOT = 5;
/**
 * The most pixels of the field that may be dots. A blade narrower than a texel leaves a dot where
 * its false normal makes it hide itself, a few pixels darker than the ground two away around it;
 * the blades' own shade changes over several texels, so a dot is darker than its own ground around
 * it by more than `BLADE_DOT`.
 */
const MOST_BLADE_DOTS = 150;
/**
 * The share of its light that occlusion takes from the thick field, and how far it may stray. The
 * slab search of D-518 darkens a thick field less than the old three.js search whose bound is 0.347:
 * the merged look tree measures 0.2729, 0.2734 and 0.2733 on WebGPU, compatibility mode and WebGL2.
 */
const THICK_SHADE = 0.273;
const THICK_STRAY = 0.04;
/** How much darker a pixel is where a dark tap spread over blades, in levels, and the most of them. */
const BLOT = 60;
const MOST_BLOTS = 8;
/** Thin posts before a wall at three distances, and a wall just above a floor at a low camera angle. */
const POSTS = 'tests/pages/sketches/ao-posts-sketch.ts';
const FLAT = 'tests/pages/sketches/ao-flat-sketch.ts';
/**
 * The least share of its light that the wall keeps 2 cm beside each post, by the post's front's
 * distance before the wall, in meters: 0.1, 0.2 and 0.3.
 */
const POST_LEAST: readonly (readonly [number, number])[] = [
	[0.1, 0.7],
	[0.2, 0.84],
	[0.3, 0.93],
];
/** The least and the most shade on the wall, by the height above the floor of the point it reads. */
const FLAT_SHADE: Record<string, readonly [number, number]> = {
	'0.03': [0.35, 0.46],
	'0.1': [0.11, 0.24],
};
/** The seven pixels across the middle of the low wall's picture. */
const FLAT_MIDDLE = ({ width, height }: Image): Area => ({
	x0: width / 2 - 3,
	y0: height / 2 - 3,
	x1: width / 2 + 3,
	y1: height / 2 + 3,
});
/** The size of the posts' and the low wall's pictures, which their bounds were measured at. */
const SHAPE_SIZE = [1600, 900] as const;
/** The wait for one page of the posts or the low wall. */
const SHAPE_PAGE_MS = 60_000;

/** Tiles with narrow gaps between them, and the width of each gap in pixels, from the left. */
const GAPS = 'tests/pages/sketches/ao-gaps-sketch.ts';
const GAP_WIDTHS = [3, 4, 5, 6];
/**
 * The gap sketch's camera, tile width and picture height, in the same terms as the sketch itself:
 * the tile width follows the view's world height and the picture height the test draws at.
 */
const GAP_AWAY = 5;
const GAP_FOV = 60;
const GAP_TILE = 0.8;
const GAP_HEIGHT = 450;
const GAP_PIXEL = (2 * GAP_AWAY * Math.tan((GAP_FOV * Math.PI) / 360)) / GAP_HEIGHT;
/** The width of a tile in pixels, and the first and last row whose gaps the test reads. */
const TILE_WIDTH = GAP_TILE / GAP_PIXEL;
const GAP_ROWS = [175, 275] as const;
/** The least share of its light that occlusion takes from the floor of each gap. */
const GAP_LEAST = 0.1;

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

interface Image {
	width: number;
	height: number;
	pixels: Uint8Array;
}

async function imageOf(page: Page, path: string, timeoutMs = 120_000): Promise<Image> {
	await page.goto(path);
	const frame = await pageResult<Frame>(page, timeoutMs);
	expect(frame.error).toBeUndefined();
	return {
		width: frame.width,
		height: frame.height,
		pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')),
	};
}

/** The page of a manifest test on a tier with dark shapes, drawn at `size` pixels when given. */
function pathOf(name: string, tier: string, size?: string): string {
	const run = IMAGE_RUNS.find((r) => r.test === name && r.tier === tier);
	if (!run) throw new Error(`the manifest has no ${name} run on ${tier}`);
	const path = run.path.replace(
		/ao-sketch\.ts(%3F)?/,
		(_, query) => `ao-sketch.ts%3Fdark${query ? '%26' : ''}`,
	);
	if (path === run.path) throw new Error(`${name} does not draw ambient occlusion's scene`);
	return size ? path.replace(/([?&]size=)[^&]*/, `$1${size}`) : path;
}

/** The mean of a pixel's channels, out of 255. Refuses a pixel outside the image. */
function light(image: Image, x: number, y: number): number {
	if (x < 0 || y < 0 || x >= image.width || y >= image.height)
		throw new Error(`pixel ${x},${y} is outside the ${image.width}x${image.height} image`);
	const i = 4 * (y * image.width + x);
	return ((image.pixels[i] ?? 0) + (image.pixels[i + 1] ?? 0) + (image.pixels[i + 2] ?? 0)) / 3;
}

/**
 * The edge pixels that occlusion darkens by more than `JUMP` beyond the pixel one in from the
 * edge, as `x,y`: along the top and bottom rows, then down the left and right columns.
 */
function edgeDots(plain: Image, occluded: Image): string[] {
	const { width, height } = occluded;
	const darkening = (x: number, y: number) => light(plain, x, y) - light(occluded, x, y);
	const dots: string[] = [];
	for (let x = 0; x < width; x++) {
		if (darkening(x, 0) - darkening(x, 1) > JUMP) dots.push(`${x},0`);
		if (darkening(x, height - 1) - darkening(x, height - 2) > JUMP) dots.push(`${x},${height - 1}`);
	}
	for (let y = 0; y < height; y++) {
		if (darkening(0, y) - darkening(1, y) > JUMP) dots.push(`0,${y}`);
		if (darkening(width - 1, y) - darkening(width - 2, y) > JUMP) dots.push(`${width - 1},${y}`);
	}
	return dots;
}

/**
 * The pixels of `area` that are dots: darker than the plain ground by more than `levels`, and that
 * much darker again than the pixels two away in each of the four directions.
 */
function dotsIn(plain: Image, occluded: Image, area: Area, levels: number): number {
	const darkening = (x: number, y: number) => light(plain, x, y) - light(occluded, x, y);
	let count = 0;
	for (let y = area.y0 + 2; y <= area.y1 - 2; y++)
		for (let x = area.x0 + 2; x <= area.x1 - 2; x++) {
			const here = darkening(x, y);
			if (here <= levels) continue;
			const around = Math.max(
				darkening(x + 2, y),
				darkening(x - 2, y),
				darkening(x, y + 2),
				darkening(x, y - 2),
			);
			if (here - around > levels) count++;
		}
	return count;
}

/** The mean share of its light that each pixel of `area` keeps where occlusion draws. */
function keptShare(plain: Image, occluded: Image, area: Area): number {
	let sum = 0;
	let count = 0;
	for (let y = area.y0; y <= area.y1; y++)
		for (let x = area.x0; x <= area.x1; x++) {
			sum += linearLight(occluded, x, y) / Math.max(linearLight(plain, x, y), 1e-6);
			count++;
		}
	return sum / count;
}

/**
 * The share of its light that the wall keeps 2 cm beside the screen edge of post `k`, counted from
 * the left. The posts sketch stands three posts' fronts 0.1, 0.2 and 0.3 m before the wall, seen by
 * a perspective camera 3 m from the wall with a 50 degree field of view.
 */
function postKept(plain: Image, occluded: Image, k: number): number {
	const fronts = [0.1, 0.2, 0.3];
	const front = fronts[k] ?? 0.25;
	const side = k === 0 ? -1 : 1;
	const perPixel = (2 * 3 * Math.tan((25 * Math.PI) / 180)) / plain.height;
	const edge = ((k - 1) * 0.9 + side * 0.02) * (3 / (3 - front));
	const x = Math.round((edge + side * 0.02) / perPixel + plain.width / 2);
	return keptShare(plain, occluded, {
		x0: x - 1,
		y0: plain.height / 2 - 20,
		x1: x + 2,
		y1: plain.height / 2 + 20,
	});
}

/** The mean share of its light that occlusion takes from each pixel of `area`. */
function shade(plain: Image, occluded: Image, area: Area): number {
	let sum = 0;
	let count = 0;
	for (let y = area.y0; y <= area.y1; y++)
		for (let x = area.x0; x <= area.x1; x++) {
			const lit = light(plain, x, y);
			sum += (lit - light(occluded, x, y)) / Math.max(lit, 1);
			count++;
		}
	return sum / count;
}

/**
 * How much more occlusion may darken a pixel of the wall than its own surface's pixels two away on
 * every line through it, in levels of the mean of its channels. A dot of the comb is darker by 6
 * to 15; the occlusion's soft falloff and its noise stay under 5.
 */
const DOT = 5;

/**
 * Where the dots lay, as [left, top, right, bottom] in pixels, inclusive: the wall beside the blue
 * bar's long sides, and the wall above the green box's top and above the bar's top, two rows clear
 * of each edge so that its contact shade, which three.js draws too, stays out. The places where
 * three surfaces meet, such as the bar's top corners and its foot, stay out: occlusion gathers into
 * a point there, as it should.
 */
const WALL_NEAR_EDGES: readonly (readonly [number, number, number, number])[] = [
	[400, 122, 470, 185],
	[245, 92, 300, 99],
	[424, 106, 452, 117],
];

/** Whether two pixels of the scene without occlusion show one surface: the same color within 4. */
function sameSurface(plain: Image, x: number, y: number, u: number, v: number): boolean {
	const i = 4 * (y * plain.width + x);
	const j = 4 * (v * plain.width + u);
	for (let c = 0; c < 3; c++)
		if (Math.abs((plain.pixels[i + c] ?? 0) - (plain.pixels[j + c] ?? 0)) > 4) return false;
	return true;
}

/**
 * The pixels in `WALL_NEAR_EDGES` that occlusion darkens by more than `DOT` beyond the pixels of
 * their own surface two away, on any line across, down or along either diagonal whose both ends
 * stay on that surface, as `x,y`. Beside a shape only the line along its edge keeps both ends on
 * the wall, so one such line is enough; a dot of the comb is darker than its line. A line with
 * one end off the surface runs toward the edge, where occlusion falls away toward the shape;
 * three.js's GTAOPass darkens the wall row beside a box's top by the same share, so a gradient
 * along such a line is a contact, no dot.
 */
function edgeShapeDots(plain: Image, occluded: Image): string[] {
	const darkening = (x: number, y: number) => light(plain, x, y) - light(occluded, x, y);
	const dots: string[] = [];
	for (const [left, top, right, bottom] of WALL_NEAR_EDGES)
		for (let y = top; y <= bottom; y++)
			for (let x = left; x <= right; x++) {
				let lightest = Number.NEGATIVE_INFINITY;
				let lines = 0;
				for (const [dx, dy] of [
					[1, 0],
					[0, 1],
					[1, 1],
					[1, -1],
				] as const) {
					const ends = [1, -1].map((k) => [x + 2 * k * dx, y + 2 * k * dy] as const);
					if (!ends.every(([u, v]) => sameSurface(plain, x, y, u, v))) continue;
					lines++;
					const mean = ends.reduce((sum, [u, v]) => sum + darkening(u, v), 0) / ends.length;
					lightest = Math.max(lightest, mean);
				}
				if (lines >= 1 && darkening(x, y) - lightest > DOT) dots.push(`${x},${y}`);
			}
	return dots;
}

/**
 * The rows of the blue bar's front that the test reads, and a pixel in the middle of its front,
 * whose color marks the front's pixels.
 */
const BAR_ROWS = [130, 180] as const;
const BAR_MIDDLE = [432, 150] as const;

/**
 * How much more occlusion darkens the three pixels of the bar's front at each side of a row than
 * the pixels between them, in levels, over the rows: about 3 when the wall's occlusion spreads onto
 * the front, and none when the front keeps its own.
 */
function barFrontSpread(plain: Image, occluded: Image): number {
	const darkening = (x: number, y: number) => light(plain, x, y) - light(occluded, x, y);
	const [mx, my] = BAR_MIDDLE;
	let edges = 0;
	let middles = 0;
	let rows = 0;
	for (let y = BAR_ROWS[0]; y <= BAR_ROWS[1]; y++) {
		const front: number[] = [];
		for (let x = mx - 40; x <= mx + 40; x++) if (sameSurface(plain, mx, my, x, y)) front.push(x);
		if (front.length < 12) continue;
		const sides = [...front.slice(0, 3), ...front.slice(-3)];
		const middle = front.slice(4, -4);
		edges += sides.reduce((sum, x) => sum + darkening(x, y), 0) / sides.length;
		middles += middle.reduce((sum, x) => sum + darkening(x, y), 0) / middle.length;
		rows++;
	}
	expect(rows, "the bar's front lies in the rows that the test reads").toBeGreaterThan(40);
	return (edges - middles) / rows;
}

/** A pixel's light as a share of white, from the mean of its channels. */
function linearLight(image: Image, x: number, y: number): number {
	const c = light(image, x, y) / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** The pixels of an area that occlusion darkens by more than `levels`. */
function darkened(plain: Image, occluded: Image, area: Area, levels: number): number {
	let count = 0;
	for (let y = area.y0; y <= area.y1; y++)
		for (let x = area.x0; x <= area.x1; x++)
			if (light(plain, x, y) - light(occluded, x, y) > levels) count++;
	return count;
}

/** The mean share of its light that occlusion takes from an area. */
function meanShade(plain: Image, occluded: Image, area: Area): number {
	let sum = 0;
	for (let y = area.y0; y <= area.y1; y++)
		for (let x = area.x0; x <= area.x1; x++)
			sum += 1 - linearLight(occluded, x, y) / Math.max(linearLight(plain, x, y), 1e-6);
	return sum / ((area.x1 - area.x0 + 1) * (area.y1 - area.y0 + 1));
}

const sketchPath = (
	sketch: string,
	tier: string,
	query: string,
	size: readonly [number, number] = BLADES_SIZE,
): string =>
	`/tests/pages/image.html?gpu=${tier}&hold=0&preset=high&size=${size.join('x')}&sketch=${encodeURIComponent(`/${sketch}?${query}`)}`;

for (const tier of TIERS) {
	const bladesField: Area = {
		x0: 0,
		y0: FIELD_TOP,
		x1: BLADES_SIZE[0] - 1,
		y1: BLADES_SIZE[1] - 1,
	};
	testInOwnBrowser(
		`ambient occlusion draws no dots on open ground under thin blades on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * BLADES_PAGE_MS);
			const plain = await imageOf(page, sketchPath(BLADES, tier, ''), BLADES_PAGE_MS);
			const occluded = await imageOf(page, sketchPath(BLADES, tier, 'ao'), BLADES_PAGE_MS);
			const dots = dotsIn(plain, occluded, bladesField, BLADE_DOT);
			console.log(`BLADES dots ${tier}: ${dots} dots`);
			expect.soft(dots, 'dark dots on open ground').toBeLessThanOrEqual(MOST_BLADE_DOTS);
		},
	);

	testInOwnBrowser(
		`ambient occlusion keeps the thick field's shade under thin blades on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * BLADES_PAGE_MS);
			const thick = await imageOf(page, sketchPath(BLADES, tier, 'tall'), BLADES_PAGE_MS);
			const shaded = await imageOf(page, sketchPath(BLADES, tier, 'tall&ao'), BLADES_PAGE_MS);
			const shade = meanShade(thick, shaded, bladesField);
			console.log(`BLADES thick ${tier}: shade ${shade.toFixed(4)}`);
			expect
				.soft(Math.abs(shade / THICK_SHADE - 1), "how far the thick field's shade strays")
				.toBeLessThanOrEqual(THICK_STRAY);
		},
	);

	testInOwnBrowser(
		`ambient occlusion draws no blots through a long lens on thin blades on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * BLADES_PAGE_MS);
			const near = await imageOf(page, sketchPath(BLADES, tier, 'zoom'), BLADES_PAGE_MS);
			const blots = darkened(
				near,
				await imageOf(page, sketchPath(BLADES, tier, 'zoom&ao'), BLADES_PAGE_MS),
				{ ...bladesField, y0: 0 },
				BLOT,
			);
			console.log(`BLADES blots ${tier}: ${blots} blots`);
			expect.soft(blots, 'blots through a long lens').toBeLessThanOrEqual(MOST_BLOTS);
		},
	);

	testInOwnBrowser(
		`ambient occlusion shades the narrow gaps between tiles on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const plain = await imageOf(page, sketchPath(GAPS, tier, ''), PAGE_MS);
			const occluded = await imageOf(page, sketchPath(GAPS, tier, 'ao'), PAGE_MS);
			let left = BLADES_SIZE[0] / 2 - 1.5 * TILE_WIDTH;
			for (const wide of GAP_WIDTHS) {
				const x0 = Math.round(left);
				const gap = { x0, y0: GAP_ROWS[0], x1: x0 + wide - 1, y1: GAP_ROWS[1] };
				const taken = Number(meanShade(plain, occluded, gap).toFixed(4));
				console.log(`GAP ${tier}: ${wide} pixels wide, shade ${taken}`);
				expect
					.soft(taken, `the shade of a gap ${wide} pixels wide`)
					.toBeGreaterThanOrEqual(GAP_LEAST);
				left += wide + TILE_WIDTH;
			}
		},
	);

	testInOwnBrowser(
		`ambient occlusion draws no dark dots at the image's edges on ${tier}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const plain = await imageOf(page, pathOf(PLAIN, tier), PAGE_MS);
			for (const name of OCCLUDED) {
				const dots = edgeDots(plain, await imageOf(page, pathOf(name, tier), PAGE_MS));
				expect.soft(dots, `${name} on ${tier}: dark dots at the edges`).toEqual([]);
			}
		},
	);

	testInOwnBrowser(
		`ambient occlusion leaves open floor and wall unshaded and shades a sphere's contact on ${tier}`,
		async ({ page }) => {
			test.setTimeout(5 * PAGE_MS);
			const plain = await imageOf(page, pathOf(PLAIN, tier), PAGE_MS);
			for (const [name, [least, most]] of Object.entries(CONTACT)) {
				const occluded = await imageOf(page, pathOf(name, tier), PAGE_MS);
				const at = (area: Area) => Number(shade(plain, occluded, area).toFixed(4));
				expect
					.soft(at(OPEN_FLOOR), `${name} on ${tier}: open floor`)
					.toBeLessThanOrEqual(OPEN_MOST);
				expect.soft(at(OPEN_WALL), `${name} on ${tier}: open wall`).toBeLessThanOrEqual(OPEN_MOST);
				const contact = at(SPHERE_CONTACT);
				expect.soft(contact, `${name} on ${tier}: sphere contact`).toBeGreaterThanOrEqual(least);
				expect.soft(contact, `${name} on ${tier}: sphere contact`).toBeLessThanOrEqual(most);
			}
			// The scaled runs' occlusion steps are larger, so a flat surface has more chance to occlude
			// itself there. The contact's shade belongs to the full-size run's settings.
			for (const name of SCALED) {
				const occluded = await imageOf(page, pathOf(name, tier), PAGE_MS);
				const at = (area: Area) => Number(shade(plain, occluded, area).toFixed(4));
				expect
					.soft(at(OPEN_FLOOR), `${name} on ${tier}: open floor`)
					.toBeLessThanOrEqual(OPEN_MOST);
				expect.soft(at(OPEN_WALL), `${name} on ${tier}: open wall`).toBeLessThanOrEqual(OPEN_MOST);
			}
		},
	);

	for (const sizes of [LOW_SIZES.slice(0, 3), LOW_SIZES.slice(3)])
		testInOwnBrowser(
			`ambient occlusion keeps a picture one or two pixels wide or high lit on ${tier}: ${sizes.join(', ')}`,
			async ({ page }) => {
				test.setTimeout(sizes.length * 2 * LOW_PAGE_MS);
				for (const size of sizes) {
					const plain = await imageOf(page, pathOf(PLAIN, tier, size), LOW_PAGE_MS);
					const occluded = await imageOf(page, pathOf('ao-wide', tier, size), LOW_PAGE_MS);
					let darkest = 0;
					for (let y = 0; y < plain.height; y++)
						for (let x = 0; x < plain.width; x++)
							darkest = Math.max(darkest, light(plain, x, y) - light(occluded, x, y));
					expect
						.soft(darkest, `ao-wide at ${size} on ${tier}: darkest pixel`)
						.toBeLessThanOrEqual(LOW_MOST);
				}
			},
		);

	testInOwnBrowser(
		`ambient occlusion draws no dots beside the shapes and keeps the bar's front its own on ${tier}`,
		async ({ page }) => {
			test.setTimeout(3 * PAGE_MS);
			const plain = await imageOf(page, pathOf(PLAIN, tier), PAGE_MS);
			for (const name of ['ao-default', 'ao-wide']) {
				const occluded = await imageOf(page, pathOf(name, tier), PAGE_MS);
				expect
					.soft(edgeShapeDots(plain, occluded), `${name} on ${tier}: dots beside the shapes`)
					.toEqual([]);
				expect
					.soft(
						barFrontSpread(plain, occluded),
						`${name} on ${tier}: the wall's occlusion on the bar's front`,
					)
					.toBeLessThan(1.5);
			}
		},
	);
}

for (const tier of TEXT_TIERS) {
	testInOwnBrowser(
		`ambient occlusion keeps the wall behind thin posts light on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * SHAPE_PAGE_MS);
			const plain = await imageOf(page, sketchPath(POSTS, tier, '', SHAPE_SIZE), SHAPE_PAGE_MS);
			const occluded = await imageOf(
				page,
				sketchPath(POSTS, tier, 'ao', SHAPE_SIZE),
				SHAPE_PAGE_MS,
			);
			for (const [k, [front, least]] of POST_LEAST.entries())
				expect
					.soft(
						Number(postKept(plain, occluded, k).toFixed(4)),
						`the wall 2 cm beside the post ${front} m before it`,
					)
					.toBeGreaterThanOrEqual(least);
		},
	);

	for (const [gap, [least, most]] of Object.entries(FLAT_SHADE))
		testInOwnBrowser(
			`ambient occlusion shades a wall ${gap} m above a floor at a low camera angle on ${tier}`,
			async ({ page }) => {
				test.setTimeout(2 * SHAPE_PAGE_MS);
				const [plain, occluded] = [
					await imageOf(page, sketchPath(FLAT, tier, `gap=${gap}`, SHAPE_SIZE), SHAPE_PAGE_MS),
					await imageOf(page, sketchPath(FLAT, tier, `ao&gap=${gap}`, SHAPE_SIZE), SHAPE_PAGE_MS),
				];
				const taken = Number((1 - keptShare(plain, occluded, FLAT_MIDDLE(plain))).toFixed(4));
				expect
					.soft(taken, `the shade of the wall ${gap} m above the floor`)
					.toBeGreaterThanOrEqual(least);
				expect
					.soft(taken, `the shade of the wall ${gap} m above the floor`)
					.toBeLessThanOrEqual(most);
			},
		);
}
