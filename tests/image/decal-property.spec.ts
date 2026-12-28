// Decals that change the surface under them: a multiply decal darkens or tints the lit wall and
// keeps its texture, light and shading; a gloss decal adds only its specular reflection and keeps
// the wall's colour and texture; a stain does both. The sketch draws a checker wall lit straight
// on, with a bare run, so each mode is compared with the same wall without a decal:
// - outside the decal every pixel stays as it was;
// - inside, the checker's light-to-dark contrast stays, so the wall keeps its own texture;
// - a multiply decal darkens every sample by its colour, in linear light, and adds no highlight;
// - a gloss decal leaves the samples' light as it was and adds light at the center, where its
//   reflection of the light falls;
// - a stain darkens its samples like a multiply decal and adds a gloss highlight at the center.
// The pages pin no anti-aliasing or tone curve and a render scale of 1, so an edge pixel is a wall
// or checker pixel and a linear pixel ratio is the tint's own ratio on every tier.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

const TIERS = ['webgpu', 'compat', 'webgl2'] as const;
type Tier = (typeof TIERS)[number];
const SKETCH = '/tests/pages/sketches/decal-property-sketch.ts';
const [WIDTH, HEIGHT] = [640, 360];
/** The camera's fov and distance from the wall, as the sketch places them. */
const FOV = 45;
const DISTANCE = 5;
/** Pixels across one world unit at the wall. */
const SCALE = HEIGHT / 2 / (Math.tan((FOV * Math.PI) / 360) * DISTANCE);
/** Half the decal's width and height in world units, from its box's scale. */
const HALF = 1.2;
/** Half the decal in pixels, rounded up, with the margin the outside check leaves it. */
const HALF_PIXELS = Math.ceil(HALF * SCALE) + 2;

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

async function imageOf(page: Page, tier: Tier, mode?: string): Promise<Image> {
	const sketch = mode === undefined ? SKETCH : `${SKETCH}?decal=${mode}`;
	const path = `/tests/pages/image.html?gpu=${tier}&hold=0&preset=high&antialias=none&size=${WIDTH}x${HEIGHT}&sketch=${encodeURIComponent(sketch)}`;
	await page.goto(path);
	const frame = await pageResult<Frame>(page, 120_000);
	expect(frame.error).toBeUndefined();
	return {
		width: frame.width,
		height: frame.height,
		pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')),
	};
}

/** The linear value of an sRGB byte. */
const linear = (byte: number) => {
	const v = byte / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** The linear red, green and blue of pixel `x, y`. */
function texel(image: Image, x: number, y: number): [number, number, number] {
	const at = 4 * (Math.round(y) * image.width + Math.round(x));
	return [
		linear(image.pixels[at] ?? 0),
		linear(image.pixels[at + 1] ?? 0),
		linear(image.pixels[at + 2] ?? 0),
	];
}

/** A world point on the wall as the sketch's camera places it. */
function at(worldX: number, worldY: number): [number, number] {
	return [WIDTH / 2 + worldX * SCALE, HEIGHT / 2 - worldY * SCALE];
}

/** The mean linear colour around a world point on the wall, over a small square. */
function mean(image: Image, worldX: number, worldY: number, radius = 2): [number, number, number] {
	const [cx, cy] = at(worldX, worldY);
	const sum = [0, 0, 0];
	let count = 0;
	for (let y = Math.round(cy) - radius; y <= Math.round(cy) + radius; y++)
		for (let x = Math.round(cx) - radius; x <= Math.round(cx) + radius; x++) {
			const rgb = texel(image, x, y);
			for (let c = 0; c < 3; c++) sum[c] = (sum[c] ?? 0) + (rgb[c] ?? 0);
			count++;
		}
	return [(sum[0] ?? 0) / count, (sum[1] ?? 0) / count, (sum[2] ?? 0) / count];
}

/** The luminance of a linear colour. */
const luma = (rgb: readonly number[]) =>
	0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0);

/** The most that any pixel outside the decal's square differs from the bare wall, in levels. */
function outsideChange(plain: Image, marked: Image): number {
	let most = 0;
	let where = '';
	const cx = WIDTH / 2;
	const cy = HEIGHT / 2;
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			if (Math.abs(x - cx) <= HALF_PIXELS && Math.abs(y - cy) <= HALF_PIXELS) continue;
			const i = 4 * (y * WIDTH + x);
			for (let c = 0; c < 3; c++) {
				const diff = Math.abs((plain.pixels[i + c] ?? 0) - (marked.pixels[i + c] ?? 0));
				if (diff > most) {
					most = diff;
					where = `${x},${y} channel ${c}: ${plain.pixels[i + c]} against ${marked.pixels[i + c]}`;
				}
			}
		}
	return most > 2 ? Number(`${most} at ${where}`) : most;
}

/** The linear tint of `color`, from its sRGB bytes. */
function tintOf(color: readonly [number, number, number]): [number, number, number] {
	return [linear(color[0]), linear(color[1]), linear(color[2])];
}

/** Samples on the two checker squares inside the decal, far from its center highlight. */
const LIGHT: readonly [number, number] = [0.95, 0.9];
const DARK: readonly [number, number] = [-0.95, 0.9];
/** The tint that the sketch gives the multiply and stain decals, '#b07050'. */
const TINT = tintOf([0xb0, 0x70, 0x50]);

/** The light and dark samples of a bare wall and of one with a decal, and their contrasts. */
function samples(plain: Image, marked: Image) {
	const light = mean(marked, ...LIGHT);
	const dark = mean(marked, ...DARK);
	const bareLight = mean(plain, ...LIGHT);
	const bareDark = mean(plain, ...DARK);
	const contrast = (l: readonly number[], d: readonly number[]) =>
		luma(l) / Math.max(luma(d), 1e-6);
	return {
		light,
		dark,
		bareLight,
		bareDark,
		plainContrast: contrast(bareLight, bareDark),
		contrast: contrast(light, dark),
	};
}

/** The most linear luminance that the highlight adds over the bare wall, around the center. */
function highlightGain(plain: Image, marked: Image): number {
	let most = 0;
	for (let y = Math.round(HEIGHT / 2) - 4; y <= Math.round(HEIGHT / 2) + 4; y++)
		for (let x = Math.round(WIDTH / 2) - 4; x <= Math.round(WIDTH / 2) + 4; x++) {
			const markedHere = texel(marked, x, y);
			const bare = texel(plain, x, y);
			most = Math.max(most, luma(markedHere) - luma(bare));
		}
	return most;
}

/** The linear colour at the center of an image, as the average of a small square. */
function center(image: Image): [number, number, number] {
	return mean(image, 0, 0);
}

test('decal multiply darkens the lit wall and keeps its texture', async ({ page }) => {
	test.setTimeout(240_000);
	for (const tier of TIERS) {
		const plain = await imageOf(page, tier);
		const marked = await imageOf(page, tier, 'multiply');
		const s = samples(plain, marked);
		expect(s.plainContrast, `${tier}: the bare wall shows its checker`).toBeGreaterThan(1.5);
		const outside = outsideChange(plain, marked);
		expect(typeof outside, `${tier}: outside the decal (${outside})`).toBe('number');
		expect(outside, `${tier}: outside the decal`).toBeLessThanOrEqual(2);
		expect(
			Math.abs(s.contrast / s.plainContrast - 1),
			`${tier}: the checker keeps its contrast (${s.contrast} against ${s.plainContrast})`,
		).toBeLessThan(0.12);
		for (const [name, sample, bare] of [
			['light', s.light, s.bareLight],
			['dark', s.dark, s.bareDark],
		] as const) {
			for (let c = 0; c < 3; c++) {
				const ratio =
					(sample[c] as number) / Math.max(bare[c] as number, 1e-6) / (TINT[c] as number);
				expect(
					Math.abs(ratio - 1),
					`${tier}: the ${name} sample channel ${c} darkens by the tint (${ratio})`,
				).toBeLessThan(0.15);
			}
		}
		// The multiply decal adds no highlight: its center darkens by the tint too.
		const gain = highlightGain(plain, marked);
		expect(gain, `${tier}: multiply adds no highlight (${gain})`).toBeLessThan(0.02);
	}
});

test('decal gloss adds only its specular reflection and keeps the wall colour', async ({
	page,
}) => {
	test.setTimeout(240_000);
	for (const tier of TIERS) {
		const plain = await imageOf(page, tier);
		const marked = await imageOf(page, tier, 'gloss');
		const s = samples(plain, marked);
		expect(s.plainContrast, `${tier}: the bare wall shows its checker`).toBeGreaterThan(1.5);
		const outside = outsideChange(plain, marked);
		expect(typeof outside, `${tier}: outside the decal (${outside})`).toBe('number');
		expect(outside, `${tier}: outside the decal`).toBeLessThanOrEqual(2);
		expect(
			Math.abs(s.contrast / s.plainContrast - 1),
			`${tier}: the checker keeps its contrast (${s.contrast} against ${s.plainContrast})`,
		).toBeLessThan(0.12);
		for (const [name, sample, bare] of [
			['light', s.light, s.bareLight],
			['dark', s.dark, s.bareDark],
		] as const) {
			for (let c = 0; c < 3; c++) {
				const ratio = (sample[c] as number) / Math.max(bare[c] as number, 1e-6);
				expect(
					Math.abs(ratio - 1),
					`${tier}: the ${name} sample channel ${c} keeps its colour (${ratio})`,
				).toBeLessThan(0.12);
			}
		}
		const gain = highlightGain(plain, marked);
		expect(gain, `${tier}: the gloss adds a highlight (${gain})`).toBeGreaterThan(0.05);
	}
});

test('decal stain darkens the lit wall and adds its gloss', async ({ page }) => {
	test.setTimeout(240_000);
	for (const tier of TIERS) {
		const plain = await imageOf(page, tier);
		const multiply = await imageOf(page, tier, 'multiply');
		const marked = await imageOf(page, tier, 'stain');
		const s = samples(plain, marked);
		const outside = outsideChange(plain, marked);
		expect(typeof outside, `${tier}: outside the decal (${outside})`).toBe('number');
		expect(outside, `${tier}: outside the decal`).toBeLessThanOrEqual(2);
		expect(
			Math.abs(s.contrast / s.plainContrast - 1),
			`${tier}: the checker keeps its contrast (${s.contrast} against ${s.plainContrast})`,
		).toBeLessThan(0.12);
		for (const [name, sample, bare] of [
			['light', s.light, s.bareLight],
			['dark', s.dark, s.bareDark],
		] as const) {
			for (let c = 0; c < 3; c++) {
				const ratio =
					(sample[c] as number) / Math.max(bare[c] as number, 1e-6) / (TINT[c] as number);
				expect(
					Math.abs(ratio - 1),
					`${tier}: the ${name} sample channel ${c} darkens by the tint (${ratio})`,
				).toBeLessThan(0.15);
			}
		}
		const gain = highlightGain(plain, marked);
		expect(gain, `${tier}: the stain adds its gloss (${gain})`).toBeGreaterThan(0.05);
		// The gloss joins the darkened surface: the stain's center is brighter than the multiply's.
		const stained = luma(center(marked));
		const tinted = luma(center(multiply));
		expect(
			stained - tinted,
			`${tier}: the stain's gloss brightens the multiply (${stained} against ${tinted})`,
		).toBeGreaterThan(0.03);
	}
});
