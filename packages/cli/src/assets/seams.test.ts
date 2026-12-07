// The seam rule's two windows: the island ranges it widens across a repeating border, and the
// mean of a block that a non-power-of-two image cuts at its edge. Both tests are written so that
// a rule that reads the window as if the texture did not repeat, or that divides a partial block
// as if it were whole, gives the other answer.
import { describe, expect, it } from 'bun:test';
import { chebyshevWalk, INSIDE, strayTexels } from './seams.js';

/** RGBA pixels of one color. */
const pixels = (width: number, height: number, color: number[]) => {
	const data = new Uint8Array(width * height * 4);
	for (let t = 0; t < width * height; t++) data.set(color, t * 4);
	return { width, height, data };
};

/** A copy of some pixels. */
const copy = (image: ReturnType<typeof pixels>) => ({ ...image, data: image.data.slice() });

describe('the seam rule', () => {
	it('reads an island across a repeating border in the range of a texel beside it', () => {
		// An island at the left edge, and a bright gutter texel at the right edge whose fill is black.
		// Across the border the texel is one step from the island, so level 0 reads it. Its level-1
		// range must wrap to the island's block at column 0; without the wrap the range is empty and
		// the texel counts as stray.
		const width = 8;
		const height = 8;
		const islands = new Uint8Array(width * height);
		islands[3 * width + 0] = 1;
		islands[3 * width + 1] = 1;
		const bright = [200, 200, 200, 255];
		const source = pixels(width, height, [0, 0, 0, 255]);
		const padded = copy(source);
		for (const t of [3 * width, 3 * width + 1, 3 * width + 7]) source.data.set(bright, t * 4);
		const wrap = { x: true, y: false };
		const distance = chebyshevWalk(islands, width, height, wrap);
		const reach = { level: 0, texels: 1 };
		const within = strayTexels(source, padded, islands, distance, reach, wrap, 32, false);
		expect(within.texels[3 * width + 7]).toBe(0);
		const closed = strayTexels(source, padded, islands, distance, reach, INSIDE, 32, false);
		expect(closed.texels[3 * width + 7]).toBe(1);
	});

	it('divides the mean of a partial edge block by the texels it holds', () => {
		// A 9-texel-wide image: column 8 is the only texel of its 2 x 2 block at level 1. A bright
		// texel there, black after the fill, is two texels from the island at column 6, so level 1
		// reads it. Its block mean is the texel's own color; a whole-block divisor quarters it, which
		// puts it outside the island's color and makes it stray.
		const width = 9;
		const height = 2;
		const islands = new Uint8Array(width * height);
		islands[0 * width + 6] = 1;
		islands[1 * width + 6] = 1;
		const bright = [200, 200, 200, 255];
		const source = pixels(width, height, [0, 0, 0, 255]);
		const padded = copy(source);
		for (const t of [0 * width + 6, 1 * width + 6, 0 * width + 8, 1 * width + 8])
			source.data.set(bright, t * 4);
		const distance = chebyshevWalk(islands, width, height, INSIDE);
		const reach = { level: 1, texels: 3 };
		// A noise of 16 keeps the whole-block mean's move above it, so the range test alone decides.
		const stray = strayTexels(source, padded, islands, distance, reach, INSIDE, 16, false);
		expect(stray.texels[0 * width + 8]).toBe(0);
		expect(stray.texels[1 * width + 8]).toBe(0);
	});
});
