import { describe, expect, test } from 'bun:test';
import { ImageTable, type ReadTexelsResult } from '../shared/images';
import { bandEnd, LoadedReads, TEXEL_BAND_BYTES } from './texel-reads';

/** An image table that keeps each answer that a read sends to the sketch's thread. */
function answers() {
	const images = new ImageTable();
	const sent: [number, ReadTexelsResult | string][] = [];
	images.sendTexels = (id, texels) => sent.push([id, texels]);
	return { images, sent };
}

/** A read's words: its texture, layer, width, height and read id. */
const readWords = (id: number) => [7, 0, 4, 2, id];

describe('the reads whose code loads with the first read', () => {
	test('a read before the code loads waits for it, and the first frame after runs it', async () => {
		const { images } = answers();
		let loads = 0;
		const code = { name: 'reads' };
		const reads = new LoadedReads(async () => {
			loads++;
			return code;
		}, images);
		const run: number[][] = [];
		const read = (words: ArrayLike<number>, a: number) =>
			run.push(Array.from({ length: 5 }, (_, k) => words[a + k] as number));
		expect(reads.orWait(readWords(1), 0)).toBeUndefined();
		expect(reads.orWait([9, ...readWords(2)], 1)).toBeUndefined();
		reads.runWaiting(read);
		expect(run).toEqual([]);
		await Promise.resolve();
		expect(reads.reads).toBe(code);
		reads.runWaiting(read);
		expect(run).toEqual([readWords(1), readWords(2)]);
		expect(loads).toBe(1);
		expect(reads.orWait(readWords(3), 0)).toBe(code);
		reads.runWaiting(read);
		expect(run).toHaveLength(2);
	});

	test('a failed load answers each waiting read with why, and the next read loads again', async () => {
		const { images, sent } = answers();
		let loads = 0;
		const reads = new LoadedReads(async () => {
			loads++;
			throw new Error('offline');
		}, images);
		reads.orWait(readWords(1), 0);
		reads.orWait(readWords(2), 0);
		await Promise.resolve();
		await Promise.resolve();
		expect(sent).toEqual([
			[1, 'the texel read code did not download: offline'],
			[2, 'the texel read code did not download: offline'],
		]);
		reads.orWait(readWords(3), 0);
		expect(loads).toBe(2);
	});
});

describe('the bands of rows that a frame copies out', () => {
	test('a band holds at most its bytes, and at least one row', () => {
		const rowBytes = 4096 * 4;
		const rows = TEXEL_BAND_BYTES / rowBytes;
		expect(bandEnd(0, 4096, rowBytes)).toBe(rows);
		expect(bandEnd(4096 - 3, 4096, rowBytes)).toBe(4096);
		expect(bandEnd(0, 4, TEXEL_BAND_BYTES * 2)).toBe(1);
	});
});
