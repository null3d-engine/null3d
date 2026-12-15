import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSC_PINNED_SHA256, verifyJscBuild, verifyJscPin } from './jsc-build.ts';

const ROOT = join(import.meta.dir, '../..');
const JSC = join(ROOT, 'bench/native-h2/jsc-choice');
const JSC_FILES = [
	'scripts/build-webkit.sh',
	'scripts/common.sh',
	'scripts/manifest.ts',
	'scripts/notices.ts',
	'scripts/check-alignment.ts',
	'scripts/check-exports.ts',
	'scripts/webkit-android.patch',
	'scripts/jsc-api.map',
	'scripts/icu-data-filter.json',
];
const REAL_HOST = process.platform === 'darwin' ? 'macOS 26.7.3 Darwin arm64' : 'Linux x86_64';
const OTHER_HOST = process.platform === 'darwin' ? 'Linux x86_64' : 'macOS 26.7.3 Darwin arm64';
const PAGE = 0x4000;

/** A minimal 64-bit Android ELF with aligned load segments and a sealed relro segment. */
function library({ machine = 62 }: { machine?: number } = {}): Buffer {
	const bases = [
		{ offset: 0, address: 0, size: PAGE, align: PAGE },
		{ offset: PAGE, address: PAGE, size: PAGE, align: PAGE },
		{ offset: 2 * PAGE, address: 2 * PAGE, size: PAGE, align: PAGE },
	];
	const header = Buffer.alloc(64);
	header.writeUInt32BE(0x7f454c46, 0);
	header[4] = 2;
	header[5] = 1;
	header.writeUInt16LE(3, 16);
	header.writeUInt16LE(machine, 18);
	header.writeBigUInt64LE(64n, 32);
	header.writeUInt16LE(56, 54);
	header.writeUInt16LE(bases.length + 1, 56);
	const headers = Buffer.alloc((bases.length + 1) * 56);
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
	for (const [index, load] of bases.entries()) {
		writeSegment(index, 1, load.offset, load.address, load.size, load.align);
	}
	writeSegment(bases.length, 0x6474e552, 0, PAGE, PAGE, 1);
	return Buffer.concat([header, headers]);
}

function sha(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function pinnedFile(file: string): { file: string; sha256: string } {
	return { file, sha256: sha(readFileSync(join(JSC, file))) };
}

function markerFor(): string {
	const webkit = {
		url: 'https://webkitgtk.org/releases/webkitgtk-2.54.5.tar.xz',
		sha256: '006a84c92c71a7f168d4dce7db8b3cbe7bd92fe6cb5c87565cdbfd56aedbd7b1',
	};
	const icu = {
		url: 'https://github.com/unicode-org/icu/releases/download/release-79.1',
		version: '79.1',
		sourceSha256: '06fa63ecb521048f8082f12ad988f6b678d90cbd88aafce24cbc94902b191d99',
		dataSha256: 'b3a430009bb5fab77b1a4b98fab85cc8f887e26d4e4166121724298ae14d7224',
	};
	const lines = [
		webkit.url,
		webkit.sha256,
		icu.url,
		icu.version,
		icu.sourceSha256,
		icu.dataSha256,
		pinnedFile('scripts/webkit-android.patch').sha256,
		pinnedFile('scripts/icu-data-filter.json').sha256,
		pinnedFile('scripts/jsc-api.map').sha256,
	];
	return sha(Buffer.from(`${lines.join('\n')}\n`));
}

function manifestFor(
	library: Buffer,
	options: { host?: string; abi?: 'arm64-v8a' | 'x86_64'; ndk?: string } = {},
): Record<string, unknown> {
	const abi = options.abi ?? 'x86_64';
	return {
		engine: 'webkit2545',
		inputs: {
			webkit: {
				version: '2.54.5',
				url: 'https://webkitgtk.org/releases/webkitgtk-2.54.5.tar.xz',
				sha256: '006a84c92c71a7f168d4dce7db8b3cbe7bd92fe6cb5c87565cdbfd56aedbd7b1',
			},
			icu: {
				version: '79.1',
				url: 'https://github.com/unicode-org/icu/releases/download/release-79.1',
				sourceSha256: '06fa63ecb521048f8082f12ad988f6b678d90cbd88aafce24cbc94902b191d99',
				dataSha256: 'b3a430009bb5fab77b1a4b98fab85cc8f887e26d4e4166121724298ae14d7224',
			},
			patch: pinnedFile('scripts/webkit-android.patch'),
			apiMap: pinnedFile('scripts/jsc-api.map'),
			icuDataFilter: pinnedFile('scripts/icu-data-filter.json'),
			scripts: Object.fromEntries(JSC_FILES.map((file) => [file, pinnedFile(file)])),
			marker: markerFor(),
		},
		build: {
			apiLevel: 29,
			abis: [abi],
			configuration: 'Release',
			cFlags: '-g0 <prefix maps>',
			cxxFlags: '-g0 -DU_STATIC_IMPLEMENTATION=1 <prefix maps>',
			icuCFlags: '-O2 -fPIC -ffunction-sections -fdata-sections <prefix maps>',
			icuCxxFlags: '-O2 -fPIC -ffunction-sections -fdata-sections <prefix maps>',
			linkerFlags:
				'-Wl,-z,max-page-size=16384 -Wl,--gc-sections -Wl,--no-undefined -Wl,--version-script=<root>/scripts/jsc-api.map',
			filePrefixMaps: ['<work>=/webkit', '<ndk>=/ndk', '<root>=/jsc-choice'],
			soname: 'libjsc.so',
		},
		tools: {
			host: options.host ?? REAL_HOST,
			ndk: options.ndk ?? '28.2.13676358 (r28c)',
			clang: 'Android (13624864) clang version 19.0.1',
			cmake: 'cmake version 3.22.1-g37088a8',
			ninja: '1.10.2',
			perl: 'perl v5.34.1',
			python: 'Python 3.11.10',
			ruby: 'ruby 3.2.2',
			gperf: 'GNU gperf 3.1',
			patch: 'patch 2.7.6',
			tar: 'tar 1.34',
		},
		outputs: {
			[abi]: {
				file: `${abi}/libjsc.so`,
				bytes: library.length,
				sha256: sha(library),
			},
		},
	};
}

function check(
	manifest: Record<string, unknown>,
	bytes = library(),
	checkAlignment = true,
): ReturnType<typeof verifyJscBuild> {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-jsc-'));
	try {
		const library = join(folder, 'libjsc.so');
		const manifestPath = join(folder, 'build-manifest.json');
		writeFileSync(library, bytes);
		writeFileSync(manifestPath, JSON.stringify(manifest));
		return verifyJscBuild({
			root: ROOT,
			abi: 'x86_64',
			library,
			manifestPath,
			checkAlignment,
		});
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

describe('libjsc build verification', () => {
	const bytes = library();

	test('rejects arbitrary bytes instead of treating them as a library', () => {
		expect(() =>
			check(manifestFor(Buffer.from('not an ELF file')), Buffer.from('not an ELF file')),
		).toThrow(/not an ELF/);
	});

	test('rejects a library built for another ELF machine', () => {
		const wrong = library({ machine: 183 });
		expect(() => check(manifestFor(wrong), wrong)).toThrow(/ELF machine 183, expected 62/);
	});

	test('rejects a manifest host label that does not match the real builder', () => {
		expect(() => check(manifestFor(bytes, { host: OTHER_HOST }))).toThrow(/does not match/);
	});

	test('rejects a build without a matching committed pin by default', () => {
		expect(() => check(manifestFor(bytes))).toThrow(/pinned/);
	});

	test('rejects changed inputs, scripts, build flags, tools, marker and output hashes', () => {
		const changedInput = manifestFor(bytes) as { inputs: { webkit: { version: string } } };
		changedInput.inputs.webkit.version = '2.54.4';
		expect(() => check(changedInput)).toThrow(/webkit inputs/);

		const changedScript = manifestFor(bytes) as {
			inputs: { scripts: Record<string, { file: string; sha256: string }> };
		};
		changedScript.inputs.scripts['scripts/build-webkit.sh'] = {
			file: 'scripts/build-webkit.sh',
			sha256: '0'.repeat(64),
		};
		expect(() => check(changedScript)).toThrow(/build scripts/);

		const changedMarker = manifestFor(bytes) as { inputs: { marker: string } };
		changedMarker.inputs.marker = 'input-marker';
		expect(() => check(changedMarker)).toThrow(/input marker/);

		const changedFlags = manifestFor(bytes) as { build: { cxxFlags: string } };
		changedFlags.build.cxxFlags = '-O0';
		expect(() => check(changedFlags)).toThrow(/C\+\+ flags/);

		const changedNdk = manifestFor(bytes, { ndk: '27.0.0 (old)' });
		expect(() => check(changedNdk)).toThrow(/NDK/);

		const changedOutput = manifestFor(bytes) as { outputs: { x86_64: { sha256: string } } };
		changedOutput.outputs.x86_64.sha256 = '0'.repeat(64);
		expect(() => check(changedOutput)).toThrow(/output SHA-256/);
	});

	test('rejects unaligned ELF load segments', () => {
		const bad = library();
		bad.writeBigUInt64LE(0x1000n, 64 + 48);
		expect(() => check(manifestFor(bad), bad)).toThrow(/16 KB page rule/);
	});

	test('pins the verified Linux x86_64 build', () => {
		expect(JSC_PINNED_SHA256.linux.x86_64).toBe(
			'9d20ffc0d9dde5e880adb3d5cd4d9221f14f2c38484d30548f5b975901937fe0',
		);
		expect(
			verifyJscPin({
				builderOs: 'linux',
				abi: 'x86_64',
				sha256: JSC_PINNED_SHA256.linux.x86_64 as string,
			}),
		).toBe(true);
		expect(() =>
			verifyJscPin({ builderOs: 'linux', abi: 'x86_64', sha256: '0'.repeat(64) }),
		).toThrow(/expected the pinned build/);
	});

	test('allows an unpinned build only when a bootstrap caller asks for it', () => {
		const result = verifyJscPin({
			builderOs: 'linux',
			abi: 'x86_64',
			sha256: sha(bytes),
			allowUnpinned: true,
			pins: { darwin: {}, linux: {} },
		});
		expect(result).toBe(false);
		expect(() =>
			verifyJscPin({
				builderOs: 'linux',
				abi: 'x86_64',
				sha256: sha(bytes),
				pins: { darwin: {}, linux: {} },
			}),
		).toThrow(/no committed pinned hash/);
		expect(() =>
			verifyJscPin({
				builderOs: 'linux',
				abi: 'x86_64',
				sha256: sha(bytes),
				pins: { darwin: {}, linux: { x86_64: '0'.repeat(64) } },
				allowUnpinned: true,
			}),
		).toThrow(/expected the pinned build/);
	});
});
