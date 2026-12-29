import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { Document } from '@gltf-transform/core';
import { ktx2Header } from '../../../../tests/lib/basis-transcoder.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { encodePng } from '../png.js';
import { cutCover, cutLevels } from './cut-levels.js';
import { CUTOFF_KEY, decodeKtx2, encodePixels, encodeTexture, keyValue } from './encoder.js';
import { encodeOnce } from './encoder-pool.js';
import { resizeImage } from './images.js';
import { encodeTextures, maskCutoffs } from './textures.js';

// Texture encodes take seconds each on a busy machine or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

/** The cutoff of the masked materials here. */
const CUTOFF = 0.5;

/**
 * A square card of upright leaves, each `leaf` texels wide in every `gap` texels: solid leaves on
 * clear ground of the same color.
 */
function leaves(side: number, leaf: number, gap: number) {
	const data = new Uint8Array(side * side * 4);
	for (let y = 0; y < side; y++)
		for (let x = 0; x < side; x++)
			data.set([90, 140 + (y % 16), 60, x % gap < leaf ? 255 : 0], (y * side + x) * 4);
	return { width: side, height: side, data };
}

/** A square card of small solid leaves, each at a place, a turn and a size of its own. */
function twigs(side: number) {
	const card = leaves(side, 0, 1);
	let seed = 7;
	const next = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	for (let k = 0; k < (side * side) / 100; k++) {
		const [cx, cy, turn] = [next() * side, next() * side, next() * Math.PI];
		const [long, wide] = [5 + next() * 4, 1 + next() * 0.8];
		for (let y = -9; y <= 9; y++)
			for (let x = -9; x <= 9; x++) {
				const along = (x * Math.cos(turn) + y * Math.sin(turn)) / long;
				const across = (y * Math.cos(turn) - x * Math.sin(turn)) / wide;
				if (along * along + across * across > 1) continue;
				const [u, v] = [Math.floor(cx + x + side) % side, Math.floor(cy + y + side) % side];
				card.data[(v * side + u) * 4 + 3] = 255;
			}
	}
	return card;
}

/** The share that a cut keeps of each level of a KTX2 file. */
async function covers(ktx2: Uint8Array, levels: number, cutoff = CUTOFF) {
	const shares: number[] = [];
	for (let level = 0; level < levels; level++)
		shares.push(cutCover(await decodeKtx2(ktx2, level), cutoff));
	return shares;
}

const job = (image: ReturnType<typeof leaves>) => ({
	bytes: encodePng(image),
	mimeType: 'image/png',
	kind: 'color' as const,
	maxSide: 2048,
});

describe('the levels of a cut map', () => {
	it('read the cover between the texels as a GPU does', () => {
		// One solid column in four: the cut at one half falls halfway to each clear neighbor.
		expect(cutCover(leaves(64, 1, 4), CUTOFF)).toBeCloseTo(0.25, 5);
		// A lower cutoff shows more of the ramp beside the leaf, and a scale does the same.
		expect(cutCover(leaves(64, 1, 4), 0.25)).toBeCloseTo(0.375, 5);
		expect(cutCover(leaves(64, 1, 4), 1)).toBe(0);
	});

	it('keep the share of the full size where a plain average loses every leaf', () => {
		const card = twigs(256);
		const goal = cutCover(card, CUTOFF);
		expect(cutCover(resizeImage(card, 32, 32, true), CUTOFF)).toBeLessThan(goal * 0.5);
		const levels = cutLevels(card, CUTOFF);
		expect(levels.map((level) => level.width)).toEqual([256, 128, 64, 32, 16, 8, 4, 2, 1]);
		expect(levels[0]).toBe(card);
		for (const level of levels.slice(1, 4))
			expect(Math.abs(cutCover(level, CUTOFF) - goal)).toBeLessThan(goal * 0.1);
	});

	it('keep the share of a lower cutoff too, and the colors as they are', () => {
		const card = twigs(256);
		const goal = cutCover(card, 0.2);
		const level = cutLevels(card, 0.2)[3]!;
		expect(Math.abs(cutCover(level, 0.2) - goal)).toBeLessThan(goal * 0.1);
		const plain = resizeImage(card, 32, 32, true);
		const colors = (data: Uint8Array) => data.filter((_, k) => k % 4 !== 3);
		expect(colors(level.data)).toEqual(colors(plain.data));
	});

	it('scale a solid map by nothing', () => {
		for (const level of cutLevels(leaves(32, 16, 16), CUTOFF))
			expect(cutCover(level, CUTOFF)).toBe(1);
	});
});

describe('the encoder on a cut map', () => {
	it('stores ETC1S levels that hold the share, in one file with every level', async () => {
		const card = twigs(256);
		const goal = cutCover(card, CUTOFF);
		const plain = await encodeTexture({ ...job(card), codec: 'etc1s' });
		const cut = await encodeTexture({ ...job(card), codec: 'etc1s', cutoff: CUTOFF });
		expect(ktx2Header(cut.ktx2)).toEqual(ktx2Header(plain.ktx2));
		expect(cut.alpha).toBe(true);
		expect((await covers(plain.ktx2, 4))[3]).toBeLessThan(goal * 0.5);
		for (const share of await covers(cut.ktx2, 4))
			expect(Math.abs(share - goal)).toBeLessThan(goal * 0.15);
		expect(keyValue(cut.ktx2, CUTOFF_KEY)).toBe('0.5');
		expect(keyValue(plain.ktx2, CUTOFF_KEY)).toBeUndefined();
	});

	it('stores UASTC levels that hold the share', async () => {
		const card = twigs(128);
		const goal = cutCover(card, CUTOFF);
		const cut = await encodeTexture({ ...job(card), codec: 'uastc', cutoff: CUTOFF });
		for (const share of await covers(cut.ktx2, 4))
			expect(Math.abs(share - goal)).toBeLessThan(goal * 0.15);
	});

	it('leaves a map with no clear texel, and one level alone, as they were', async () => {
		const solid = leaves(32, 16, 16);
		const plain = await encodeTexture({ ...job(solid), codec: 'etc1s' });
		const cut = await encodeTexture({ ...job(solid), codec: 'etc1s', cutoff: CUTOFF });
		expect(cut.ktx2).toEqual(plain.ktx2);
		const one = await encodePixels(leaves(32, 3, 16), 'color', 'etc1s', false, CUTOFF);
		expect(ktx2Header(one).levels).toBe(1);
	});

	it('encodes one image once for each cutoff', async () => {
		let runs = 0;
		const once = encodeOnce(async () => {
			runs++;
			return {} as never;
		});
		const image = { ...job(leaves(16, 3, 16)), codec: 'etc1s' as const };
		await Promise.all([
			once(image),
			once({ ...image, cutoff: 0.5 }),
			once({ ...image, cutoff: 0.2 }),
		]);
		await once({ ...image, cutoff: 0.5 });
		expect(runs).toBe(3);
	});
});

describe('a model of cut maps', () => {
	/** A model whose materials read one card each, or share one, in the alpha modes given. */
	function model(...modes: ('MASK' | 'BLEND' | 'OPAQUE')[]) {
		const doc = new Document();
		const card = doc
			.createTexture('card')
			.setMimeType('image/png')
			.setImage(encodePng(leaves(128, 3, 16)));
		const materials = modes.map((mode, k) =>
			doc
				.createMaterial(`${mode} ${k}`)
				.setAlphaMode(mode)
				.setAlphaCutoff(0.5 - k * 0.1)
				.setBaseColorTexture(card),
		);
		return { doc, card, materials };
	}

	it('gives a map the lowest cutoff of the masked materials that read it', () => {
		const { doc, card } = model('MASK', 'MASK');
		expect(maskCutoffs(doc).get(card)).toBeCloseTo(0.4, 6);
	});

	it('leaves out a map that a blended or an opaque material reads', () => {
		expect(maskCutoffs(model('BLEND').doc).size).toBe(0);
		expect(maskCutoffs(model('OPAQUE').doc).size).toBe(0);
		expect(maskCutoffs(model('MASK', 'BLEND').doc).size).toBe(0);
	});

	it('leaves out a map that another slot reads as well', () => {
		const { doc, card, materials } = model('MASK');
		materials[0]!.setMetallicRoughnessTexture(card);
		expect(maskCutoffs(doc).size).toBe(0);
	});

	it('hands the cutoff to the encoder', async () => {
		const encode = async (mode: 'MASK' | 'BLEND') => {
			const { files } = await encodeTextures(model(mode).doc, {
				encode: encodeTexture,
				maxSide: 2048,
				quality: 'size',
				folder: 'textures',
				roughnessBake: true,
			});
			return [...files.values()][0]!;
		};
		expect((await covers(await encode('MASK'), 4))[3]).toBeGreaterThan(0.1);
		expect((await covers(await encode('BLEND'), 4))[3]).toBe(0);
	});
});
