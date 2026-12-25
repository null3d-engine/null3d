// Checks native libraries against Google Play's rule for 16 KB memory pages.
//
//   bun scripts/check-alignment.ts <file.so | file.apk | file.aab> ...
//
// A 64-bit library passes when each of its load segments is aligned to 16 KB or more, when each
// load segment's offset and address agree modulo its alignment, and when no writable data follows
// its read-only-after-relocation part on the same 16 KB page. An APK also has to store its
// libraries at 16 KB offsets, which the SDK's zipalign checks. For an app bundle, pass every split
// APK, because its native libraries can sit in more than one split. In an AAB the libraries are
// checked inside the archive, and every APK that bundletool makes from it still needs a check.
// The rule covers 64-bit processors only, so 32-bit libraries are listed without a verdict.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
	if (file.readUInt32BE(0) !== 0x7f454c46) throw new Error('not an ELF file');
	const wide = file[4] === 2;
	const word = (offset: number) =>
		wide ? Number(file.readBigUInt64LE(offset)) : file.readUInt32LE(offset);
	const table = word(wide ? 32 : 28);
	const size = file.readUInt16LE(wide ? 54 : 42);
	const count = file.readUInt16LE(wide ? 56 : 44);
	const list = Array.from({ length: count }, (_, index) => {
		const at = table + index * size;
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

function reportLibrary(name: string, file: Buffer): boolean {
	const verdict = judgeLibrary(file);
	const label = verdict.wide ? (verdict.passes ? 'pass' : 'FAIL') : '32-bit';
	console.log(
		`${label}\t${name}\tload ${verdict.aligns}\toffset/address ${
			verdict.congruent ? 'congruent' : 'NOT congruent'
		}\tread-only part ${verdict.sealed ? 'sealed' : 'shared'}`,
	);
	return !verdict.wide || verdict.passes;
}

interface ZipEntry {
	name: string;
	method: number;
	compressedSize: number;
	compressedOffset: number;
}

/** Reads an archive's central directory, so that no external unzip tool is needed. */
function zipEntries(archive: Buffer): ZipEntry[] {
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

function readZipEntry(archive: Buffer, entry: ZipEntry): Buffer {
	const raw = archive.subarray(
		entry.compressedOffset,
		entry.compressedOffset + entry.compressedSize,
	);
	if (entry.method === 0) return raw;
	if (entry.method === 8) return inflateRawSync(raw);
	throw new Error(`unsupported zip method ${entry.method} for ${entry.name}`);
}

function judgeArchive(path: string, archive: Buffer, isBundle: boolean): boolean {
	const entries = zipEntries(archive).filter((entry) =>
		/(?:^|\/)lib\/[^/]+\/[^/]+\.so$/.test(entry.name),
	);
	if (entries.length === 0) {
		console.log(
			`pass\t${path}\tno native libraries in this archive; for an app bundle pass every split APK`,
		);
		return true;
	}
	let passed = true;
	for (const entry of entries) {
		passed = reportLibrary(entry.name, readZipEntry(archive, entry)) && passed;
	}
	if (isBundle) {
		console.log(
			`note\t${path}\tAAB libraries checked; run this script on every APK that bundletool makes`,
		);
		return passed;
	}
	const buildTools = join(
		process.env.ANDROID_HOME ?? `${process.env.HOME}/Library/Android/sdk`,
		'build-tools',
	);
	const versions = existsSync(buildTools)
		? readdirSync(buildTools).filter((name) => statSync(join(buildTools, name)).isDirectory())
		: [];
	const newest = versions.sort(Bun.semver.order).at(-1);
	const zipalign = newest ? join(buildTools, newest, 'zipalign') : '';
	if (!newest || !existsSync(zipalign)) {
		throw new Error(`zipalign not found under ${buildTools}; install Android build-tools`);
	}
	const zip = Bun.spawnSync([zipalign, '-c', '-P', '16', '4', path]);
	console.log(
		`${zip.exitCode === 0 ? 'pass' : 'FAIL'}\t${path}\tlibraries stored at 16 KB offsets`,
	);
	return zip.exitCode === 0 && passed;
}

if (import.meta.main) {
	let passed = true;
	for (const path of process.argv.slice(2)) {
		console.log(path);
		const lower = path.toLowerCase();
		const ok =
			lower.endsWith('.apk') || lower.endsWith('.aab')
				? judgeArchive(path, readFileSync(path), lower.endsWith('.aab'))
				: reportLibrary('', readFileSync(path));
		passed = ok && passed;
	}
	process.exit(passed ? 0 : 1);
}
