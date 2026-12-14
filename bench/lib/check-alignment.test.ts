import { describe, expect, test } from 'bun:test';
import { judgeLibrary, parseSegments } from '../native-h2/jsc-choice/scripts/check-alignment';

const PAGE = 0x4000;

interface LoadSpec {
	offset: number;
	address: number;
	size: number;
	align: number;
}

/** Builds a minimal 64-bit ELF with three load segments and one relro segment. */
function library(
	options: { loads?: Partial<LoadSpec>[]; relroEnd?: number; relroAddress?: number } = {},
): Buffer {
	const bases: LoadSpec[] = [
		{ offset: 0, address: 0, size: PAGE, align: PAGE },
		{ offset: PAGE, address: PAGE, size: PAGE, align: PAGE },
		{ offset: 2 * PAGE, address: 2 * PAGE, size: PAGE, align: PAGE },
	];
	const loads = bases.map((base, index) => ({ ...base, ...(options.loads?.[index] ?? {}) }));
	const relroAddress = options.relroAddress ?? PAGE;
	const relroEnd = options.relroEnd ?? 2 * PAGE;
	const relroSize = relroEnd - relroAddress;
	const header = Buffer.alloc(64);
	header.writeUInt32BE(0x7f454c46, 0);
	header[4] = 2;
	header[5] = 1;
	header.writeBigUInt64LE(64n, 32);
	header.writeUInt16LE(56, 54);
	header.writeUInt16LE(loads.length + 1, 56);
	const headers = Buffer.alloc((loads.length + 1) * 56);
	const writeSegment = (
		index: number,
		type: number,
		offset: number,
		address: number,
		size: number,
		align: number,
	) => {
		const at = index * 56;
		headers.writeUInt32LE(type, at);
		headers.writeBigUInt64LE(BigInt(offset), at + 8);
		headers.writeBigUInt64LE(BigInt(address), at + 16);
		headers.writeBigUInt64LE(BigInt(size), at + 32);
		headers.writeBigUInt64LE(BigInt(size), at + 40);
		headers.writeBigUInt64LE(BigInt(align), at + 48);
	};
	for (const [index, load] of loads.entries()) {
		writeSegment(index, 1, load.offset, load.address, load.size, load.align);
	}
	writeSegment(loads.length, 0x6474e552, 0, relroAddress, relroSize, 1);
	return Buffer.concat([header, headers]);
}

describe('the 16 KB alignment check', () => {
	test('passes a library whose load segments and relro obey the rule', () => {
		const verdict = judgeLibrary(library());
		expect(verdict.passes).toBe(true);
		expect(verdict.aligned).toBe(true);
		expect(verdict.congruent).toBe(true);
		expect(verdict.sealed).toBe(true);
	});

	test('rejects a load segment aligned to less than 16 KB', () => {
		const verdict = judgeLibrary(library({ loads: [{ align: 0x1000 }] }));
		expect(verdict.aligned).toBe(false);
		expect(verdict.passes).toBe(false);
	});

	test('rejects a load segment whose offset and address differ by less than its alignment', () => {
		const verdict = judgeLibrary(library({ loads: [{ offset: PAGE, address: PAGE + 0x1000 }] }));
		expect(verdict.aligned).toBe(true);
		expect(verdict.congruent).toBe(false);
		expect(verdict.passes).toBe(false);
	});

	test('rejects writable data that shares a 16 KB page with the relro end', () => {
		const verdict = judgeLibrary(library({ relroEnd: 2 * PAGE + 0x1000 }));
		expect(verdict.sealed).toBe(false);
		expect(verdict.passes).toBe(false);
	});

	test('lists a 32-bit library without a verdict', () => {
		const header = Buffer.alloc(52);
		header.writeUInt32BE(0x7f454c46, 0);
		header[4] = 1;
		header[5] = 1;
		header.writeUInt32LE(52, 28);
		header.writeUInt16LE(32, 42);
		header.writeUInt16LE(0, 44);
		const verdict = judgeLibrary(header);
		expect(verdict.wide).toBe(false);
		expect(parseSegments(header).list).toEqual([]);
	});
});
