// Google Play's 16 KB memory page rule for native libraries, and the archive reader that checks
// libraries inside an AAR or APK. This is the shared rule for the production build scripts, so a
// library with a non-congruent load segment or an unsealed RELRO part fails the build.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const PAGE = 16384;
const LOAD = 1;
const RELRO = 0x6474e552;

export interface Segment {
	type: number;
	offset: number;
	address: number;
	end: number;
	align: number;
}

export interface LibraryVerdict {
	wide: boolean;
	passes: boolean;
	aligned: boolean;
	congruent: boolean;
	sealed: boolean;
	aligns: string;
}

/** Reads the program headers of an ELF file. */
export function parseSegments(file: Buffer): { wide: boolean; list: Segment[] } {
	if (file.length < 52 || file.readUInt32BE(0) !== 0x7f454c46) throw new Error('not an ELF file');
	const wide = file[4] === 2;
	const word = (offset: number) =>
		wide ? Number(file.readBigUInt64LE(offset)) : file.readUInt32LE(offset);
	const table = word(wide ? 32 : 28);
	const size = file.readUInt16LE(wide ? 54 : 42);
	const count = file.readUInt16LE(wide ? 56 : 44);
	const list = Array.from({ length: count }, (_, index) => {
		const at = table + index * size;
		if (at + size > file.length) throw new Error('ELF program header lies past the file');
		const offset = word(at + (wide ? 8 : 4));
		const address = word(at + (wide ? 16 : 8));
		return {
			type: file.readUInt32LE(at),
			offset,
			address,
			end: address + word(at + (wide ? 40 : 20)),
			align: word(at + (wide ? 48 : 28)),
		};
	});
	return { wide, list };
}

/** Judges one library's mapping against the 16 KB rule. */
export function judgeLibrary(file: Buffer): LibraryVerdict {
	const { wide, list } = parseSegments(file);
	const loads = list.filter((segment) => segment.type === LOAD);
	const aligned = loads.every((segment) => segment.align >= PAGE);
	const congruent = loads.every((segment) => {
		if (segment.align <= 1) return true;
		const difference = segment.address - segment.offset;
		return ((difference % segment.align) + segment.align) % segment.align === 0;
	});
	const sealed = list
		.filter((segment) => segment.type === RELRO)
		.every(({ end }) => {
			const pageEnd = Math.ceil(end / PAGE) * PAGE;
			return !loads.some((load) => load.address < pageEnd && load.end > end);
		});
	const alignToString = (value: number) => `${value / 1024}K`;
	return {
		wide,
		passes: aligned && congruent && sealed,
		aligned,
		congruent,
		sealed,
		aligns: loads.map((segment) => alignToString(segment.align)).join(' '),
	};
}

/** Throws unless a library passes Google Play's 16 KB memory page rule. */
export function checkLibraryPageSize(name: string, bytes: Uint8Array): LibraryVerdict {
	const verdict = judgeLibrary(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
	if (verdict.wide && !verdict.passes) {
		throw new Error(
			`${name} fails the 16 KB page rule: load ${verdict.aligns}, offset/address ${
				verdict.congruent ? 'congruent' : 'not congruent'
			}, read-only part ${verdict.sealed ? 'sealed' : 'shared'}`,
		);
	}
	return verdict;
}

export interface ZipEntry {
	name: string;
	method: number;
	compressedSize: number;
	compressedOffset: number;
}

/** Reads an archive's central directory, so that no external unzip tool is needed. */
export function readZipEntries(archive: Buffer): ZipEntry[] {
	let end = -1;
	const earliest = Math.max(0, archive.length - 0xffff - 22);
	for (let at = archive.length - 22; at >= earliest; at--) {
		if (archive.readUInt32LE(at) === 0x06054b50) {
			end = at;
			break;
		}
	}
	if (end < 0) throw new Error('not a zip archive');
	const count = archive.readUInt16LE(end + 10);
	let at = archive.readUInt32LE(end + 16);
	const entries: ZipEntry[] = [];
	for (let index = 0; index < count; index++) {
		if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip directory');
		const nameLength = archive.readUInt16LE(at + 28);
		const extraLength = archive.readUInt16LE(at + 30);
		const commentLength = archive.readUInt16LE(at + 32);
		const local = archive.readUInt32LE(at + 42);
		const name = archive.toString('utf8', at + 46, at + 46 + nameLength);
		const localNameLength = archive.readUInt16LE(local + 26);
		const localExtraLength = archive.readUInt16LE(local + 28);
		entries.push({
			name,
			method: archive.readUInt16LE(at + 10),
			compressedSize: archive.readUInt32LE(at + 20),
			compressedOffset: local + 30 + localNameLength + localExtraLength,
		});
		at += 46 + nameLength + extraLength + commentLength;
	}
	return entries;
}

/** Reads one entry's bytes from an archive read by readZipEntries. */
export function readZipEntryBytes(archive: Buffer, entry: ZipEntry): Buffer {
	const raw = archive.subarray(
		entry.compressedOffset,
		entry.compressedOffset + entry.compressedSize,
	);
	if (entry.method === 0) return raw;
	if (entry.method === 8) return inflateRawSync(raw);
	throw new Error(`unsupported zip method ${entry.method} for ${entry.name}`);
}

/** A program of the newest build-tools folder in the Android SDK, or null when it is not there. */
export function findBuildTool(name: 'zipalign' | 'aapt2'): string | null {
	const sdk =
		process.env.ANDROID_HOME ??
		`${process.env.HOME ?? ''}/${process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk'}`;
	const buildTools = join(sdk, 'build-tools');
	const versions = existsSync(buildTools)
		? readdirSync(buildTools).filter((name) => statSync(join(buildTools, name)).isDirectory())
		: [];
	const newest = versions.sort(Bun.semver.order).at(-1);
	if (!newest) return null;
	const program = join(buildTools, newest, name);
	return existsSync(program) ? program : null;
}
