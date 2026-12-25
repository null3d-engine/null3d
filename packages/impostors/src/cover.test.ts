import { describe, expect, test } from 'bun:test';
import { storeOutline } from './bake';
import { matchCover } from './cover';
import { octahedralAtlas } from './octahedral';

const TEXELS = 64;
const RANGE = TEXELS / 8;
const ATLAS = octahedralAtlas(25);
/** The card's half width at which an object stands equally tall from every angle, so no view stretches. */
const ROUND = Math.sqrt(2 / 3);

/** A surface atlas whose views each hold the texels that `covers` names, with outlines stored. */
function atlasOf(covers: (view: number, x: number, y: number) => boolean): Uint8Array {
	const width = ATLAS.columns * TEXELS;
	const color = new Uint8Array(width * ATLAS.rows * TEXELS * 4);
	const surface = new Uint8Array(color.length);
	const facing = new Uint8Array(color.length / 4);
	for (let row = 0; row < ATLAS.rows; row++)
		for (let column = 0; column < ATLAS.columns; column++) {
			const left = column * TEXELS;
			const bottom = (ATLAS.rows - 1 - row) * TEXELS;
			for (let y = 0; y < TEXELS; y++)
				for (let x = 0; x < TEXELS; x++)
					if (covers(row * ATLAS.columns + column, x, y))
						color[((bottom + y) * width + left + x) * 4 + 3] = 255;
			storeOutline(color, surface, facing, width, left, bottom, TEXELS);
		}
	return surface;
}

const inCrown = (x: number, y: number) => Math.hypot(x - 31.5, y - 31.5) < 24;
/** Leaves of two by two texels at places that differ from view to view, over a quarter of a crown. */
const leaves = (view: number, x: number, y: number) => {
	const seed = Math.sin((x >> 1) * 12.9898 + (y >> 1) * 78.233 + view * 37.719) * 43758.5453;
	return inCrown(x, y) && seed - Math.floor(seed) < 0.25;
};

/** The share of a card's points inside the blended outline of three views at equal weights. */
function blended(surface: Uint8Array, views: readonly number[]): number {
	const width = ATLAS.columns * TEXELS;
	let covered = 0;
	for (let y = 0; y < TEXELS; y++)
		for (let x = 0; x < TEXELS; x++) {
			let sum = 0;
			for (const view of views) {
				const row = ATLAS.rows - 1 - Math.floor(view / ATLAS.columns);
				const left = (view % ATLAS.columns) * TEXELS;
				sum += surface[((row * TEXELS + y) * width + left + x) * 4 + 3] as number;
			}
			if (sum / 3 > 127.5) covered++;
		}
	return covered / (TEXELS * TEXELS);
}

describe('matchCover', () => {
	test('gives a crown of loose leaves the cover of its views between them', () => {
		const surface = atlasOf(leaves);
		const before = Uint8Array.from(surface);
		// Cards between three views, on the horizon and above it.
		const cards = [
			[0, 1, 5],
			[1, 5, 6],
			[3, 7, 8],
			[17, 21, 22],
		];
		let due = 0;
		for (let y = 0; y < TEXELS; y++)
			for (let x = 0; x < TEXELS; x++) if (leaves(0, x, y)) due += 1 / (TEXELS * TEXELS);
		const cover = () =>
			cards.reduce((sum, views) => sum + blended(surface, views), 0) / (cards.length * due);
		expect(cover()).toBeGreaterThan(1.2);
		const range = matchCover(surface, ATLAS, TEXELS, RANGE, ROUND);
		expect(range).toBeLessThan(RANGE);
		expect(Math.abs(cover() - 1)).toBeLessThan(0.1);
		// No texel crosses its view's outline, and none inside it changes.
		for (let at = 3; at < surface.length; at += 4) {
			const was = before[at] as number;
			if (was > 127) expect(surface[at]).toBe(was);
			else expect(surface[at] as number).toBeLessThanOrEqual(was);
		}
	});

	test('keeps most of the wide fall-off about a solid object', () => {
		const surface = atlasOf((_, x, y) => inCrown(x, y));
		expect(matchCover(surface, ATLAS, TEXELS, RANGE, ROUND)).toBeGreaterThan(RANGE * 0.7);
	});

	test('leaves a grid with a single line of views, and an empty atlas, as they are', () => {
		const line = new Uint8Array(3 * 16 * 16 * 4).fill(100);
		expect(matchCover(line, { columns: 3, rows: 1 }, 16, 2, ROUND)).toBe(2);
		expect(line.every((value) => value === 100)).toBe(true);
		const empty = new Uint8Array(4 * 16 * 16 * 4);
		expect(matchCover(empty, { columns: 2, rows: 2 }, 16, 2, ROUND)).toBe(2);
	});
});
