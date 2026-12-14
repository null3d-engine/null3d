// Checks native libraries against Google Play's rule for 16 KB memory pages.
//
//   bun scripts/check-alignment.ts <file.so | file.apk> ...
//
// A 64-bit library passes when each of its load segments is aligned to 16 KB or more, and when no
// writable data follows its read-only-after-relocation part on the same 16 KB page. An APK also
// has to store its libraries at 16 KB offsets, which the SDK's zipalign checks. The rule covers
// 64-bit processors only, so 32-bit libraries are listed without a verdict.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PAGE = 16384;
const LOAD = 1;
const RELRO = 0x6474e552;

interface Segment {
	type: number;
	address: number;
	end: number;
	align: number;
}

function segments(file: Buffer): { wide: boolean; list: Segment[] } {
	if (file.readUInt32BE(0) !== 0x7f454c46) throw new Error('not an ELF file');
	const wide = file[4] === 2;
	const word = (offset: number) =>
		wide ? Number(file.readBigUInt64LE(offset)) : file.readUInt32LE(offset);
	const table = word(wide ? 32 : 28);
	const size = file.readUInt16LE(wide ? 54 : 42);
	const count = file.readUInt16LE(wide ? 56 : 44);
	const list = Array.from({ length: count }, (_, index) => {
		const at = table + index * size;
		const address = word(at + (wide ? 16 : 8));
		return {
			type: file.readUInt32LE(at),
			address,
			end: address + word(at + (wide ? 40 : 20)),
			align: word(at + (wide ? 48 : 28)),
		};
	});
	return { wide, list };
}

function judge(name: string, file: Buffer): boolean {
	const { wide, list } = segments(file);
	const loads = list.filter((segment) => segment.type === LOAD);
	const aligned = loads.every((segment) => segment.align >= PAGE);
	const sealed = list
		.filter((segment) => segment.type === RELRO)
		.every(({ end }) => {
			const pageEnd = Math.ceil(end / PAGE) * PAGE;
			return !loads.some((load) => load.address < pageEnd && load.end > end);
		});
	const passes = aligned && sealed;
	const verdict = wide ? (passes ? 'pass' : 'FAIL') : '32-bit';
	const aligns = loads.map((segment) => `${segment.align / 1024}K`).join(' ');
	console.log(
		`${verdict}\t${name}\tload ${aligns}\tread-only part ${sealed ? 'sealed' : 'shared'}`,
	);
	return !wide || passes;
}

const buildTools = join(
	process.env.ANDROID_HOME ?? `${process.env.HOME}/Library/Android/sdk`,
	'build-tools',
);

function judgeApk(path: string): boolean {
	const unpacked = mkdtempSync(join(tmpdir(), 'alignment-'));
	try {
		const unzip = Bun.spawnSync(['unzip', '-qo', path, 'lib/*', '-d', unpacked]);
		if (unzip.exitCode !== 0) throw new Error(`cannot unpack ${path}: ${unzip.stderr}`);
		const libraries = readdirSync(unpacked, { recursive: true, encoding: 'utf8' })
			.filter((name) => name.endsWith('.so'))
			.sort();
		const verdicts = libraries.map((name) => judge(name, readFileSync(join(unpacked, name))));
		const newest = readdirSync(buildTools).sort(Bun.semver.order).at(-1) as string;
		const zip = Bun.spawnSync([join(buildTools, newest, 'zipalign'), '-c', '-P', '16', '4', path]);
		console.log(`${zip.exitCode === 0 ? 'pass' : 'FAIL'}\tlibraries stored at 16 KB offsets`);
		return zip.exitCode === 0 && verdicts.every(Boolean);
	} finally {
		rmSync(unpacked, { recursive: true });
	}
}

let passed = true;
for (const path of process.argv.slice(2)) {
	console.log(path);
	const ok = path.endsWith('.apk') ? judgeApk(path) : judge('', readFileSync(path));
	passed = ok && passed;
}
process.exit(passed ? 0 : 1);
