import { describe, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ktx2Header } from '../../../../tests/lib/basis-transcoder.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { run as assets } from '../assets.js';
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

/** The leaves of a card: how long and wide they are at least, and the texels of the card for each. */
interface Leaf {
	readonly long: number;
	readonly wide: number;
	readonly texels: number;
}

const TWIGS: Leaf = { long: 5, wide: 1, texels: 100 };
const NEEDLES: Leaf = { long: 12, wide: 0.7, texels: 300 };

/** A square card of small solid leaves, each at a place, a turn and a size of its own. */
function twigs(side: number, leaf = TWIGS) {
	const card = leaves(side, 0, 1);
	let seed = 7;
	const next = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	const reach = Math.ceil(leaf.long * 1.8);
	for (let k = 0; k < Math.floor((side * side) / leaf.texels); k++) {
		const [cx, cy, turn] = [next() * side, next() * side, next() * Math.PI];
		const [long, wide] = [leaf.long * (1 + next() * 0.8), leaf.wide * (1 + next() * 0.8)];
		for (let y = -reach; y <= reach; y++)
			for (let x = -reach; x <= reach; x++) {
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
		const levels = cutLevels(card, [CUTOFF]);
		expect(levels.map((level) => level.width)).toEqual([256, 128, 64, 32, 16, 8, 4, 2, 1]);
		expect(levels[0]).toBe(card);
		for (const level of levels.slice(1, 4))
			expect(Math.abs(cutCover(level, CUTOFF) - goal)).toBeLessThan(goal * 0.04);
	});

	it('keep the share of even leaves on every level of a large map', () => {
		// On a small level of such a map every texel holds nearly the same alpha, so one step of the
		// scale moves half of the leaves past the cutoff.
		for (const card of [twigs(512), twigs(1024), twigs(1024, NEEDLES)]) {
			const goal = cutCover(card, CUTOFF);
			const shares = cutLevels(card, [CUTOFF])
				.filter((level) => level.width > 8)
				.map((level) => cutCover(level, CUTOFF) / goal);
			expect(shares.length).toBe(Math.log2(card.width) - 3);
			expect(Math.min(...shares)).toBeGreaterThan(0.95);
			expect(Math.max(...shares)).toBeLessThan(1.05);
		}
	});

	it('move the alpha of the smallest levels away from the cutoff, more at each level', () => {
		// Half of the map lies a little over the cutoff and half a little under, so no level scales.
		const card = leaves(64, 32, 64);
		for (let at = 3; at < card.data.length; at += 4) card.data[at] = card.data[at] ? 129 : 126;
		const levels = cutLevels(card, [CUTOFF]);
		// Half a step rounds up. The alphas start 1.5 steps from the cutoff, which lies at 127.5.
		const alphas = (width: number) => {
			const { data } = levels.find((level) => level.width === width)!;
			return [data[3], data[(width - 1) * 4 + 3]];
		};
		expect(alphas(16)).toEqual([129, 126]);
		expect(alphas(8)).toEqual([131, 125]);
		expect(alphas(4)).toEqual([140, 116]);
		expect(alphas(2)).toEqual([176, 80]);
	});

	it('never show less than a plain level, where a low cutoff shows more than the full size', () => {
		const card = twigs(256);
		const levels = cutLevels(card, [0.2]);
		for (const [k, level] of levels.entries()) {
			const plain = resizeImage(card, level.width, level.height, true);
			for (let at = 3; at < plain.data.length; at += 4)
				if (plain.data[at]! >= 51 && level.data[at]! < 51)
					throw new Error(`level ${k} lost a texel`);
		}
		// An even level just under the cutoff stays as it is too.
		const even = cutLevels(leaves(64, 1, 4), [0.26])[2]!;
		expect(even.data[(5 * 16 + 5) * 4 + 3]).toBe(64);
		// The plain level already keeps more than the full size, so it stays as it is.
		const plain = resizeImage(card, 32, 32, true);
		expect(cutCover(plain, 0.2)).toBeGreaterThan(cutCover(card, 0.2));
		expect(levels[3]!.data.filter((_, k) => k % 4 === 3)).toEqual(
			plain.data.filter((_, k) => k % 4 === 3),
		);
	});

	it('give a clear texel the color of the map there, and the others the mean of the leaves', () => {
		const card = leaves(64, 4, 16);
		// Blue ground beside green leaves: a clear texel of a level keeps the blue.
		for (let at = 0; at < card.data.length; at += 4)
			if (card.data[at + 3] === 0) card.data.set([20, 30, 200], at);
		const level = cutLevels(card, [CUTOFF])[1]!;
		const at = (x: number) => [...level.data.subarray(x * 4, x * 4 + 4)];
		expect(at(5)).toEqual([20, 30, 200, 0]);
		expect(at(1)[2]).toBe(60);
	});

	it('grow no alpha by more than eight times', () => {
		// Specks on a clear map, twice as many in one corner, whose mean needs 16 times to show.
		const card = leaves(128, 0, 1);
		for (let y = 0; y < 128; y += 8)
			for (let x = 0; x < 128; x += 8) {
				card.data[(y * 128 + x) * 4 + 3] = 255;
				if (x < 16 && y < 16) card.data[((y + 4) * 128 + x + 4) * 4 + 3] = 255;
			}
		for (const level of cutLevels(card, [CUTOFF]).slice(1)) {
			const plain = resizeImage(card, level.width, level.height, true);
			for (let at = 3; at < plain.data.length; at += 4)
				expect(level.data[at]!).toBeLessThanOrEqual(plain.data[at]! * 8);
		}
	});

	it('keep an even level clear of the cutoff, since a texture format moves the alpha', async () => {
		// Seven solid columns in eight: from the fourth level on, every texel holds the same alpha.
		const card = leaves(128, 7, 8);
		const [, , , level] = cutLevels(card, [0.9]);
		for (let at = 3; at < level!.data.length; at += 4)
			expect(level!.data[at]!).toBeGreaterThanOrEqual(0.9 * 255 + 2);
		const ktx2 = await encodePixels(card, 'color', 'etc1s', true, [0.9]);
		for (const share of (await covers(ktx2, 7, 0.9)).slice(3)) expect(share).toBeGreaterThan(0.9);
	});

	it('scale a solid map by nothing', () => {
		for (const level of cutLevels(leaves(32, 16, 16), [CUTOFF]))
			expect(cutCover(level, CUTOFF)).toBe(1);
	});
});

describe('the encoder on a cut map', () => {
	it('stores ETC1S levels that hold the share, in one file with every level', async () => {
		const card = twigs(256);
		const goal = cutCover(card, CUTOFF);
		const plain = await encodeTexture({ ...job(card), codec: 'etc1s' });
		const cut = await encodeTexture({ ...job(card), codec: 'etc1s', cutoffs: [CUTOFF] });
		expect(ktx2Header(cut.ktx2)).toEqual(ktx2Header(plain.ktx2));
		expect(cut.alpha).toBe(true);
		expect((await covers(plain.ktx2, 4))[3]).toBeLessThan(goal * 0.5);
		for (const share of await covers(cut.ktx2, 4))
			expect(Math.abs(share - goal)).toBeLessThan(goal * 0.15);
		expect(keyValue(cut.ktx2, CUTOFF_KEY)).toBe('0.5');
		expect(keyValue(plain.ktx2, CUTOFF_KEY)).toBeUndefined();
	});

	it('spends the bits of ETC1S levels on the colors that the eye sees best', async () => {
		// Noise of every color is more than ETC1S can hold. The encoder's rule for colors keeps the
		// green, which carries most of the light. Its rule for data spreads the loss over all three.
		const card = leaves(64, 5, 16);
		let seed = 7;
		for (let at = 0; at < card.data.length; at++)
			if (at % 4 !== 3) {
				seed = (seed * 16807) % 2147483647;
				card.data[at] = seed % 256;
			}
		const light = async (cutoffs?: number[]) => {
			const { data } = await decodeKtx2(
				await encodePixels(card, 'color', 'etc1s', true, cutoffs),
				0,
			);
			let sum = 0;
			for (let at = 0; at < data.length; at += 4) {
				const off = (k: number) => data[at + k]! - card.data[at + k]!;
				sum += (0.2126 * off(0) + 0.7152 * off(1) + 0.0722 * off(2)) ** 2;
			}
			return Math.sqrt(sum / (data.length / 4));
		};
		expect(await light([CUTOFF])).toBeLessThan((await light()) * 1.2);
	});

	it('stores UASTC levels that hold the share', async () => {
		const card = twigs(128);
		const goal = cutCover(card, CUTOFF);
		const cut = await encodeTexture({ ...job(card), codec: 'uastc', cutoffs: [CUTOFF] });
		for (const share of await covers(cut.ktx2, 4))
			expect(Math.abs(share - goal)).toBeLessThan(goal * 0.15);
	});

	it('leaves a map with no clear texel, and one level alone, as they were', async () => {
		const solid = leaves(32, 16, 16);
		const plain = await encodeTexture({ ...job(solid), codec: 'etc1s' });
		const cut = await encodeTexture({ ...job(solid), codec: 'etc1s', cutoffs: [CUTOFF] });
		expect(cut.ktx2).toEqual(plain.ktx2);
		const one = await encodePixels(leaves(32, 3, 16), 'color', 'etc1s', false, [CUTOFF]);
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
			once({ ...image, cutoffs: [0.5] }),
			once({ ...image, cutoffs: [0.2] }),
		]);
		await once({ ...image, cutoffs: [0.5] });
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

	it('gives a map the cutoff of each masked material that reads it', () => {
		const { doc, card } = model('MASK', 'MASK');
		expect(maskCutoffs(doc).get(card)).toEqual([0.4, 0.5]);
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

describe('no level loses what a plain level keeps', () => {
	/** A cloth: solid, with small holes in about one texel of a hundred. */
	function cloth(width: number, height = width) {
		const data = new Uint8Array(width * height * 4).fill(180);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++)
				data[(y * width + x) * 4 + 3] = x % 20 < 2 && y % 20 < 2 ? 0 : 255;
		return { width, height, data };
	}

	/** The encoded map of a model whose materials cut one map, each at a cutoff and with a factor. */
	async function encoded(
		image: ReturnType<typeof cloth>,
		materials: readonly { cutoff: number; factor?: number; name?: string }[],
		options: Partial<Parameters<typeof encodeTextures>[1]> = {},
	) {
		const doc = new Document();
		const map = doc.createTexture('map').setMimeType('image/png').setImage(encodePng(image));
		for (const { cutoff, factor = 1, name = 'cloth' } of materials)
			doc
				.createMaterial(name)
				.setAlphaMode('MASK')
				.setAlphaCutoff(cutoff)
				.setBaseColorFactor([1, 1, 1, factor])
				.setBaseColorTexture(map);
		const { files } = await encodeTextures(doc, {
			encode: encodeTexture,
			maxSide: 2048,
			quality: 'size',
			folder: 'textures',
			roughnessBake: true,
			...options,
		});
		return [...files.values()][0]!;
	}

	for (const cutoff of [0.3, 0.33, 0.5, 0.55, 0.75])
		it(`a cloth keeps every level at a cutoff of ${cutoff}`, async () => {
			const ktx2 = await encoded(cloth(256), [{ cutoff }]);
			for (const share of await covers(ktx2, 9, cutoff)) expect(share).toBeGreaterThan(0.9);
		});

	it('two cutoffs on one map both keep their share', async () => {
		const solid = await encoded(cloth(256), [{ cutoff: 0.3 }, { cutoff: 0.6 }]);
		for (const cutoff of [0.3, 0.6])
			for (const share of await covers(solid, 9, cutoff)) expect(share).toBeGreaterThan(0.9);
		const card = twigs(256);
		const leafy = await encoded(card, [{ cutoff: 0.3 }, { cutoff: 0.6 }]);
		for (const cutoff of [0.3, 0.6])
			for (const share of (await covers(leafy, 5, cutoff)).slice(1))
				expect(share).toBeGreaterThan(cutCover(card, cutoff) * 0.85);
		// An even veil shows whole at the one and not at all at the other, down to the last level.
		const veil = leaves(64, 1, 1);
		for (let at = 3; at < veil.data.length; at += 4) veil.data[at] = 115;
		for (const level of cutLevels(veil, [0.6, 0.3]))
			expect([cutCover(level, 0.3), cutCover(level, 0.6)]).toEqual([1, 0]);
	});

	it("a base color factor's alpha counts in the cut", async () => {
		// The engine cuts the map's alpha times the factor's, so the map itself is cut at 0.5 / 0.9.
		const solid = await encoded(cloth(256), [{ cutoff: 0.5, factor: 0.9 }]);
		for (const share of await covers(solid, 9, 0.5 / 0.9)) expect(share).toBeGreaterThan(0.9);
		const card = twigs(256);
		const goal = cutCover(card, 0.8);
		const leafy = await encoded(card, [{ cutoff: 0.4, factor: 0.5 }]);
		for (const share of (await covers(leafy, 5, 0.8)).slice(1))
			expect(Math.abs(share - goal)).toBeLessThan(goal * 0.15);
	});

	it('a map that the texture limit shrinks keeps the share of its source', async () => {
		const card = twigs(512);
		const goal = cutCover(card, CUTOFF);
		expect(cutCover(resizeImage(card, 64, 64, true), CUTOFF)).toBeLessThan(goal * 0.5);
		const ktx2 = await encoded(card, [{ cutoff: CUTOFF }], { maxSide: 64, quality: 'high' });
		expect(ktx2Header(ktx2).width).toBe(64);
		for (const share of await covers(ktx2, 2))
			expect(Math.abs(share - goal)).toBeLessThan(goal * 0.15);
	});

	it('a level of four texels shows one of them', () => {
		// The leaf fills a seventh of the map, in one quarter of it.
		const card = leaves(64, 0, 1);
		for (let y = 4; y < 28; y++) for (let x = 4; x < 28; x++) card.data[(y * 64 + x) * 4 + 3] = 255;
		const level = cutLevels(card, [CUTOFF]).at(-2)!;
		expect(cutCover(level, CUTOFF)).toBeGreaterThan(0);
	});

	it('the smallest levels hold the share, and never fill up', async () => {
		const card = twigs(256);
		const goal = cutCover(card, CUTOFF);
		for (const quality of ['size', 'high'] as const) {
			const shares = await covers(await encoded(card, [{ cutoff: CUTOFF }], { quality }), 9);
			for (const share of shares.slice(0, 8)) {
				expect(share).toBeGreaterThan(goal * 0.6);
				expect(share).toBeLessThan(goal * 1.5);
			}
			// The last level is one texel, which shows whole or not at all.
			expect(shares[8]).toBe(0);
		}
	});

	it('UASTC takes the levels too', async () => {
		const card = twigs(256);
		const ktx2 = await encoded(card, [{ cutoff: CUTOFF }], { quality: 'high' });
		expect((await covers(ktx2, 4))[3]).toBeGreaterThan(cutCover(card, CUTOFF) * 0.85);
	});

	it('a map that is not square keeps its sizes, its colors and its cover in both formats', async () => {
		for (const quality of ['size', 'high'] as const)
			for (const [width, height] of [
				[256, 32],
				[32, 256],
			] as const) {
				const image = cloth(width, height);
				for (let at = 0; at < image.data.length; at += 4) image.data.set([40, 120, 60], at);
				const ktx2 = await encoded(image, [{ cutoff: CUTOFF }], { quality });
				expect(ktx2Header(ktx2)).toMatchObject({ width, height, levels: 9 });
				for (let level = 0; level < 9; level++) {
					const read = await decodeKtx2(ktx2, level);
					expect(read.srgb).toBe(true);
					expect(cutCover(read, CUTOFF)).toBeGreaterThan(0.9);
					for (const [channel, value] of [40, 120, 60].entries())
						expect(Math.abs(read.data[channel]! - value)).toBeLessThan(12);
				}
			}
	});

	it('leaves the materials that it is told to leave, by name or all', async () => {
		const card = twigs(256);
		const needles = [{ cutoff: CUTOFF, name: 'needles' }];
		const third = async (plainCutOuts: 'all' | string[]) =>
			(await covers(await encoded(card, needles, { plainCutOuts }), 4))[3]!;
		const goal = cutCover(card, CUTOFF);
		expect(await third(['cloth'])).toBeGreaterThan(goal * 0.85);
		expect(await third(['needles'])).toBeLessThan(goal * 0.5);
		expect(await third('all')).toBeLessThan(goal * 0.5);
	});

	it('names a material that it was told to leave and did not find', async () => {
		const scratch = mkdtempSync(join(tmpdir(), 'null3d-cut-outs-'));
		const log = spyOn(console, 'log').mockImplementation(() => {});
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const doc = new Document();
			const map = doc
				.createTexture('map')
				.setMimeType('image/png')
				.setImage(encodePng(leaves(16, 3, 16)));
			for (const [name, mode] of [
				['needles', 'MASK'],
				['glass', 'BLEND'],
			] as const)
				doc.createMaterial(name).setAlphaMode(mode).setBaseColorTexture(map);
			const buffer = doc.createBuffer();
			const place = doc
				.createAccessor()
				.setType('VEC3')
				.setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
				.setBuffer(buffer);
			const mesh = doc.createMesh();
			for (const material of doc.getRoot().listMaterials())
				mesh.addPrimitive(
					doc.createPrimitive().setAttribute('POSITION', place).setMaterial(material),
				);
			doc.createScene().addChild(doc.createNode().setMesh(mesh));
			const input = join(scratch, 'plant.glb');
			writeFileSync(input, await new NodeIO().writeBinary(doc));
			const said = async (...names: string[]) => {
				error.mockClear();
				const out = join(scratch, 'out');
				expect(await assets(['optimize', input, out, '--jobs', '1', ...names])).toBe(0);
				return error.mock.calls.map(([line]) => String(line));
			};
			expect(await said()).toEqual([]);
			expect(await said('--plain-cut-outs', 'needles')).toEqual([]);
			expect(await said('--plain-cut-outs', 'all')).toEqual([]);
			const lines = await said('--plain-cut-outs', 'needels,needles,glass');
			expect(lines.map((line) => /names "(\w+)"/.exec(line)?.[1])).toEqual(['needels', 'glass']);
		} finally {
			rmSync(scratch, { recursive: true, force: true });
			log.mockRestore();
			error.mockRestore();
		}
	});

	it('leaves out a cutoff of 0, and a material whose factor hides the whole map', () => {
		const doc = new Document();
		const [open, hidden] = ['open', 'hidden'].map((name) => doc.createTexture(name));
		const masked = (map: typeof open, cutoff: number, factor: number) =>
			doc
				.createMaterial()
				.setAlphaMode('MASK')
				.setAlphaCutoff(cutoff)
				.setBaseColorFactor([1, 1, 1, factor])
				.setBaseColorTexture(map!);
		masked(open, 0, 1);
		masked(hidden, 0.5, 0.4);
		expect(maskCutoffs(doc).size).toBe(0);
		masked(hidden, 0.2, 0.4);
		expect([...maskCutoffs(doc).values()]).toEqual([[0.5]]);
	});
});
