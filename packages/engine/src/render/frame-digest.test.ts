import { describe, expect, it } from 'bun:test';
import {
	OP_DRAW,
	OP_MULTI_DRAW_INDEXED,
	OP_READ_BUFFER,
	OP_WRITE_BUFFER,
	OP_WRITE_TEXTURE,
} from '../generated/gpu';
import { FrameDigests, listDigest, plantFault } from './frame-digest';

/** A command's words: its head, with the op and the length, then its operands. */
const command = (op: number, ...operands: number[]) => [
	op | ((operands.length + 1) << 8),
	...operands,
];

/** Engine memory of `size` bytes, with `payload` copied in at `at`. */
function memory(size: number, at: number, payload: number[]): Uint8Array {
	const bytes = new Uint8Array(size);
	bytes.set(payload, at);
	return bytes;
}

const digestOf = (list: number[], bytes: Uint8Array) =>
	listDigest(Uint32Array.from(list), bytes, 0, list.length);

describe('listDigest', () => {
	it('hashes the bytes that an upload points at, wherever engine memory holds them', () => {
		const payload = [1, 2, 3, 4, 5, 6, 7, 8];
		const here = digestOf(command(OP_WRITE_BUFFER, 3, 0, 16, 8), memory(64, 16, payload));
		const there = digestOf(command(OP_WRITE_BUFFER, 3, 0, 40, 8), memory(64, 40, payload));
		expect(there).toBe(here);
		expect(here).toMatch(/^[0-9a-f]{16}$/);
	});

	it('changes with one byte of an upload, and with any other word', () => {
		const list = command(OP_WRITE_BUFFER, 3, 0, 16, 8);
		const clean = digestOf(list, memory(64, 16, [1, 2, 3, 4, 5, 6, 7, 8]));
		expect(digestOf(list, memory(64, 16, [1, 2, 3, 4, 5, 6, 7, 9]))).not.toBe(clean);
		expect(
			digestOf(command(OP_WRITE_BUFFER, 3, 4, 16, 8), memory(64, 16, [1, 2, 3, 4, 5, 6, 7, 8])),
		).not.toBe(clean);
	});

	it("hashes a texture write's texels and a draw of many ranges' arrays", () => {
		const texture = (texel: number) =>
			digestOf(
				command(OP_WRITE_TEXTURE, 1, 0, 0, 0, 0, 1, 1, 1, 8, 4),
				memory(32, 8, [texel, 0, 0, 255]),
			);
		expect(texture(10)).not.toBe(texture(11));
		const ranges = (count: number) =>
			digestOf(
				command(OP_MULTI_DRAW_INDEXED, 1, 0, 4, 8),
				memory(16, 0, [count, 0, 0, 0, 0, 0, 0, 0, 1]),
			);
		expect(ranges(3)).not.toBe(ranges(4));
	});

	it("leaves out where a buffer read's bytes land, which the GPU writes", () => {
		const read = (destination: number) =>
			digestOf(
				[...command(OP_READ_BUFFER, 2, 0, 8, destination, 40), ...command(OP_DRAW, 3, 1, 0, 0)],
				new Uint8Array(8),
			);
		expect(read(1024)).toBe(read(2048));
	});
});

describe('FrameDigests', () => {
	const upload = (value: number) => ({
		words: Uint32Array.from(command(OP_WRITE_BUFFER, 1, 0, 0, 4)),
		bytes: memory(4, 0, [value, 0, 0, 0]),
	});

	it("sums the load frames' digests without order, so each upload counts once whichever frame held it", () => {
		const take = (order: number[]) => {
			const digests = new FrameDigests();
			for (const [k, value] of order.entries()) {
				const { words, bytes } = upload(value);
				digests.add(k + 1, false, words, bytes, 0, words.length);
			}
			const { words, bytes } = upload(9);
			return digests.take(10, words, bytes, 0, words.length);
		};
		expect(take([1, 2, 3])).toEqual(take([3, 1, 2]));
		expect(take([1, 2, 3])).not.toEqual(take([1, 2, 4]));
	});

	it('keeps each drawn frame apart, with its number, and ends with the capture', () => {
		const digests = new FrameDigests();
		const { words, bytes } = upload(5);
		digests.add(121, true, words, bytes, 0, words.length);
		const taken = digests.take(121, words, bytes, 0, words.length);
		expect(taken).toHaveLength(3);
		expect(taken[0]).toStartWith('frame 121: ');
		expect(taken[1]).toBe('load frames: none');
		expect(taken[2]).toStartWith('capture of frame 121: ');
	});
});

describe('plantFault', () => {
	it('changes the first byte of the first buffer upload, so the digest changes', () => {
		const list = Uint32Array.from([
			...command(OP_DRAW, 3, 1, 0, 0),
			...command(OP_WRITE_BUFFER, 1, 0, 8, 4),
		]);
		const bytes = memory(16, 8, [6, 0, 0, 0]);
		const before = listDigest(list, bytes, 0, list.length);
		expect(plantFault(list, bytes, 0, list.length)).toBe(true);
		expect(bytes[8]).toBe(7);
		expect(listDigest(list, bytes, 0, list.length)).not.toBe(before);
	});

	it('changes nothing in a list without an upload', () => {
		const list = Uint32Array.from(command(OP_DRAW, 3, 1, 0, 0));
		expect(plantFault(list, new Uint8Array(4), 0, list.length)).toBe(false);
	});
});
